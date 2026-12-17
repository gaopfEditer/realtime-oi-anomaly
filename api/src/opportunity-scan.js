'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { netFetch } = require('./net-fetch');

const ROOT = path.join(__dirname, '..', '..');
const DATA_DIR = path.join(__dirname, '..', 'data');
const CACHE_DIR = path.join(DATA_DIR, 'opportunity-cache');
const OUT_DIR = path.join(ROOT, 'backtest-results', 'opportunities');
const LATEST_PATH = path.join(OUT_DIR, 'latest.json');
const ASSETS_PATH = path.join(__dirname, '..', 'config', 'assets.json');

const COST_PER_SIDE = 0.0005;
const STOP_ATR = 1.6;
const TARGET_R = 2.8;
const HOLD_MULT = 1.8;
const MAX_COST_R = 0.08;
const BASELINE_EXIT = { stopAtr: 1.5, targetR: 2, holdMult: 1, costGate: false };
const MIN_BARS = 120;

const CRYPTO_TF = ['15m', '1h', '4h', '1d'];
const TRADFI_TF = ['1h', '4h', '1d', '1w'];

const MAX_BARS = { '15m': 16, '1h': 12, '4h': 10, '1d': 10, '1w': 8 };
const CACHE_TTL_MS = { '15m': 8 * 60 * 1000, '1h': 20 * 60 * 1000, '4h': 40 * 60 * 1000, '1d': 2 * 60 * 60 * 1000, '1w': 6 * 60 * 60 * 1000 };

const PERP_MAP = {
  QQQ: 'QQQUSDT', SPY: 'SPYUSDT', IWM: 'IWMUSDT', DIA: 'DIAUSDT', SMH: 'SMHUSDT',
  NVDA: 'NVDAUSDT', MSFT: 'MSFTUSDT', AAPL: 'AAPLUSDT', GOOGL: 'GOOGLUSDT', AMZN: 'AMZNUSDT',
  META: 'METAUSDT', AVGO: 'AVGOUSDT', AMD: 'AMDUSDT', MU: 'MUUSDT', TSLA: 'TSLAUSDT',
  PLTR: 'PLTRUSDT', COIN: 'COINUSDT', MSTR: 'MSTRUSDT', LLY: 'LLYUSDT', HOOD: 'HOODUSDT',
  XAUUSD: 'XAUUSDT', XAGUSD: 'XAGUSDT', WTI: 'CLUSDT', EWJ: 'EWJUSDT',
};

const ETF_SYMBOLS = new Set(['QQQ', 'SPY', 'IWM', 'DIA', 'SMH', 'RSP', 'TLT', 'GLD', 'KWEB', 'EWJ', 'HYG']);

const YAHOO_SYMBOL = {
  QQQ: 'QQQ', SPY: 'SPY', IWM: 'IWM', DIA: 'DIA', SMH: 'SMH', RSP: 'RSP',
  VIX: '^VIX', DXY: 'DX-Y.NYB', US10Y: '^TNX', TLT: 'TLT', GLD: 'GLD',
  NVDA: 'NVDA', MSFT: 'MSFT', AAPL: 'AAPL', GOOGL: 'GOOGL', AMZN: 'AMZN',
  META: 'META', AVGO: 'AVGO', AMD: 'AMD', MU: 'MU', TSLA: 'TSLA', PLTR: 'PLTR',
  COIN: 'COIN', MSTR: 'MSTR', LLY: 'LLY', HOOD: 'HOOD',
  XAUUSD: 'GC=F', XAGUSD: 'SI=F', WTI: 'CL=F', HG: 'HG=F',
  EURUSD: 'EURUSD=X', USDJPY: 'USDJPY=X', USDCNH: 'CNH=X',
  HSI: '^HSI', NKY: '^N225', DAX: '^GDAXI', KWEB: 'KWEB', EWJ: 'EWJ', HYG: 'HYG',
};

const STRATEGIES = [
  { id: 's01', name: '多周期趋势共振', regimes: ['trend_up', 'trend_down'] },
  { id: 's02', name: '极端涨跌反转', regimes: ['extreme'] },
  { id: 's03', name: '波动率压缩突破', regimes: ['compression'] },
  { id: 's04', name: '突破回踩确认', regimes: ['trend_up', 'trend_down'] },
  { id: 's05', name: '假突破反转', regimes: ['range', 'compression'] },
  { id: 's07', name: '量价异常与吸收', regimes: ['range', 'extreme'] },
  { id: 's10', name: '缺口回补', regimes: [], dailyOnly: true },
];

let scanState = { running: false, startedAt: null, error: null, progress: '' };
let latestMem = null;

function ensureDirs() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hkNow() {
  return new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Hong_Kong', hour12: false });
}

async function fetchJson(url, headers = {}) {
  const res = await netFetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; EzRadar/1.0)', Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url.split('?')[0]}`);
  return res.json();
}

function cachePath(symbol, tf) {
  return path.join(CACHE_DIR, `${symbol}_${tf}.json`);
}

function readCache(symbol, tf) {
  try {
    const raw = JSON.parse(fs.readFileSync(cachePath(symbol, tf), 'utf8'));
    if (raw && Array.isArray(raw.rows) && Date.now() - raw.fetchedAt < (CACHE_TTL_MS[tf] || 600000)) return raw;
  } catch (_err) { /* miss */ }
  return null;
}

function writeCache(symbol, tf, payload) {
  try {
    fs.writeFileSync(cachePath(symbol, tf), JSON.stringify(payload));
  } catch (_err) { /* best effort */ }
}

function loadUniverse() {
  const cfg = JSON.parse(fs.readFileSync(ASSETS_PATH, 'utf8'));
  const assets = (cfg.assets || []).map((a) => ({
    symbol: a.symbol,
    name: a.name,
    group: a.group,
    kind: a.group === 'crypto' ? 'crypto' : 'tradfi',
  }));
  if (!assets.some((a) => a.symbol === 'GLD')) {
    assets.push({ symbol: 'GLD', name: '黄金ETF', group: 'macro', kind: 'tradfi' });
  }
  return assets;
}

function timeframesFor(asset) {
  return asset.kind === 'crypto' ? CRYPTO_TF : TRADFI_TF;
}

