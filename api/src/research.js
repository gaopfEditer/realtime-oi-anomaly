const fs = require('fs');
const path = require('path');
const { netFetch } = require('./net-fetch');

const DATA_DIR = path.join(__dirname, '..', 'data');
const HISTORY_PATH = path.join(DATA_DIR, 'research-history.json');
const HISTORY_TTL_MS = 12 * 60 * 60 * 1000;
const PAYLOAD_TTL_MS = 30 * 60 * 1000;
const HISTORY_START = '2019-01-01';

const ASSETS = [
  { key: 'BTC', name: '比特币', kind: 'crypto', src: 'BTCUSDT' },
  { key: 'ETH', name: '以太坊', kind: 'crypto', src: 'ETHUSDT' },
  { key: 'QQQ', name: '纳指100 ETF', kind: 'etf', src: 'QQQ' },
  { key: 'SPY', name: '标普500 ETF', kind: 'etf', src: 'SPY' },
  { key: 'GLD', name: '黄金 ETF', kind: 'etf', src: 'GLD' },
  { key: 'TLT', name: '长债 ETF', kind: 'etf', src: 'TLT' },
  { key: 'IWM', name: '罗素2000 ETF', kind: 'etf', src: 'IWM' },
  { key: 'SMH', name: '半导体 ETF', kind: 'etf', src: 'SMH' },
  { key: 'HYG', name: '高收益债 ETF', kind: 'etf', src: 'HYG' },
  { key: 'NVDA', name: '英伟达', kind: 'stock', src: 'NVDA' },
  { key: 'VIX', name: 'VIX 波动率', kind: 'fred', src: 'VIXCLS' },
  { key: 'US10Y', name: '美债 10Y 收益率', kind: 'fred', src: 'DGS10' },
  { key: 'DXY', name: '广义美元指数', kind: 'fred', src: 'DTWEXBGS' },
];

const PATTERN_ASSETS = new Set(['BTC', 'ETH', 'QQQ', 'SPY', 'GLD', 'TLT', 'IWM', 'SMH', 'HYG']);
const SIM_ASSETS = ['BTC', 'QQQ', 'GLD'];
const CORR_ASSETS = ['BTC', 'QQQ', 'GLD', 'DXY', 'US10Y', 'VIX'];

const PATTERNS = [
  { key: 'streak_up', label: '连续上涨 ≥3 根', test: (_rows, f) => f.streakUp >= 3 },
  { key: 'streak_down', label: '连续下跌 ≥3 根', test: (_rows, f) => f.streakDown >= 3 },
  { key: 'breakout20', label: '放量突破 20 日高点', test: (rows, f) => f.maxHigh20Prev != null && rows[f.i].c > f.maxHigh20Prev && f.volRatio >= 1.5 },
  { key: 'stall_high', label: '高位放量滞涨', test: (_rows, f) => f.rangePos60 >= 0.85 && f.ret1 <= 0 && f.volRatio >= 1.2 },
  { key: 'wash_low', label: '低位放量承接', test: (_rows, f) => f.rangePos60 <= 0.15 && f.ret1 >= 0 && f.volRatio >= 1.2 },
  { key: 'atr_extreme', label: '波动率极端（ATR P95）', test: (_rows, f) => f.atrPctile != null && f.atrPctile >= 0.95 },
  { key: 'ma_stretch_up', label: '向上偏离 MA20 ≥2 ATR', test: (_rows, f) => f.ma20DistATR != null && f.ma20DistATR >= 2 },
  { key: 'ma_stretch_down', label: '向下偏离 MA20 ≥2 ATR', test: (_rows, f) => f.ma20DistATR != null && f.ma20DistATR <= -2 },
  { key: 'big_up_day', label: '单日大涨（近 2 年 P95）', test: (_rows, f) => f.ret1Rank != null && f.ret1Rank >= 0.95 },
  { key: 'big_down_day', label: '单日大跌（近 2 年 P5）', test: (_rows, f) => f.ret1Rank != null && f.ret1Rank <= 0.05 },
];