async function fetchBinanceKlines(pair, interval, pages) {
  const bases = [
    'https://data-api.binance.vision/api/v3/klines',
    'https://fapi.binance.com/fapi/v1/klines',
  ];
  let lastErr = null;
  for (const base of bases) {
    try {
      const chunks = [];
      let endTime = Date.now();
      for (let p = 0; p < pages; p += 1) {
        const url = `${base}?symbol=${pair}&interval=${interval}&limit=1000&endTime=${endTime}`;
        const rows = await fetchJson(url);
        if (!Array.isArray(rows) || !rows.length) break;
        chunks.unshift(rows);
        endTime = rows[0][0] - 1;
        if (rows.length < 1000) break;
        await sleep(60);
      }
      const now = Date.now();
      const out = [];
      const seen = new Set();
      for (const chunk of chunks) {
        for (const r of chunk) {
          if (seen.has(r[0])) continue;
          seen.add(r[0]);
          const closeTime = Number(r[6]);
          out.push({
            t: Number(r[0]),
            date: new Date(r[0]).toISOString(),
            o: Number(r[1]),
            h: Number(r[2]),
            l: Number(r[3]),
            c: Number(r[4]),
            v: Number(r[5]),
            closed: closeTime < now,
          });
        }
      }
      out.sort((a, b) => a.t - b.t);
      if (out.length >= 80) return { rows: out, source: base.includes('fapi') ? 'binance-futures' : 'binance-spot' };
      lastErr = new Error(`binance rows too few ${pair} ${interval}`);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`binance failed ${pair}`);
}

function parseYahoo(json) {
  const result = json && json.chart && json.chart.result && json.chart.result[0];
  if (!result || !Array.isArray(result.timestamp)) throw new Error('yahoo empty');
  const q = result.indicators && result.indicators.quote && result.indicators.quote[0];
  if (!q) throw new Error('yahoo quote missing');
  const rows = [];
  for (let i = 0; i < result.timestamp.length; i += 1) {
    const c = q.close[i];
    if (c == null || !Number.isFinite(c)) continue;
    const t = result.timestamp[i] * 1000;
    rows.push({
      t,
      date: new Date(t).toISOString(),
      o: q.open[i] == null ? c : q.open[i],
      h: q.high[i] == null ? c : q.high[i],
      l: q.low[i] == null ? c : q.low[i],
      c,
      v: q.volume[i] == null ? null : q.volume[i],
      closed: true,
    });
  }
  if (rows.length) rows[rows.length - 1].closed = false;
  return rows;
}

async function fetchYahoo(symbol, interval, range) {
  const y = YAHOO_SYMBOL[symbol] || symbol;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(y)}?interval=${interval}&range=${range}&includePrePost=false`;
  const json = await fetchJson(url);
  const rows = parseYahoo(json);
  if (rows.length < 40) throw new Error(`yahoo rows too few ${symbol} ${interval}`);
  return { rows, source: 'yahoo-chart' };
}

function aggregate4h(rows) {
  const byDay = new Map();
  for (const r of rows) {
    const day = r.date.slice(0, 10);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(r);
  }
  const out = [];
  for (const bars of byDay.values()) {
    for (let i = 0; i < bars.length; i += 4) {
      const slice = bars.slice(i, i + 4);
      if (slice.length < 2) continue;
      let vol = 0;
      let volN = 0;
      for (const b of slice) {
        if (b.v != null) {
          vol += b.v;
          volN += 1;
        }
      }
      out.push({
        t: slice[0].t,
        date: slice[0].date,
        o: slice[0].o,
        h: Math.max(...slice.map((x) => x.h)),
        l: Math.min(...slice.map((x) => x.l)),
        c: slice[slice.length - 1].c,
        v: volN ? vol : null,
        closed: slice.every((x) => x.closed !== false) && slice.length === 4,
      });
    }
  }
  return out;
}

async function fetchBuffer(url) {
  const res = await netFetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; EzRadar/1.0)' },
    signal: AbortSignal.timeout(30000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

function unzipFirstCsv(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('zip 目录缺失');
  const entries = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let e = 0; e < entries; e += 1) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip 目录损坏');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString();
    p += 46 + nameLen + extraLen + commentLen;
    if (!name.toLowerCase().endsWith('.csv')) continue;
    const localName = buf.readUInt16LE(localOff + 26);
    const localExtra = buf.readUInt16LE(localOff + 28);
    const start = localOff + 30 + localName + localExtra;
    const compressed = buf.slice(start, start + compSize);
    const raw = method === 0 ? compressed : zlib.inflateRawSync(compressed);
    return raw.toString('utf8');
  }
  throw new Error('zip 内没有 csv');
}

function parseKlineCsv(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('open_time')) continue;
    const p = line.split(',');
    const t = Number(p[0]);
    if (!Number.isFinite(t) || !Number.isFinite(Number(p[4]))) continue;
    rows.push({
      t,
      date: new Date(t).toISOString(),
      o: Number(p[1]),
      h: Number(p[2]),
      l: Number(p[3]),
      c: Number(p[4]),
      v: Number(p[5]),
      closed: true,
    });
  }
  return rows;
}

function recentMonths(count) {
  const out = [];
  const now = new Date();
  for (let i = 1; i <= count; i += 1) {
    const x = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push(`${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

function currentMonthDays() {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const out = [];
  for (let day = 1; day < now.getUTCDate(); day += 1) {
    out.push(`${y}-${m}-${String(day).padStart(2, '0')}`);
  }
  return out;
}

async function fetchArchiveHourly(pair) {
  const rows = [];
  const seen = new Set();
  const urls = [];
  for (const ym of recentMonths(5).reverse()) {
    urls.push(`https://data.binance.vision/data/futures/um/monthly/klines/${pair}/1h/${pair}-1h-${ym}.zip`);
  }
  for (const day of currentMonthDays()) {
    urls.push(`https://data.binance.vision/data/futures/um/daily/klines/${pair}/1h/${pair}-1h-${day}.zip`);
  }
  let hit = 0;
  for (const url of urls) {
    const buf = await fetchBuffer(url);
    if (!buf) continue;
    hit += 1;
    for (const row of parseKlineCsv(unzipFirstCsv(buf))) {
      if (seen.has(row.t)) continue;
      seen.add(row.t);
      rows.push(row);
    }
  }
  rows.sort((a, b) => a.t - b.t);
  if (hit === 0 || rows.length < 80) throw new Error(`归档K线不足 ${pair}`);
  return { rows, source: 'binance-vision-um-1h' };
}

function parseNum(v) {
  if (v == null) return null;
  const n = Number(String(v).replace(/[$,%]/g, '').trim());
  return Number.isFinite(n) ? n : null;
}

function mmddyyyyToIso(v) {
  const m = String(v || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}

async function fetchNasdaqDaily(symbol) {
  const assetclass = ETF_SYMBOLS.has(symbol) ? 'etf' : 'stocks';
  const to = new Date().toISOString().slice(0, 10);
  const url = `https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/historical`
    + `?assetclass=${assetclass}&fromdate=2021-01-01&todate=${to}&limit=9999`;
  const body = await fetchJson(url, {
    Accept: 'application/json',
    Origin: 'https://www.nasdaq.com',
    Referer: 'https://www.nasdaq.com/',
  });
  const raw = body?.data?.tradesTable?.rows || [];
  const rows = raw.map((r) => {
    const date = mmddyyyyToIso(r.date);
    const c = parseNum(r.close);
    if (!date || c == null) return null;
    return {
      t: Date.parse(`${date}T00:00:00Z`),
      date,
      o: parseNum(r.open) ?? c,
      h: parseNum(r.high) ?? c,
      l: parseNum(r.low) ?? c,
      c,
      v: parseNum(r.volume),
      closed: true,
    };
  }).filter(Boolean).reverse();
  if (rows.length) rows[rows.length - 1].closed = false;
  if (rows.length < 80) throw new Error(`nasdaq rows too few ${symbol}`);
  return { rows, source: 'nasdaq-daily' };
}

function aggregateDaily(rows) {
  const byDay = new Map();
  for (const r of rows) {
    const day = r.date.slice(0, 10);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(r);
  }
  const out = [];
  for (const [day, bars] of byDay.entries()) {
    out.push({
      t: bars[0].t,
      date: day,
      o: bars[0].o,
      h: Math.max(...bars.map((x) => x.h)),
      l: Math.min(...bars.map((x) => x.l)),
      c: bars[bars.length - 1].c,
      v: bars.reduce((s, x) => s + (x.v || 0), 0),
      closed: true,
    });
  }
  return out;
}

function aggregateWeekly(rows) {
  const buckets = new Map();
  for (const r of rows) {
    const d = new Date(r.t || Date.parse(`${String(r.date).slice(0, 10)}T00:00:00Z`));
    const day = (d.getUTCDay() + 6) % 7;
    const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day));
    const key = monday.toISOString().slice(0, 10);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(r);
  }
  const out = [];
  for (const [key, bars] of buckets.entries()) {
    out.push({
      t: bars[0].t,
      date: key,
      o: bars[0].o,
      h: Math.max(...bars.map((x) => x.h)),
      l: Math.min(...bars.map((x) => x.l)),
      c: bars[bars.length - 1].c,
      v: bars.reduce((s, x) => s + (x.v || 0), 0),
      closed: true,
    });
  }
  if (out.length) out[out.length - 1].closed = false;
  return out;
}

async function loadTradfiHourly(asset, force) {
  if (!force) {
    const cached = readCache(asset.symbol, '1h');
    if (cached) return cached;
  }
  const pair = PERP_MAP[asset.symbol];
  if (!pair) throw new Error(`${asset.symbol} 没有可用的小时线归档`);
  const payload = await fetchArchiveHourly(pair);
  payload.fetchedAt = Date.now();
  writeCache(asset.symbol, '1h', payload);
  return payload;
}

async function loadTradfiDaily(asset, force) {
  if (!force) {
    const cached = readCache(asset.symbol, '1d');
    if (cached) return cached;
  }
  let payload;
  try {
    payload = await fetchNasdaqDaily(asset.symbol);
  } catch (err) {
    const hourly = await loadTradfiHourly(asset, force);
    payload = { rows: aggregateDaily(hourly.rows), source: 'binance-vision-agg-1d' };
  }
  payload.fetchedAt = Date.now();
  writeCache(asset.symbol, '1d', payload);
  return payload;
}

async function loadSeries(asset, tf, force) {
  if (!force) {
    const cached = readCache(asset.symbol, tf);
    if (cached) return cached;
  }
  let payload;
  if (asset.kind === 'crypto') {
    const pair = `${asset.symbol}USDT`;
    const pages = tf === '15m' ? 4 : tf === '1h' ? 3 : 2;
    payload = await fetchBinanceKlines(pair, tf, pages);
  } else if (tf === '1h') {
    payload = await loadTradfiHourly(asset, force);
  } else if (tf === '4h') {
    const hourly = await loadTradfiHourly(asset, force);
    payload = { rows: aggregate4h(hourly.rows), source: 'binance-vision-agg-4h' };
  } else if (tf === '1d') {
    payload = await loadTradfiDaily(asset, force);
  } else if (tf === '1w') {
    const daily = await loadTradfiDaily(asset, force);
    payload = { rows: aggregateWeekly(daily.rows), source: `${daily.source}-agg-1w` };
  } else {
    throw new Error(`unsupported tf ${tf}`);
  }
  payload.fetchedAt = Date.now();
  payload.symbol = asset.symbol;
  payload.tf = tf;
  writeCache(asset.symbol, tf, payload);
  return payload;
}

function emaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  const k = 2 / (period + 1);
  let prev = null;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (!Number.isFinite(v)) {
      out[i] = prev;
      continue;
    }
    prev = prev == null ? v : v * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function pctRankAt(series, i, lookback, value) {
  if (!Number.isFinite(value)) return null;
  let count = 0;
  let below = 0;
  const start = Math.max(0, i - lookback + 1);
  for (let j = start; j <= i; j += 1) {
    const v = series[j];
    if (!Number.isFinite(v)) continue;
    count += 1;
    if (v <= value) below += 1;
  }
  return count >= 30 ? below / count : null;
}

function buildContext(rows) {
  const n = rows.length;
  const c = rows.map((r) => r.c);
  const o = rows.map((r) => (r.o != null ? r.o : r.c));
  const h = rows.map((r) => (r.h != null ? r.h : r.c));
  const l = rows.map((r) => (r.l != null ? r.l : r.c));
  const v = rows.map((r) => r.v);
  const volOkSeries = v.filter((x) => x > 0).length > n * 0.5;
  const ret1 = new Array(n).fill(null);
  for (let i = 1; i < n; i += 1) ret1[i] = c[i - 1] ? c[i] / c[i - 1] - 1 : null;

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
        atrPct[i] = c[i] ? (atrVal / c[i]) * 100 : null;
      }
    } else {
      atrVal = (atrVal * 13 + tr) / 14;
      atr[i] = atrVal;
      atrPct[i] = c[i] ? (atrVal / c[i]) * 100 : null;
    }
  }

  const ema20 = emaSeries(c, 20);
  const ema50 = emaSeries(c, 50);
  const volRatio = new Array(n).fill(null);
  const maxHigh20Prev = new Array(n).fill(null);
  const low20Prev = new Array(n).fill(null);
  const rangePos60 = new Array(n).fill(null);
  const bbW = new Array(n).fill(null);
  const ret1Rank = new Array(n).fill(null);
  const atrPctile = new Array(n).fill(null);
  const bbPct = new Array(n).fill(null);

  for (let i = 20; i < n; i += 1) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - 20; j < i; j += 1) {
      hi = Math.max(hi, h[j]);
      lo = Math.min(lo, l[j]);
    }
    maxHigh20Prev[i] = Number.isFinite(hi) ? hi : null;
    low20Prev[i] = Number.isFinite(lo) ? lo : null;
    if (volOkSeries) {
      let sum = 0;
      let cnt = 0;
      for (let j = i - 20; j < i; j += 1) {
        if (v[j] > 0) {
          sum += v[j];
          cnt += 1;
        }
      }
      volRatio[i] = cnt && v[i] > 0 ? v[i] / (sum / cnt) : null;
    }
    if (i >= 59) {
      let high60 = -Infinity;
      let low60 = Infinity;
      for (let j = i - 59; j <= i; j += 1) {
        high60 = Math.max(high60, h[j]);
        low60 = Math.min(low60, l[j]);
      }
      rangePos60[i] = high60 > low60 ? (c[i] - low60) / (high60 - low60) : null;
    }
    if (i >= 19) {
      let s = 0;
      for (let j = i - 19; j <= i; j += 1) s += c[j];
      const mu = s / 20;
      let sq = 0;
      for (let j = i - 19; j <= i; j += 1) sq += (c[j] - mu) ** 2;
      bbW[i] = mu > 0 ? (4 * Math.sqrt(sq / 20) / mu) * 100 : null;
    }
  }
  for (let i = 0; i < n; i += 1) {
    ret1Rank[i] = pctRankAt(ret1, i, 120, ret1[i]);
    atrPctile[i] = pctRankAt(atrPct, i, 120, atrPct[i]);
    bbPct[i] = pctRankAt(bbW, i, 120, bbW[i]);
  }

  const state = new Array(n).fill(null);
  for (let i = 0; i < n; i += 1) {
    let trend = null;
    if (ema20[i] != null && ema50[i] != null && i >= 5 && ema20[i - 5] != null) {
      if (ema20[i] > ema50[i] && c[i] > ema20[i] && ema20[i] > ema20[i - 5]) trend = 'up';
      else if (ema20[i] < ema50[i] && c[i] < ema20[i] && ema20[i] < ema20[i - 5]) trend = 'down';
    }
    const active = [trend === 'up' ? 'trend_up' : trend === 'down' ? 'trend_down' : 'range'];
    const extreme = (atrPctile[i] != null && atrPctile[i] >= 0.95)
      || (ret1Rank[i] != null && (ret1Rank[i] >= 0.95 || ret1Rank[i] <= 0.05))
      || (rsi[i] != null && (rsi[i] >= 75 || rsi[i] <= 25));
    if (extreme) active.push('extreme');
    const compressed = (atrPctile[i] != null && atrPctile[i] <= 0.25) || (bbPct[i] != null && bbPct[i] <= 0.25);
    if (compressed) active.push('compression');
    let label = 'range';
    if (extreme) label = 'extreme';
    else if (trend) label = `trend_${trend}`;
    else if (compressed) label = 'compression';
    state[i] = { active, label, trend };
  }

  return {
    n, rows, c, o, h, l, v, ret1, rsi, atr, atrPct, ema20, ema50, volRatio,
    maxHigh20Prev, low20Prev, rangePos60, ret1Rank, atrPctile, bbPct, state, volOkSeries,
  };
}

function volPass(x, i, pred) {
  if (!x.volOkSeries) return true;
  return pred(x.volRatio[i]);
}

function signalAt(x, i, id, asset, tf) {
  if (i < 60 || !x.state[i] || x.atr[i] == null) return null;
  const st = x.state[i];
  const rng = x.h[i] - x.l[i];
  if (id === 's01') {
    if (!st || (st.trend !== 'up' && st.trend !== 'down')) return null;
    const atrOk = x.atrPctile[i] == null || x.atrPctile[i] < 0.9;
    if (!atrOk) return null;
    if (!volPass(x, i, (vr) => vr == null || vr >= 1)) return null;
    if (st.trend === 'up' && x.ret1[i] > 0) return 'long';
    if (st.trend === 'down' && x.ret1[i] < 0) return 'short';
    return null;
  }
  if (id === 's02') {
    if (x.ret1Rank[i] == null || x.rsi[i] == null || !(rng > 0)) return null;
    const closePos = (x.c[i] - x.l[i]) / rng;
    if (!volPass(x, i, (vr) => (vr ?? 0) >= 1.2)) return null;
    if (x.ret1Rank[i] >= 0.95 && x.rsi[i] >= 70 && closePos <= 0.5) return 'short';
    if (x.ret1Rank[i] <= 0.05 && x.rsi[i] <= 30 && closePos >= 0.5) return 'long';
    return null;
  }
  if (id === 's03') {
    const prev = x.state[i - 1];
    if (!prev || !prev.active.includes('compression')) return null;
    if (!volPass(x, i, (vr) => (vr ?? 0) >= 1.5)) return null;
    if (x.maxHigh20Prev[i] != null && x.c[i] > x.maxHigh20Prev[i]) return 'long';
    if (x.low20Prev[i] != null && x.c[i] < x.low20Prev[i]) return 'short';
    return null;
  }
  if (id === 's04') {
    if (!volPass(x, i, (vr) => (vr ?? 0) < 1.4)) return null;
    for (let k = i - 1; k >= i - 8 && k > 0; k -= 1) {
      if (x.maxHigh20Prev[k] != null && x.c[k] > x.maxHigh20Prev[k]) {
        const level = x.maxHigh20Prev[k];
        if (x.l[i] <= level * 1.003 && x.c[i] > level && x.c[i] > x.o[i]) return 'long';
        break;
      }
      if (x.low20Prev[k] != null && x.c[k] < x.low20Prev[k]) {
        const level = x.low20Prev[k];
        if (x.h[i] >= level * 0.997 && x.c[i] < level && x.c[i] < x.o[i]) return 'short';
        break;
      }
    }
    return null;
  }
  if (id === 's05') {
    if (!volPass(x, i, (vr) => (vr ?? 0) >= 1.5)) return null;
    if (x.maxHigh20Prev[i] != null && x.h[i] > x.maxHigh20Prev[i] && x.c[i] < x.maxHigh20Prev[i] && x.c[i] < x.o[i]) return 'short';
    if (x.low20Prev[i] != null && x.l[i] < x.low20Prev[i] && x.c[i] > x.low20Prev[i] && x.c[i] > x.o[i]) return 'long';
    return null;
  }
  if (id === 's07') {
    if (x.rangePos60[i] == null || !(rng > 0)) return null;
    if (!volPass(x, i, (vr) => (vr ?? 0) >= 1.8)) return null;
    const upperWick = (x.h[i] - Math.max(x.c[i], x.o[i])) / rng;
    const lowerWick = (Math.min(x.c[i], x.o[i]) - x.l[i]) / rng;
    if (x.rangePos60[i] >= 0.65 && upperWick >= 0.55 && x.c[i] < x.o[i]) return 'short';
    if (x.rangePos60[i] <= 0.35 && lowerWick >= 0.55 && x.c[i] > x.o[i]) return 'long';
    return null;
  }
  if (id === 's10') {
    if (tf !== '1d' || !asset || asset.kind !== 'tradfi' || i < 1 || x.atr[i - 1] == null) return null;
    const gap = x.o[i] - x.c[i - 1];
    if (Math.abs(gap) < 0.75 * x.atr[i - 1]) return null;
    return gap > 0 ? 'short' : 'long';
  }
  return null;
}