let memHistory = null;
let payloadCache = { at: 0, payload: null };

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function parseNum(v) {
  if (v == null) return null;
  const n = Number(String(v).replace(/[$,%]/g, '').trim());
  return Number.isFinite(n) ? n : null;
}

function mmddyyyyToIso(v) {
  if (!v) return null;
  const m = String(v).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}

async function fetchJson(url, opts = {}) {
  const res = await netFetch(url, {
    ...opts,
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; EzRadar/1.0)',
      ...(opts.headers || {}),
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fetchNasdaq(symbol, assetclass = 'etf') {
  const url = `https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/historical`
    + `?assetclass=${assetclass}&fromdate=${HISTORY_START}&todate=${todayIso()}&limit=9999`;
  const body = await fetchJson(url, {
    headers: { Accept: 'application/json', Origin: 'https://www.nasdaq.com', Referer: 'https://www.nasdaq.com/' },
  });
  const rows = body?.data?.tradesTable?.rows || [];
  const out = rows
    .map((r) => ({
      date: mmddyyyyToIso(r.date),
      o: parseNum(r.open),
      h: parseNum(r.high),
      l: parseNum(r.low),
      c: parseNum(r.close),
      v: parseNum(r.volume),
    }))
    .filter((r) => r.date && r.c != null)
    .reverse();
  if (out.length < 300) throw new Error('nasdaq rows too few');
  return out;
}

async function fetchFred(series) {
  const res = await netFetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${encodeURIComponent(series)}`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; EzRadar/1.0)' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`fred HTTP ${res.status}`);
  const text = await res.text();
  const out = [];
  for (const line of text.trim().split(/\r?\n/).slice(1)) {
    const [d, raw] = line.split(',');
    if (!d || d < HISTORY_START) continue;
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) continue;
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n <= 0) continue;
    out.push({ date: d, o: n, h: n, l: n, c: n, v: null });
  }
  if (out.length < 300) throw new Error('fred rows too few');
  return out;
}

async function fetchBinance(symbol) {
  const all = [];
  let start = Date.parse(`${HISTORY_START}T00:00:00Z`);
  for (let page = 0; page < 8; page += 1) {
    const url = `https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=1d&limit=1000&startTime=${start}`;
    const rows = await fetchJson(url);
    if (!Array.isArray(rows) || !rows.length) break;
    for (const r of rows) {
      all.push({
        date: new Date(r[0]).toISOString().slice(0, 10),
        o: Number(r[1]),
        h: Number(r[2]),
        l: Number(r[3]),
        c: Number(r[4]),
        v: Number(r[5]),
      });
    }
    if (rows.length < 1000) break;
    start = rows[rows.length - 1][0] + 86400000;
  }
  if (all.length < 300) throw new Error('binance rows too few');
  return all;
}

function loadDiskHistory() {
  try {
    const data = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8'));
    if (data && data.series) return data;
  } catch (_err) { /* no cache yet */ }
  return null;
}

function saveDiskHistory(history) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(HISTORY_PATH, JSON.stringify(history));
  } catch (_err) { /* cache is best-effort */ }
}

function missingAssets(series) {
  const have = series || {};
  return ASSETS.filter((a) => !have[a.key]);
}

async function getHistory(force) {
  const now = Date.now();
  const cached = memHistory || loadDiskHistory();
  const fresh = cached && now - cached.fetchedAt < HISTORY_TTL_MS;
  if (!force && fresh && !missingAssets(cached.series).length) {
    memHistory = cached;
    return cached;
  }
  const prevSeries = cached?.series || {};
  // 新增资产时只补缺失序列，避免为了一个标的重拉全部历史
  const targets = force || !fresh ? ASSETS : missingAssets(prevSeries);
  if (!targets.length) {
    memHistory = cached;
    return cached;
  }
  const warnings = [];
  const results = await Promise.all(targets.map(async (asset) => {
    try {
      let rows;
      if (asset.kind === 'crypto') rows = await fetchBinance(asset.src);
      else if (asset.kind === 'fred') rows = await fetchFred(asset.src);
      else rows = await fetchNasdaq(asset.src, asset.kind === 'stock' ? 'stocks' : 'etf');
      return [asset.key, rows];
    } catch (err) {
      warnings.push(`${asset.key} 历史行情获取失败：${err.message}`);
      return [asset.key, prevSeries[asset.key] || null];
    }
  }));
  const series = { ...prevSeries };
  for (const [key, rows] of results) {
    if (rows && rows.length >= 300) series[key] = rows;
  }
  const history = { fetchedAt: now, series, warnings };
  if (Object.keys(series).length) {
    memHistory = history;
    saveDiskHistory(history);
  }
  return history;
}

function mean(values) {
  const vals = values.filter((v) => v != null && Number.isFinite(v));
  if (!vals.length) return null;
  return vals.reduce((s, v) => s + v, 0) / vals.length;
}

function median(values) {
  const vals = values.filter((v) => v != null && Number.isFinite(v)).sort((a, b) => a - b);
  if (!vals.length) return null;
  const mid = Math.floor(vals.length / 2);
  return vals.length % 2 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
}

function pctRankAt(arr, idx, lookback, value) {
  const start = Math.max(0, idx - lookback + 1);
  let count = 0;
  let below = 0;
  for (let i = start; i <= idx; i += 1) {
    const v = arr[i];
    if (v == null) continue;
    count += 1;
    if (v <= value) below += 1;
  }
  return count >= 80 ? below / count : null;
}

function computeFeatures(rows) {
  const n = rows.length;
  const c = rows.map((r) => r.c);
  const h = rows.map((r) => (r.h != null ? r.h : r.c));
  const l = rows.map((r) => (r.l != null ? r.l : r.c));
  const v = rows.map((r) => r.v);
  const ret1 = new Array(n).fill(null);
  for (let i = 1; i < n; i += 1) ret1[i] = c[i] / c[i - 1] - 1;

  const rsi = new Array(n).fill(null);
  let gainSum = 0;
  let lossSum = 0;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i < n; i += 1) {
    const ch = c[i] - c[i - 1];
    const gain = Math.max(ch, 0);
    const loss = Math.max(-ch, 0);
    if (i <= 14) {
      gainSum += gain;
      lossSum += loss;
      if (i === 14) {
        avgGain = gainSum / 14;
        avgLoss = lossSum / 14;
      }
    } else {
      avgGain = (avgGain * 13 + gain) / 14;
      avgLoss = (avgLoss * 13 + loss) / 14;
    }
    if (i >= 14) rsi[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }

  const atr = new Array(n).fill(null);
  const atrPct = new Array(n).fill(null);
  let trSum = 0;
  let atrVal = null;
  for (let i = 1; i < n; i += 1) {
    const tr = Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
    if (i <= 14) {
      trSum += tr;
      if (i === 14) {
        atrVal = trSum / 14;
        atr[i] = atrVal;
        atrPct[i] = (atrVal / c[i]) * 100;
      }
    } else {
      atrVal = (atrVal * 13 + tr) / 14;
      atr[i] = atrVal;
      atrPct[i] = (atrVal / c[i]) * 100;
    }
  }

  const feats = new Array(n).fill(null);
  let streakUp = 0;
  let streakDown = 0;
  for (let i = 1; i < n; i += 1) {
    if (ret1[i] > 0) {
      streakUp += 1;
      streakDown = 0;
    } else if (ret1[i] < 0) {
      streakDown += 1;
      streakUp = 0;
    } else {
      streakUp = 0;
      streakDown = 0;
    }
    if (i < 21 || atr[i] == null) continue;
    let high20 = -Infinity;
    let low20 = Infinity;
    let volSum = 0;
    let volCount = 0;
    for (let j = i - 19; j <= i; j += 1) {
      high20 = Math.max(high20, h[j]);
      low20 = Math.min(low20, l[j]);
      if (v[j] != null) {
        volSum += v[j];
        volCount += 1;
      }
    }
    let maxHigh20Prev = -Infinity;
    for (let j = i - 20; j < i; j += 1) maxHigh20Prev = Math.max(maxHigh20Prev, h[j]);
    let rangePos60 = null;
    if (i >= 60) {
      let high60 = -Infinity;
      let low60 = Infinity;
      for (let j = i - 59; j <= i; j += 1) {
        high60 = Math.max(high60, h[j]);
        low60 = Math.min(low60, l[j]);
      }
      rangePos60 = high60 > low60 ? (c[i] - low60) / (high60 - low60) : null;
    }
    let ma20 = null;
    let ma50 = null;
    if (i >= 19) {
      let s = 0;
      for (let j = i - 19; j <= i; j += 1) s += c[j];
      ma20 = s / 20;
    }
    if (i >= 49) {
      let s = 0;
      for (let j = i - 49; j <= i; j += 1) s += c[j];
      ma50 = s / 50;
    }
    const ret5 = i >= 5 ? c[i] / c[i - 5] - 1 : null;
    const ret20 = i >= 20 ? c[i] / c[i - 20] - 1 : null;
    const volAvg = volCount ? volSum / volCount : null;
    const volRatio = volAvg && v[i] != null ? v[i] / volAvg : null;
    const rangePos20 = high20 > low20 ? (c[i] - low20) / (high20 - low20) : null;
    const ma20Dist = ma20 ? ((c[i] - ma20) / ma20) * 100 : null;
    feats[i] = {
      i,
      close: c[i],
      ret1: ret1[i],
      ret5,
      ret20,
      rangePos20,
      rangePos60,
      volRatio,
      rsi: rsi[i],
      atrPct: atrPct[i],
      atrPctile: atrPct[i] != null ? pctRankAt(atrPct, i, 500, atrPct[i]) : null,
      ret1Rank: ret1[i] != null ? pctRankAt(ret1, i, 500, ret1[i]) : null,
      ma20Dist,
      ma20DistATR: ma20 && atr[i] ? (c[i] - ma20) / atr[i] : null,
      streakUp,
      streakDown,
      maxHigh20Prev: Number.isFinite(maxHigh20Prev) ? maxHigh20Prev : null,
    };
  }
  return feats;
}

function forwardAt(rows, i, horizon) {
  if (i + 1 >= rows.length) return null;
  const entry = rows[i + 1].o != null ? rows[i + 1].o : rows[i + 1].c;
  const exitIdx = i + horizon;
  if (entry == null || exitIdx >= rows.length) return null;
  const exit = rows[exitIdx].c;
  let mfe = -Infinity;
  let mae = Infinity;
  for (let j = i + 1; j <= exitIdx; j += 1) {
    if (rows[j].h != null) mfe = Math.max(mfe, rows[j].h / entry - 1);
    if (rows[j].l != null) mae = Math.min(mae, rows[j].l / entry - 1);
  }
  return {
    fwd: exit / entry - 1,
    mfe: Number.isFinite(mfe) ? mfe : null,
    mae: Number.isFinite(mae) ? mae : null,
  };
}

function pathStat(rows, i, horizon = 5) {
  if (i + 1 >= rows.length) return null;
  const entry = rows[i + 1].o != null ? rows[i + 1].o : rows[i + 1].c;
  if (entry == null) return null;
  for (let j = i + 1; j <= Math.min(i + horizon, rows.length - 1); j += 1) {
    const up = rows[j].h != null && rows[j].h >= entry * 1.01;
    const down = rows[j].l != null && rows[j].l <= entry * 0.99;
    if (up && down) return rows[j].c >= entry ? 'up' : 'down';
    if (up) return 'up';
    if (down) return 'down';
  }
  return 'flat';
}

function classifyState(f) {
  if (f.atrPctile != null && f.atrPctile <= 0.2) return { key: 'compression', label: '波动压缩' };
  if (f.rangePos20 != null && f.rangePos20 >= 0.85 && f.rsi != null && f.rsi >= 68) return { key: 'hot', label: '高位过热' };
  if (f.rangePos20 != null && f.rangePos20 <= 0.15 && f.rsi != null && f.rsi <= 32) return { key: 'cold', label: '低位承压' };
  if (f.ma20Dist != null && f.ret5 != null && f.ret20 != null) {
    if (f.ma20Dist > 0 && f.ret5 > 0.01 && f.ret20 > 0) return { key: 'up', label: '趋势偏多' };
    if (f.ma20Dist < 0 && f.ret5 < -0.01 && f.ret20 < 0) return { key: 'down', label: '趋势偏空' };
  }
  return { key: 'range', label: '区间震荡' };
}

function dedupeIndices(indices, gap) {
  const out = [];
  let last = -Infinity;
  for (const i of indices) {
    if (i - last >= gap) {
      out.push(i);
      last = i;
    }
  }
  return out;
}

function buildPatternStats(history) {
  const buckets = new Map(PATTERNS.map((p) => [p.key, { occurrences: [], currentAssets: [] }]));
  for (const asset of ASSETS) {
    if (!PATTERN_ASSETS.has(asset.key)) continue;
    const rows = history.series[asset.key];
    if (!rows) continue;
    const feats = computeFeatures(rows);
    for (const pattern of PATTERNS) {
      const hits = [];
      for (let i = 25; i < rows.length - 10; i += 1) {
        const f = feats[i];
        if (f && pattern.test(rows, f)) hits.push(i);
      }
      const picked = dedupeIndices(hits, 10);
      for (const i of picked) {
        const f5 = forwardAt(rows, i, 5);
        if (!f5) continue;
        const f10 = forwardAt(rows, i, 10);
        buckets.get(pattern.key).occurrences.push({
          date: rows[i].date,
          symbol: asset.key,
          fwd5: f5.fwd,
          fwd10: f10 ? f10.fwd : null,
          mfe5: f5.mfe,
          mae5: f5.mae,
        });
      }
      const lastIdx = rows.length - 1;
      const lastF = feats[lastIdx];
      if (lastF && pattern.test(rows, lastF)) buckets.get(pattern.key).currentAssets.push(asset.key);
    }
  }
  return PATTERNS.map((pattern) => {
    const occ = buckets.get(pattern.key).occurrences.sort((a, b) => (a.date < b.date ? -1 : 1));
    const n = occ.length;
    const split = Math.floor(n * 0.7);
    const train = occ.slice(0, split);
    const test = occ.slice(split);
    const stats = summarizeOccurrences(occ);
    const byAsset = {};
    for (const asset of ASSETS) {
      if (!PATTERN_ASSETS.has(asset.key)) continue;
      const own = occ.filter((o) => o.symbol === asset.key);
      if (own.length) byAsset[asset.key] = summarizeOccurrences(own);
    }
    return {
      key: pattern.key,
      label: pattern.label,
      ...stats,
      trainWin5: train.length ? train.filter((o) => o.fwd5 > 0).length / train.length : null,
      testWin5: test.length ? test.filter((o) => o.fwd5 > 0).length / test.length : null,
      lastFired: n ? occ[n - 1].date : null,
      currentAssets: [...new Set(buckets.get(pattern.key).currentAssets)],
      byAsset,
    };
  });
}

function summarizeOccurrences(occ) {
  const n = occ.length;
  const wins = occ.filter((o) => o.fwd5 > 0).length;
  const with10 = occ.filter((o) => o.fwd10 != null);
  return {
    samples: n,
    win5: n ? wins / n : null,
    avg5: mean(occ.map((o) => o.fwd5)),
    med5: median(occ.map((o) => o.fwd5)),
    win10: with10.length ? with10.filter((o) => o.fwd10 > 0).length / with10.length : null,
    avg10: mean(occ.map((o) => o.fwd10)),
    mfe5: mean(occ.map((o) => o.mfe5)),
    mae5: mean(occ.map((o) => o.mae5)),
  };
}

function buildAssetStates(history) {
  const states = [];
  for (const asset of ASSETS) {
    const rows = history.series[asset.key];
    if (!rows || rows.length < 80) continue;
    const feats = computeFeatures(rows);
    const last = rows.length - 1;
    const f = feats[last];
    if (!f) continue;
    const fired = PATTERN_ASSETS.has(asset.key)
      ? PATTERNS.filter((p) => p.test(rows, f)).map((p) => p.key)
      : [];
    states.push({
      symbol: asset.key,
      name: asset.name,
      kind: asset.kind,
      date: rows[last].date,
      close: rows[last].c,
      ret1: f.ret1,
      ret5: f.ret5,
      ret20: f.ret20,
      rangePos20: f.rangePos20,
      rsi: f.rsi,
      volRatio: f.volRatio,
      atrPct: f.atrPct,
      atrPctile: f.atrPctile,
      ma20Dist: f.ma20Dist,
      streakUp: f.streakUp,
      streakDown: f.streakDown,
      state: classifyState(f),
      fired,
    });
  }
  return states;
}

function zVector(feats, idx) {
  const f = feats[idx];
  if (!f) return null;
  const raw = [
    f.ret1,
    f.ret5,
    f.rangePos20,
    f.volRatio != null ? Math.log(f.volRatio) : null,
    f.rsi,
    f.atrPct,
  ];
  if (raw.some((v) => v == null)) return null;
  const start = Math.max(0, idx - 249);
  const z = [];
  for (let d = 0; d < raw.length; d += 1) {
    const vals = [];
    for (let j = start; j <= idx; j += 1) {
      const g = feats[j];
      if (!g) continue;
      const r = [
        g.ret1,
        g.ret5,
        g.rangePos20,
        g.volRatio != null ? Math.log(g.volRatio) : null,
        g.rsi,
        g.atrPct,
      ][d];
      if (r != null) vals.push(r);
    }
    if (vals.length < 80) return null;
    const mu = vals.reduce((s, v) => s + v, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((s, v) => s + (v - mu) ** 2, 0) / vals.length) || 1e-9;
    z.push((raw[d] - mu) / sd);
  }
  return z;
}

function buildSimilarity(history) {
  return SIM_ASSETS.map((key) => {
    const rows = history.series[key];
    if (!rows || rows.length < 320) return null;
    const feats = computeFeatures(rows);
    const n = rows.length;
    const cur = zVector(feats, n - 1);
    if (!cur) return null;
    const candidates = [];
    for (let i = 250; i < n - 11; i += 1) {
      if (n - 1 - i < 10) continue;
      const z = zVector(feats, i);
      if (!z) continue;
      let dist = 0;
      for (let d = 0; d < z.length; d += 1) dist += (cur[d] - z[d]) ** 2;
      candidates.push({ i, dist: Math.sqrt(dist) });
    }
    candidates.sort((a, b) => a.dist - b.dist);
    const picked = [];
    for (const cand of candidates) {
      if (picked.every((p) => Math.abs(p.i - cand.i) >= 10)) picked.push(cand);
      if (picked.length >= 40) break;
    }
    const matches = [];
    for (const p of picked) {
      const f5 = forwardAt(rows, p.i, 5);
      if (!f5) continue;
      const f10 = forwardAt(rows, p.i, 10);
      matches.push({
        date: rows[p.i].date,
        dist: p.dist,
        fwd5: f5.fwd,
        fwd10: f10 ? f10.fwd : null,
        mfe5: f5.mfe,
        mae5: f5.mae,
        path: pathStat(rows, p.i, 5),
      });
    }
    if (!matches.length) return null;
    const wins = matches.filter((m) => m.fwd5 > 0).length;
    const upFirst = matches.filter((m) => m.path === 'up').length;
    const downFirst = matches.filter((m) => m.path === 'down').length;
    const flat = matches.length - upFirst - downFirst;
    const recent = [...matches]
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 6)
      .map((m) => ({ date: m.date, fwd5: m.fwd5, dist: Number(m.dist.toFixed(2)) }));
    const f = feats[n - 1];
    return {
      symbol: key,
      name: ASSETS.find((a) => a.key === key)?.name || key,
      matches: matches.length,
      win5: wins / matches.length,
      avg5: mean(matches.map((m) => m.fwd5)),
      avg10: mean(matches.map((m) => m.fwd10)),
      mfe5: mean(matches.map((m) => m.mfe5)),
      mae5: mean(matches.map((m) => m.mae5)),
      upFirst: upFirst / matches.length,
      downFirst: downFirst / matches.length,
      flat: flat / matches.length,
      recent,
      features: {
        ret1: f.ret1,
        ret5: f.ret5,
        rangePos20: f.rangePos20,
        rsi: f.rsi,
        volRatio: f.volRatio,
        atrPctile: f.atrPctile,
      },
    };
  }).filter(Boolean);
}

function pearson(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i += 1) {
    const a = xs[i] - mx;
    const b = ys[i] - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  if (!Number.isFinite(num) || !Number.isFinite(dx) || !Number.isFinite(dy) || !dx || !dy) return null;
  return num / Math.sqrt(dx * dy);
}

function buildCorrelations(history) {
  const returns = {};
  for (const key of CORR_ASSETS) {
    const rows = history.series[key];
    if (!rows) {
      returns[key] = null;
      continue;
    }
    const map = new Map();
    for (let i = 1; i < rows.length; i += 1) {
      const prev = rows[i - 1].c;
      if (!Number.isFinite(prev) || prev <= 0) continue;
      const r = rows[i].c / prev - 1;
      if (Number.isFinite(r)) map.set(rows[i].date, r);
    }
    returns[key] = map;
  }
  const pair = (a, b, days) => {
    const ma = returns[a];
    const mb = returns[b];
    if (!ma || !mb) return null;
    const dates = [...ma.keys()].filter((d) => mb.has(d)).sort().slice(-days);
    if (dates.length < 15) return null;
    const xs = [];
    const ys = [];
    for (const d of dates) {
      const x = ma.get(d);
      const y = mb.get(d);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        xs.push(x);
        ys.push(y);
      }
    }
    if (xs.length < 15) return null;
    return pearson(xs, ys);
  };
  const labels = CORR_ASSETS;
  const make = (days) => labels.map((a) => labels.map((b) => (a === b ? 1 : pair(a, b, days))));
  const m30 = make(30);
  const m90 = make(90);
  const qi = labels.indexOf('QQQ');
  const bi = labels.indexOf('BTC');
  return { labels, m30, m90, btcQqq30: m30[bi]?.[qi] ?? null, btcQqq90: m90[bi]?.[qi] ?? null };
}

function buildRegime(assetStates, correlations) {
  const get = (key) => assetStates.find((a) => a.symbol === key);
  const qqq = get('QQQ');
  const btc = get('BTC');
  const vix = get('VIX');
  const dxy = get('DXY');
  const q5 = qqq?.ret5;
  const b5 = btc?.ret5;
  const v5 = vix?.ret5;
  const d5 = dxy?.ret5;
  let key = 'neutral';
  let label = '待确认';
  if (q5 != null && b5 != null && v5 != null && q5 > 0.005 && b5 > 0.005 && v5 < 0) {
    key = 'risk_on';
    label = '风险偏好';
  } else if (q5 != null && b5 != null && v5 != null && q5 < -0.005 && b5 < -0.005 && v5 > 0) {
    key = 'risk_off';
    label = '避险';
  } else if (q5 != null && b5 != null && Math.sign(q5) !== Math.sign(b5) && Math.abs(q5) > 0.005 && Math.abs(b5) > 0.005) {
    key = 'divergence';
    label = '分化';
  } else if (qqq?.atrPctile != null && qqq.atrPctile < 0.35) {
    key = 'compression';
    label = '波动压缩';
  }
  const reasons = [];
  if (q5 != null) reasons.push(`QQQ 5日 ${(q5 * 100).toFixed(2)}%`);
  if (b5 != null) reasons.push(`BTC 5日 ${(b5 * 100).toFixed(2)}%`);
  if (v5 != null) reasons.push(`VIX 5日 ${(v5 * 100).toFixed(1)}%`);
  if (d5 != null) reasons.push(`美元 5日 ${(d5 * 100).toFixed(2)}%`);
  return { key, label, reasons, btcQqqCorr30: correlations.btcQqq30 };
}

function buildOpportunities(assetStates, patterns, regime) {
  const patternMap = new Map(patterns.map((p) => [p.key, p]));
  const rows = [];
  for (const asset of assetStates) {
    for (const pk of asset.fired) {
      const p = patternMap.get(pk);
      if (!p) continue;
      const own = p.byAsset?.[asset.symbol];
      const basis = own && own.samples >= 8 ? 'asset' : 'pooled';
      const stats = basis === 'asset' ? own : p;
      if (basis === 'pooled' && p.samples < 20) continue;
      if (stats.samples < 8 || stats.avg5 == null || Math.abs(stats.avg5) < 0.0015) continue;
      const direction = stats.avg5 > 0 ? 'long' : 'short';
      let env = 'neutral';
      if (regime.key === 'risk_on') env = direction === 'long' ? 'support' : 'against';
      else if (regime.key === 'risk_off') env = direction === 'short' ? 'support' : 'against';
      const score = Math.abs(stats.avg5) * 100 * Math.min(1, stats.samples / 60)
        + ((stats.win5 ?? 0.5) - 0.5) * 20
        + (env === 'support' ? 1.5 : env === 'against' ? -1.5 : 0);
      rows.push({
        symbol: asset.symbol,
        name: asset.name,
        patternKey: pk,
        patternLabel: p.label,
        basis,
        direction,
        samples: stats.samples,
        win5: stats.win5,
        avg5: stats.avg5,
        avg10: stats.avg10,
        env,
        state: asset.state,
        score: Number(score.toFixed(2)),
      });
    }
  }
  rows.sort((a, b) => b.score - a.score);
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    if (seen.has(row.symbol)) continue;
    seen.add(row.symbol);
    out.push(row);
    if (out.length >= 6) break;
  }
  return out;
}

function buildNotes(history, patterns) {
  const notes = [
    '全部为日线口径：BTC 为 UTC 日，ETF 为交易所交易日，宏观序列为 FRED 日度值。',
    '最新一根日线可能尚未收盘，当前状态与触发会在盘中变化；历史统计只使用已走完的 K 线。',
    '规律样本在计数时按 10 日间隔去重，次日开盘入场；未计成本、滑点与容量。',
    '训练 / 验证按时间先后 7:3 切分，只用于观察规律是否稳定，不等于可交易优势。',
    '样本区间包含多轮单边行情，平均收益可能受阶段偏差影响，需要分市场环境再看。',
    '相似状态使用近 250 日 z-score 距离，候选日与当前日至少间隔 10 日，前视从下一交易日开始。',
    'VIX、美债收益率、美元指数只有单值序列，不参与形态规律库。',
  ];
  const weak = patterns.filter((p) => p.samples < 20).map((p) => p.label);
  if (weak.length) notes.push(`样本不足 20 的规律：${weak.join('、')}。`);
  if (history.warnings?.length) notes.push(...history.warnings);
  return notes;
}

async function buildResearchPayload(force) {
  const now = Date.now();
  if (!force && payloadCache.payload && now - payloadCache.at < PAYLOAD_TTL_MS) {
    return payloadCache.payload;
  }
  const history = await getHistory(false);
  const availableKeys = Object.keys(history.series);
  if (availableKeys.length < 3) {
    return {
      available: false,
      error: '历史行情不足，至少需要 3 个资产',
      warnings: history.warnings || [],
    };
  }
  const assetStates = buildAssetStates(history);
  const patterns = buildPatternStats(history);
  const correlations = buildCorrelations(history);
  const similarity = buildSimilarity(history);
  const regime = buildRegime(assetStates, correlations);
  const opportunities = buildOpportunities(assetStates, patterns, regime);
  let from = null;
  let to = null;
  for (const rows of Object.values(history.series)) {
    if (!rows.length) continue;
    if (!from || rows[0].date < from) from = rows[0].date;
    if (!to || rows[rows.length - 1].date > to) to = rows[rows.length - 1].date;
  }
  const payload = {
    available: true,
    updatedAt: new Date().toISOString(),
    historyFetchedAt: new Date(history.fetchedAt).toISOString(),
    window: { from, to, assets: availableKeys.length },
    regime,
    assets: assetStates,
    patterns,
    similarity,
    correlations,
    opportunities,
    notes: buildNotes(history, patterns),
  };
  payloadCache = { at: now, payload };
  return payload;
}

module.exports = { buildResearchPayload, getHistory, computeFeatures };