function regimeOk(x, i, def) {
  if (!def.regimes || !def.regimes.length) return true;
  const st = def.id === 's03' ? x.state[i - 1] : x.state[i];
  if (!st) return false;
  return def.regimes.some((r) => st.active.includes(r) || st.label === r);
}

function simulateTrade(x, i, side, tf, kind, opts) {
  const entryIdx = kind === 'gap' ? i : i + 1;
  if (entryIdx >= x.n) return null;
  const entry = kind === 'gap' ? x.o[i] : x.o[entryIdx];
  const atr = kind === 'gap' ? x.atr[i - 1] : x.atr[i];
  if (!(entry > 0) || !(atr > 0)) return null;
  const stopAtr = opts && opts.stopAtr != null ? opts.stopAtr : STOP_ATR;
  const targetR = opts && opts.targetR != null ? opts.targetR : TARGET_R;
  const holdMult = opts && opts.holdMult != null ? opts.holdMult : HOLD_MULT;
  const stopDist = (kind === 'gap' ? 1 : stopAtr) * atr;
  const stop = side === 'long' ? entry - stopDist : entry + stopDist;
  let target;
  if (kind === 'gap') target = x.c[i - 1];
  else target = side === 'long' ? entry + targetR * stopDist : entry - targetR * stopDist;
  const maxBars = kind === 'gap' ? 2 : Math.max(2, Math.round((MAX_BARS[tf] || 10) * holdMult));
  const last = Math.min(x.n - 1, entryIdx + maxBars - 1);
  let exit = x.c[last];
  let exitIdx = last;
  let reason = 'time';
  for (let j = entryIdx; j <= last; j += 1) {
    if (side === 'long') {
      if (x.l[j] <= stop) {
        exit = stop;
        exitIdx = j;
        reason = 'stop';
        break;
      }
      if (x.h[j] >= target) {
        exit = target;
        exitIdx = j;
        reason = 'target';
        break;
      }
    } else {
      if (x.h[j] >= stop) {
        exit = stop;
        exitIdx = j;
        reason = 'stop';
        break;
      }
      if (x.l[j] <= target) {
        exit = target;
        exitIdx = j;
        reason = 'target';
        break;
      }
    }
  }
  const raw = side === 'long' ? exit - entry : entry - exit;
  const cost = 2 * COST_PER_SIDE * entry;
  const r = (raw - cost) / stopDist;
  return { entryIdx, exitIdx, entry, exit, r, reason, side, costR: cost / stopDist };
}

function summarizeTrades(trades) {
  if (!trades.length) {
    return { trades: 0, wins: 0, winRate: null, expectancyR: null, profitFactor: null, totalR: 0, maxDrawdownR: 0 };
  }
  let wins = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let total = 0;
  let peak = 0;
  let equity = 0;
  let maxDd = 0;
  for (const t of trades) {
    total += t.r;
    if (t.r > 0) {
      wins += 1;
      grossWin += t.r;
    } else {
      grossLoss += Math.abs(t.r);
    }
    equity += t.r;
    peak = Math.max(peak, equity);
    maxDd = Math.min(maxDd, equity - peak);
  }
  return {
    trades: trades.length,
    wins,
    winRate: Number((wins / trades.length).toFixed(4)),
    expectancyR: Number((total / trades.length).toFixed(4)),
    profitFactor: grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(3)) : (grossWin > 0 ? 99 : 0),
    totalR: Number(total.toFixed(3)),
    maxDrawdownR: Number(maxDd.toFixed(3)),
  };
}

function barDay(row) {
  return String(row && row.date ? row.date : '').slice(0, 10);
}

function backtestStrategy(x, def, asset, tf, range, opts) {
  const trades = [];
  let busyUntil = -1;
  const start = 60;
  const end = x.n - 2;
  for (let i = start; i < end; i += 1) {
    if (i <= busyUntil) continue;
    if (x.rows[i].closed === false) continue;
    const day = barDay(x.rows[i]);
    if (range && range.from && day < range.from) continue;
    if (range && range.to && day > range.to) continue;
    if (!regimeOk(x, i, def)) continue;
    const side = signalAt(x, i, def.id, asset, tf);
    if (!side) continue;
    const trade = simulateTrade(x, i, side, tf, def.id === 's10' ? 'gap' : 'normal', opts);
    if (!trade) continue;
    const useGate = !(opts && opts.costGate === false);
    if (useGate && trade.costR > MAX_COST_R) continue;
    if (range && range.to && barDay(x.rows[trade.exitIdx]) > range.to) continue;
    trades.push({ ...trade, signalIdx: i, signalAt: x.rows[i].date });
    busyUntil = trade.exitIdx;
  }
  const split = Math.floor(trades.length * 0.7);
  const train = summarizeTrades(trades.slice(0, split));
  const validation = summarizeTrades(trades.slice(split));
  return {
    id: def.id,
    name: def.name,
    all: summarizeTrades(trades),
    train,
    validation,
  };
}

function lastClosedIndex(rows) {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (rows[i].closed !== false) return i;
  }
  return rows.length - 1;
}

function trendBias(x) {
  const i = lastClosedIndex(x.rows);
  const st = x.state[i];
  if (!st) return 'neutral';
  if (st.trend === 'up') return 'bullish';
  if (st.trend === 'down') return 'bearish';
  return 'neutral';
}

function scoreEdge(bt) {
  const v = bt.validation;
  if (!v || v.trades < 6 || v.expectancyR == null) return null;
  return v.expectancyR * Math.sqrt(v.trades);
}

function recommendFor(asset, tf, x, results) {
  const closed = lastClosedIndex(x.rows);
  const active = [];
  for (const def of STRATEGIES) {
    if (def.dailyOnly && !(tf === '1d' && asset.kind === 'tradfi')) continue;
    const bt = results.find((r) => r.id === def.id);
    for (let off = 0; off <= 1; off += 1) {
      const i = closed - off;
      if (i < 60) continue;
      if (!regimeOk(x, i, def)) continue;
      const side = signalAt(x, i, def.id, asset, tf);
      if (!side) continue;
      const edge = bt ? scoreEdge(bt) : null;
      const confirmed = bt && bt.validation.trades >= 6 && bt.validation.expectancyR > 0 && (bt.validation.profitFactor == null || bt.validation.profitFactor >= 1);
      active.push({
        strategyId: def.id,
        strategy: def.name,
        side,
        barsAgo: off,
        signalAt: x.rows[i].date,
        close: x.c[i],
        atr: x.atr[i],
        confirmed: Boolean(confirmed),
        edge,
        validation: bt ? bt.validation : null,
        train: bt ? bt.train : null,
        all: bt ? bt.all : null,
      });
      break;
    }
  }
  active.sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || (b.edge || -99) - (a.edge || -99));

  const ranked = results
    .filter((bt) => bt.validation.trades >= 6 && bt.validation.expectancyR != null)
    .sort((a, b) => (scoreEdge(b) || -99) - (scoreEdge(a) || -99));
  const best = ranked[0] || null;
  const bestPositive = ranked.find((bt) => bt.validation.expectancyR > 0) || null;

  return {
    active,
    recommended: bestPositive
      ? { id: bestPositive.id, name: bestPositive.name, validation: bestPositive.validation, train: bestPositive.train, all: bestPositive.all }
      : best
        ? { id: best.id, name: best.name, validation: best.validation, train: best.train, all: best.all, note: '样本外期望未转正，仅作对照' }
        : null,
  };
}

async function mapPool(items, limit, worker) {
  const out = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const idx = next;
      next += 1;
      out[idx] = await worker(items[idx], idx);
    }
  }
  const n = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: n }, () => run()));
  return out;
}

function readLatest() {
  if (latestMem) return latestMem;
  try {
    latestMem = JSON.parse(fs.readFileSync(LATEST_PATH, 'utf8'));
    return latestMem;
  } catch (_err) {
    return null;
  }
}

function writeLatest(payload) {
  ensureDirs();
  const tmp = `${LATEST_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload));
  fs.renameSync(tmp, LATEST_PATH);
  latestMem = payload;
}

function toMarkdown(payload) {
  const lines = [];
  lines.push(`# 多周期机会扫描`);
  lines.push('');
  lines.push(`生成时点：${payload.generatedAtHkt}（香港时间）`);
  lines.push(`扫描标的：${payload.scanned}/${payload.universe}；失败 ${payload.failures.length}；有效机会 ${payload.opportunities.length}`);
  lines.push('');
  lines.push('口径：信号K线收盘确认，下一根开盘入场；止损 1.6 ATR，目标 2.8R，持有时间延长到原来的 1.8 倍；单边成本 5bp；双边成本超过止损距离 0.08R 的信号跳过；同标的同策略不重叠。训练/验证按时间 7:3。缺口策略仅用于美股等日线。结果是历史回测，不构成投资建议。');
  lines.push('');
  if (payload.health) {
    lines.push(`策略健康：${payload.health.status}。${payload.health.summary}`);
    lines.push('');
  }
  lines.push('## 当前机会');
  lines.push('');
  if (!payload.opportunities.length) {
    lines.push('本轮没有同时满足信号触发与样本外期望为正的机会。');
  } else {
    lines.push('| 标的 | 周期 | 策略 | 方向 | 信号时间 | 收盘 | 验证笔数 | 验证胜率 | 验证期望R | 共振 |');
    lines.push('|---|---|---|---|---|---|---|---|---|---|');
    for (const o of payload.opportunities.slice(0, 40)) {
      const v = o.validation || {};
      lines.push(`| ${o.symbol} | ${o.tf} | ${o.strategy} | ${o.side === 'long' ? '多' : '空'} | ${o.signalAt} | ${fmt(o.close)} | ${v.trades ?? '—'} | ${fmtPct(v.winRate)} | ${fmt(v.expectancyR)} | ${o.resonance || '—'} |`);
    }
  }
  lines.push('');
  lines.push('## 各标的策略推荐');
  lines.push('');
  lines.push('| 标的 | 类型 | 周期 | 推荐策略 | 验证笔数 | 验证期望R | 当前状态 |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const r of payload.recommendations) {
    const v = (r.recommended && r.recommended.validation) || {};
    lines.push(`| ${r.symbol} | ${r.kind === 'crypto' ? '加密' : '美股/指数等'} | ${r.tf} | ${r.recommended ? r.recommended.name : '样本不足'} | ${v.trades ?? '—'} | ${fmt(v.expectancyR)} | ${r.status} |`);
  }
  lines.push('');
  lines.push('## 数据失败');
  lines.push('');
  if (!payload.failures.length) lines.push('无。');
  else payload.failures.forEach((f) => lines.push(`- ${f.symbol} ${f.tf || ''}：${f.error}`));
  lines.push('');
  if (payload.composer) {
    lines.push('## Composer 2.5 复核');
    lines.push('');
    lines.push(`状态：${payload.composer.status || (payload.composer.available ? 'done' : 'unavailable')}`);
    if (payload.composer.reason) lines.push(payload.composer.reason);
    if (payload.composer.text) {
      lines.push('');
      lines.push(payload.composer.text);
    }
    lines.push('');
  }
  lines.push(`数据源：加密货币 Binance 现货 K 线；美股与部分指数/商品的 1h/4h 来自 Binance USD-M 公开归档（永续价格，通常滞后到上一完整日）；日线优先 Nasdaq，失败时由小时线合成；周线由日线合成。抓取完成于 ${payload.generatedAtHkt}。`);
  return lines.join('\n');
}

function fmt(n) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  const x = Number(n);
  if (Math.abs(x) >= 100) return x.toFixed(2);
  if (Math.abs(x) >= 1) return x.toFixed(3);
  return x.toFixed(4);
}

function fmtPct(n) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  return `${(Number(n) * 100).toFixed(1)}%`;
}

async function reviewWithComposer(payload) {
  if (!process.env.CURSOR_API_KEY) {
    return { available: false, status: 'skipped', reason: '未检测到 CURSOR_API_KEY，规则回测结果已保留。' };
  }
  let Agent;
  try {
    ({ Agent } = await import('@cursor/sdk'));
  } catch (err) {
    return { available: false, status: 'skipped', reason: `未能加载 @cursor/sdk：${err.message}` };
  }
  const reviewDir = path.join(DATA_DIR, 'composer-review');
  fs.mkdirSync(reviewDir, { recursive: true });
  const brief = {
    generatedAtHkt: payload.generatedAtHkt,
    opportunities: payload.opportunities.slice(0, 12).map((o) => ({
      symbol: o.symbol, tf: o.tf, strategy: o.strategy, side: o.side, signalAt: o.signalAt,
      close: o.close, resonance: o.resonance, validation: o.validation, train: o.train,
    })),
    watches: payload.watches.slice(0, 8).map((o) => ({
      symbol: o.symbol, tf: o.tf, strategy: o.strategy, side: o.side, validation: o.validation,
    })),
    note: '数字来自本轮规则回测，禁止补造行情。',
  };
  fs.writeFileSync(path.join(reviewDir, 'brief.json'), JSON.stringify(brief, null, 2));
  const prompt = [
    '只阅读当前目录的 brief.json，只输出中文复核结论，不要修改任何文件，不要运行会改动磁盘的命令。',
    '你是交易研究复核，不是下单员。禁止编造价格，禁止收益承诺，禁止给出具体下单指令。',
    '先给一两句结论，再逐条说明：回测证据是否支持继续观察、主要风险、哪些只是观察项。',
    '没有机会时直接说明本轮没有高优先级机会。',
  ].join('\n');
  try {
    const result = await Promise.race([
      Agent.prompt(prompt, {
        apiKey: process.env.CURSOR_API_KEY,
        model: { id: 'composer-2.5' },
        local: { cwd: reviewDir },
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('composer timeout')), 180000)),
    ]);
    return {
      available: true,
      status: result.status || 'finished',
      model: 'composer-2.5',
      text: typeof result.result === 'string' ? result.result : JSON.stringify(result.result || ''),
    };
  } catch (err) {
    return { available: false, status: 'error', reason: String(err.message || err) };
  }
}

async function runOpportunityScan(opts = {}) {
  if (scanState.running) return { started: false, reason: 'already-running', state: scanState };
  scanState = { running: true, startedAt: Date.now(), error: null, progress: 'start' };
  ensureDirs();
  const force = Boolean(opts.force);
  const useComposer = opts.composer !== false;
  const assets = loadUniverse();
  const failures = [];
  const recommendations = [];
  const opportunities = [];
  const watches = [];
  const contexts = new Map();

  try {
    await mapPool(assets, 3, async (asset) => {
      const tfs = timeframesFor(asset);
      const seriesByTf = {};
      for (const tf of tfs) {
        scanState.progress = `${asset.symbol} ${tf}`;
        try {
          const series = await loadSeries(asset, tf, force);
          if (!series.rows || series.rows.length < MIN_BARS) {
            failures.push({ symbol: asset.symbol, tf, error: `K线不足 ${series.rows ? series.rows.length : 0}` });
            continue;
          }
          seriesByTf[tf] = series;
        } catch (err) {
          failures.push({ symbol: asset.symbol, tf, error: String(err.message || err) });
        }
        await sleep(40);
      }
      const bias = {};
      for (const tf of tfs) {
        const series = seriesByTf[tf];
        if (!series) continue;
        const x = buildContext(series.rows);
        contexts.set(`${asset.symbol}|${tf}`, x);
        bias[tf] = trendBias(x);
        const results = [];
        for (const def of STRATEGIES) {
          if (def.dailyOnly && !(tf === '1d' && asset.kind === 'tradfi')) continue;
          results.push(backtestStrategy(x, def, asset, tf));
        }
        const rec = recommendFor(asset, tf, x, results);
        const last = series.rows[lastClosedIndex(series.rows)];
        recommendations.push({
          symbol: asset.symbol,
          name: asset.name,
          kind: asset.kind,
          tf,
          bars: series.rows.length,
          source: series.source,
          lastBar: last ? last.date : null,
          lastClose: last ? last.c : null,
          bias: bias[tf],
          recommended: rec.recommended,
          activeCount: rec.active.length,
          status: rec.active.some((a) => a.confirmed) ? '有确认机会' : rec.active.length ? '有信号待验证' : '当前无触发',
          backtests: results.map((bt) => ({
            id: bt.id,
            name: bt.name,
            trades: bt.all.trades,
            winRate: bt.all.winRate,
            expectancyR: bt.all.expectancyR,
            profitFactor: bt.all.profitFactor,
            maxDrawdownR: bt.all.maxDrawdownR,
            trainExpectancyR: bt.train.expectancyR,
            validationTrades: bt.validation.trades,
            validationWinRate: bt.validation.winRate,
            validationExpectancyR: bt.validation.expectancyR,
          })),
        });
        for (const a of rec.active) {
          const higher = asset.kind === 'crypto'
            ? (tf === '15m' ? ['1h', '4h'] : tf === '1h' ? ['4h', '1d'] : tf === '4h' ? ['1d'] : [])
            : (tf === '1h' ? ['4h', '1d'] : tf === '4h' ? ['1d', '1w'] : tf === '1d' ? ['1w'] : []);
          const agree = higher.filter((h) => {
            const b = bias[h];
            if (!b || b === 'neutral') return false;
            return a.side === 'long' ? b === 'bullish' : b === 'bearish';
          });
          const row = {
            symbol: asset.symbol,
            name: asset.name,
            kind: asset.kind,
            tf,
            ...a,
            resonance: higher.length ? `${agree.length}/${higher.length}` : '—',
            agreeTfs: agree,
            source: series.source,
          };
          if (a.confirmed) opportunities.push(row);
          else watches.push(row);
        }
      }
    });

    opportunities.sort((a, b) => (b.edge || -99) - (a.edge || -99) || String(a.symbol).localeCompare(b.symbol));
    watches.sort((a, b) => (b.validation && b.validation.trades || 0) - (a.validation && a.validation.trades || 0));

    const payload = {
      available: true,
      generatedAt: new Date().toISOString(),
      generatedAtHkt: hkNow(),
      universe: assets.length,
      scanned: assets.length - new Set(failures.filter((f) => !f.tf).map((f) => f.symbol)).size,
      rules: {
        entry: '信号收盘确认，下一根开盘入场',
        stop: '1.6 ATR',
        target: '2.8R',
        hold: '持有根数延长到原来的 1.8 倍',
        costGate: '双边成本超过止损距离 0.08R 的信号不参与',
        costPerSide: COST_PER_SIDE,
        split: '时间 7:3 训练/验证',
        cryptoTimeframes: CRYPTO_TF,
        tradfiTimeframes: TRADFI_TF,
      },
      opportunities,
      watches: watches.slice(0, 80),
      recommendations,
      failures,
      composer: null,
      disclaimer: '历史回测与规则扫描仅供研究，不构成投资建议，也不会下单。',
    };
    payload.scanned = new Set(recommendations.map((r) => r.symbol)).size;

    if (useComposer) {
      scanState.progress = 'composer-2.5';
      payload.composer = await reviewWithComposer(payload);
    } else {
      payload.composer = { available: false, status: 'skipped', reason: '本轮未请求 Composer 复核' };
    }

    const { summarizeHealth, writeHealth, checkTradeIntegrity } = require('./strategy-backtest');
    const health = summarizeHealth(recommendations, payload.generatedAtHkt);
    const integrity = checkTradeIntegrity();
    if (integrity.length) {
      health.status = '异常';
      health.summary = `回测完整性检查未通过：${integrity.join('；')}`;
      health.integrity = integrity;
    }
    payload.health = writeHealth(health);
    payload.schedule = { intervalMs: Number(process.env.OPPORTUNITY_SCAN_MS) || 60 * 60 * 1000, label: '每小时更新并筛选机会' };

    writeLatest(payload);
    fs.writeFileSync(path.join(OUT_DIR, 'latest.md'), toMarkdown(payload));
    fs.writeFileSync(path.join(OUT_DIR, `scan-${payload.generatedAt.replace(/[:.]/g, '-')}.json`), JSON.stringify({
      generatedAt: payload.generatedAt,
      opportunities: payload.opportunities.length,
      watches: payload.watches.length,
      failures: payload.failures.length,
    }));
    scanState = { running: false, startedAt: scanState.startedAt, error: null, progress: 'done', finishedAt: Date.now() };
    return payload;
  } catch (err) {
    scanState = { running: false, startedAt: scanState.startedAt, error: String(err.message || err), progress: 'error' };
    throw err;
  }
}

function getScanState() {
  return { ...scanState, latestAt: latestMem ? latestMem.generatedAt : (readLatest() && readLatest().generatedAt) || null };
}

function startOpportunityScheduler() {
  if (String(process.env.OPPORTUNITY_SCAN || '1') === '0') return;
  const interval = Number(process.env.OPPORTUNITY_SCAN_MS) || 60 * 60 * 1000;
  const kick = () => {
    if (scanState.running) return;
    const latest = readLatest();
    const age = latest && latest.generatedAt ? Date.now() - Date.parse(latest.generatedAt) : Infinity;
    if (age < interval * 0.8) return;
    runOpportunityScan({ composer: true }).catch((err) => {
      console.warn('[opportunity-scan]', err.message);
    });
  };
  setTimeout(kick, 8000);
  setInterval(kick, Math.min(interval, 5 * 60 * 1000));
  console.log(`[opportunity-scan] scheduler on, interval=${interval}ms`);
}

module.exports = {
  runOpportunityScan,
  loadSeries,
  loadUniverse,
  readLatest,
  getScanState,
  startOpportunityScheduler,
  buildContext,
  signalAt,
  backtestStrategy,
  simulateTrade,
  regimeOk,
  timeframesFor,
  STRATEGIES,
  CRYPTO_TF,
  TRADFI_TF,
  BASELINE_EXIT,
  summarizeTrades,
  toMarkdown,
  LATEST_PATH,
  OUT_DIR,
};
