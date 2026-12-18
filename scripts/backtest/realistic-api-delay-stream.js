'use strict';

/*
 * realistic-api-delay.js 的省内存版本：逐币加载 5m + 1m，算完即释放。
 * 1m 存成 Float64Array（ts/open/high/low/close），不再建对象数组和 Map。
 *
 * 口径与 realistic-api-delay.js 完全一致（原 91 天用于校验）：
 * - 事件：原始 OI 异动（同 qualifiesOiAnomaly），异动当根收盘 t = bars[i].ts+5m 判定，方向只看 OI。
 * - 0 延迟基准入场时刻 T = t（下一根 5m 开盘）。
 * - 延迟 delaySec：fillTs = T + delaySec 秒，入场价 = fillTs 所在 1 分钟 K 线的 open。
 * - 出场：1m 逐根检查，同分钟先止损；1 ATR 止损、2.5R 止盈；最多 240 根 1m（约 4h）；ATR 用信号 5m 的 14 根 ATR。
 * - 同币重叠：fillTs <= 上一笔 exitTs 则跳过。
 * - 对照：0s / 300s 另跑 5m 入场 5m 出场（i+1 / i+2 开盘）。
 */

const fs = require('fs');
const path = require('path');
const { loadSymbol } = require('./replay');
const { atrFromBars } = require('../../api/src/watchlist');
const { summarize } = require('./strategy-sim');
const { EVAL_START: ORIG_START, EVAL_END: ORIG_END } = require('./config');
const { sectorOf } = require('./context');

const MIN = 60 * 1000;
const COST = 0.0012;
const STOP_ATR = 1.0;
const RR = 2.5;
const HOLD_5M_BARS = 48;
const HOLD_1M_BARS = HOLD_5M_BARS * 5;
const MIN_RISK = 0.2;
const MAX_RISK = 3.0;

const CACHE_5M = process.env.BT_CACHE ? path.resolve(process.env.BT_CACHE) : path.join(__dirname, '..', '..', 'backtest-cache');
const CACHE_1M = process.env.BT_CACHE_1M ? path.resolve(process.env.BT_CACHE_1M) : path.join(__dirname, '..', '..', 'backtest-cache-1m');
const OUT_DIR = process.env.BT_OUT ? path.resolve(process.env.BT_OUT) : path.join(__dirname, '..', '..', '..', 'reports');

function parseDateEnv(name, fallback) {
  const v = process.env[name];
  if (!v) return fallback;
  const ms = Date.parse(v.includes('T') ? v : `${v}T00:00:00Z`);
  if (!Number.isFinite(ms)) throw new Error(`bad ${name}`);
  return ms;
}

function qualifiesOiAnomaly(absPct, absDelta) {
  if (!(absDelta > 0) || !Number.isFinite(absPct)) return false;
  if (absPct < 0.5) return false;
  if (absPct < 1.2 && absDelta < 3e6) return false;
  if (absPct >= 2.0 && absDelta >= 3e5) return true;
  if (absDelta >= 2e6 && absPct >= 0.8) return true;
  if (absPct >= 4.0 && absDelta >= 2e5) return true;
  return false;
}

function quadrantOf(oiPct, pricePct) {
  if (Math.abs(oiPct) < 0.05 || Math.abs(pricePct) < 0.02) return 'flat';
  if (oiPct > 0) return pricePct > 0 ? 'oi_up_price_up' : 'oi_up_price_down';
  return pricePct > 0 ? 'oi_down_price_up' : 'oi_down_price_down';
}

function sideOf(quad) {
  if (quad === 'oi_up_price_up' || quad === 'oi_up_price_down') return 'long';
  if (quad === 'oi_down_price_up' || quad === 'oi_down_price_down') return 'short';
  return null;
}

/* 1m typed-array loader. Same acceptance/dedupe rules as original parseKlines1m. */
function load1mTyped(file) {
  const text = fs.readFileSync(file, 'utf8');
  const n = text.length;
  const tsL = []; const oL = []; const hL = []; const loL = []; const cL = [];
  let pos = text.indexOf('\n') + 1; // skip header
  if (pos === 0) return null;
  while (pos < n) {
    let end = text.indexOf('\n', pos);
    if (end === -1) end = n;
    let lineEnd = end;
    if (lineEnd > pos && text.charCodeAt(lineEnd - 1) === 13) lineEnd -= 1;
    if (lineEnd > pos) {
      const c = text.slice(pos, lineEnd).split(',');
      if (c.length >= 5) {
        const ts = Number(c[0]);
        const open = Number(c[1]);
        const high = Number(c[2]);
        const low = Number(c[3]);
        const close = Number(c[4]);
        if (ts > 0 && open > 0 && high > 0 && low > 0 && close > 0) {
          tsL.push(ts); oL.push(open); hL.push(high); loL.push(low); cL.push(close);
        }
      }
    }
    pos = end + 1;
  }
  const idx = tsL.map((_, k) => k).sort((a, b) => tsL[a] - tsL[b]);
  const keep = [];
  for (const k of idx) {
    if (keep.length && tsL[keep[keep.length - 1]] === tsL[k]) keep[keep.length - 1] = k;
    else keep.push(k);
  }
  const m = keep.length;
  const out = {
    n: m,
    ts: new Float64Array(m), open: new Float64Array(m), high: new Float64Array(m),
    low: new Float64Array(m), close: new Float64Array(m),
  };
  for (let j = 0; j < m; j += 1) {
    const k = keep[j];
    out.ts[j] = tsL[k]; out.open[j] = oL[k]; out.high[j] = hL[k]; out.low[j] = loL[k]; out.close[j] = cL[k];
  }
  return out;
}

/** same as original find1mIdx: exact minute open, else last bar within 2 minutes before */
function find1mIdx(b1, ts) {
  const openTs = Math.floor(ts / MIN) * MIN;
  const T = b1.ts;
  let lo = 0; let hi = b1.n - 1; let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (T[mid] === openTs) return mid;
    if (T[mid] < openTs) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (ans >= 0 && openTs - T[ans] < 2 * MIN) return ans;
  return -1;
}

function detectEvents(symbol, load, startMs, endMs) {
  const { bars, oi } = load;
  const out = [];
  let oiCursor = -1;
  for (let i = 0; i < bars.length; i += 1) {
    const t = bars[i].ts + 5 * MIN;
    while (oiCursor + 1 < oi.length && oi[oiCursor + 1].ts <= t) oiCursor += 1;
    if (t < startMs) continue;
    if (t >= endMs) break;
    if (oiCursor < 1) continue;
    const oiNow = oi[oiCursor];
    const oiPrev = oi[oiCursor - 1];
    if (oiNow.ts !== t) continue;
    if (oiNow.ts - oiPrev.ts > 10 * MIN) continue;
    const delta = oiNow.oiUsdt - oiPrev.oiUsdt;
    const absDelta = Math.abs(delta);
    const pct = oiPrev.oiUsdt > 0 ? (delta / oiPrev.oiUsdt) * 100 : 0;
    const absPct = Math.abs(pct);
    if (!qualifiesOiAnomaly(absPct, absDelta)) continue;
    if (absPct > 25) continue;
    if (absPct > 18 && oiNow.oiUsdt < 5e8) continue;
    if (absDelta > oiNow.oiUsdt * 0.35 && absPct > 15) continue;
    const ref = Math.max(0, i - 3);
    const impulsePrice = bars[ref].close > 0
      ? ((bars[i].close - bars[ref].close) / bars[ref].close) * 100
      : 0;
    const quad = quadrantOf(pct, impulsePrice);
    let tier = 'T2';
    let q = 0;
    for (let k = Math.max(0, i - 287); k <= i; k += 1) q += Number(bars[k].quoteVol) || 0;
    if (q >= 5e8) tier = 'T1';
    else if (q >= 1e8) tier = 'T2';
    else if (q >= 2e7) tier = 'T3';
    else tier = 'T4';
    out.push({
      symbol, ts: t, i, oiPct: pct, oiSide: delta > 0 ? 'up' : 'down', quadrant: quad,
      atr: atrFromBars(bars.slice(Math.max(0, i - 14), i + 1), 14), tier, sector: sectorOf(symbol),
    });
  }
  return out;
}

function simulate1m(b1, entryIdx, side, atr, cost) {
  if (entryIdx < 0 || entryIdx >= b1.n) return { error: 'no_entry' };
  const entry = b1.open[entryIdx];
  const risk = STOP_ATR * atr;
  if (!(entry > 0) || !(risk > 0)) return { error: 'bad' };
  const riskPct = (risk / entry) * 100;
  if (!(riskPct >= MIN_RISK && riskPct <= MAX_RISK)) return { error: 'risk_filter' };
  const stop = side === 'long' ? entry - risk : entry + risk;
  const target = side === 'long' ? entry + RR * risk : entry - RR * risk;
  const lastIdx = Math.min(b1.n - 1, entryIdx + HOLD_1M_BARS - 1);
  let exit = 0; let exitTs = 0; let exitIdx = 0; let outcome = 'timeout';
  for (let j = entryIdx; j <= lastIdx; j += 1) {
    if (side === 'long') {
      if (b1.low[j] <= stop) { exit = stop; exitTs = b1.ts[j]; exitIdx = j; outcome = 'stop'; break; }
      if (b1.high[j] >= target) { exit = target; exitTs = b1.ts[j]; exitIdx = j; outcome = 'target'; break; }
    } else {
      if (b1.high[j] >= stop) { exit = stop; exitTs = b1.ts[j]; exitIdx = j; outcome = 'stop'; break; }
      if (b1.low[j] <= target) { exit = target; exitTs = b1.ts[j]; exitIdx = j; outcome = 'target'; break; }
    }
  }
  if (!exit) { exit = b1.close[lastIdx]; exitTs = b1.ts[lastIdx]; exitIdx = lastIdx; }
  const grossR = side === 'long' ? (exit - entry) / risk : (entry - exit) / risk;
  const netR = grossR - (entry * cost) / risk;
  return {
    entryTs: b1.ts[entryIdx], exitTs, exitIdx, side, entry, stop, target, risk, riskPct,
    barsHeld1m: exitIdx - entryIdx + 1, netR, outcome, pnlU: netR * (riskPct / 100) * 20,
  };
}

function simulate5m(bars, entryIdx, side, atr, cost) {
  if (entryIdx < 0 || entryIdx >= bars.length) return { error: 'no_entry' };
  const entry = bars[entryIdx].open;
  const risk = STOP_ATR * atr;
  if (!(entry > 0) || !(risk > 0)) return { error: 'bad' };
  const riskPct = (risk / entry) * 100;
  if (!(riskPct >= MIN_RISK && riskPct <= MAX_RISK)) return { error: 'risk_filter' };
  const stop = side === 'long' ? entry - risk : entry + risk;
  const target = side === 'long' ? entry + RR * risk : entry - RR * risk;
  const lastIdx = Math.min(bars.length - 1, entryIdx + HOLD_5M_BARS - 1);
  let exit = 0; let exitTs = 0; let exitIdx = 0; let outcome = 'timeout';
  for (let j = entryIdx; j <= lastIdx; j += 1) {
    const b = bars[j];
    if (side === 'long') {
      if (b.low <= stop) { exit = stop; exitTs = b.ts; exitIdx = j; outcome = 'stop'; break; }
      if (b.high >= target) { exit = target; exitTs = b.ts; exitIdx = j; outcome = 'target'; break; }
    } else {
      if (b.high >= stop) { exit = stop; exitTs = b.ts; exitIdx = j; outcome = 'stop'; break; }
      if (b.low <= target) { exit = target; exitTs = b.ts; exitIdx = j; outcome = 'target'; break; }
    }
  }
  if (!exit) { exit = bars[lastIdx].close; exitTs = bars[lastIdx].ts; exitIdx = lastIdx; }
  const grossR = side === 'long' ? (exit - entry) / risk : (entry - exit) / risk;
  const netR = grossR - (entry * cost) / risk;
  return {
    entryTs: bars[entryIdx].ts, exitTs, exitIdx, side, entry, stop, target, risk, riskPct,
    barsHeld: exitIdx - entryIdx + 1, netR, outcome, pnlU: netR * (riskPct / 100) * 20,
  };
}

function runSymbol(symbol, events, load5, b1, { delaySec, cost, exitMode }) {
  const trades = [];
  let signals = 0; let overlap = 0; let invalid = 0; let missing1m = 0;
  let busyUntilTs = -1;
  for (const ev of [...events].sort((a, b) => a.ts - b.ts)) {
    const side = sideOf(ev.quadrant);
    if (!side) continue;
    signals += 1;
    const idealEntryTs = ev.ts;
    const fillTs = idealEntryTs + delaySec * 1000;
    if (fillTs <= busyUntilTs) { overlap += 1; continue; }
    const atr = ev.atr || atrFromBars(load5.bars.slice(Math.max(0, ev.i - 14), ev.i + 1), 14);
    let t;
    if (exitMode === '5m') {
      if (delaySec === 0) t = simulate5m(load5.bars, ev.i + 1, side, atr, cost);
      else if (delaySec === 300) t = simulate5m(load5.bars, ev.i + 2, side, atr, cost);
      else { invalid += 1; continue; }
    } else {
      if (!b1) { missing1m += 1; invalid += 1; continue; }
      const entryIdx1 = find1mIdx(b1, fillTs);
      if (entryIdx1 < 0) { missing1m += 1; invalid += 1; continue; }
      t = simulate1m(b1, entryIdx1, side, atr, cost);
    }
    if (!t || t.error) { invalid += 1; continue; }
    t.ts = ev.ts; t.symbol = symbol; t.quadrant = ev.quadrant; t.sector = ev.sector; t.tier = ev.tier;
    t.delaySec = delaySec; t.idealEntryTs = idealEntryTs; t.fillTs = fillTs;
    trades.push(t);
    busyUntilTs = t.exitTs;
  }
  return { trades, signals, overlap, invalid, missing1m };
}

function sliceStats(trades, start, end, label) {
  return summarize(trades.filter((t) => t.ts >= start && t.ts < end), label);
}

function main() {
  const evalStart = parseDateEnv('BT_START', ORIG_START);
  const evalEnd = parseDateEnv('BT_END', ORIG_END);
  const cost = Number(process.env.BT_COST || COST);
  const delayList = (process.env.BT_DELAYS || '0,60,180,300').split(',').map((x) => Number(x.trim())).filter((x) => Number.isFinite(x) && x >= 0);

  const symbols = fs.readdirSync(CACHE_5M)
    .filter((n) => fs.existsSync(path.join(CACHE_5M, n, 'klines.csv')) && n !== 'BTCUSDT')
    .sort();

  const SEGMENTS = [
    { label: '2025-06-01~2025-08-31', start: Date.UTC(2025, 5, 1), end: Date.UTC(2025, 8, 1) },
    { label: '2025-09-01~2025-11-30', start: Date.UTC(2025, 8, 1), end: Date.UTC(2025, 11, 1) },
    { label: '2025-12-01~2026-02-28', start: Date.UTC(2025, 11, 1), end: Date.UTC(2026, 2, 1) },
    { label: '2026-03-01~2026-05-31', start: Date.UTC(2026, 2, 1), end: Date.UTC(2026, 5, 1) },
    { label: '2026-06-01~2026-08-23', start: Date.UTC(2026, 5, 1), end: ORIG_START },
    { label: 'orig-91d 2026-08-24~2026-11-22', start: ORIG_START, end: ORIG_END },
    { label: '2026-11-23~2026-12-07', start: ORIG_END, end: Date.UTC(2026, 11, 8) },
  ];

  const modes = [];
  for (const d of delayList) modes.push({ key: `delay_${d}s`, delaySec: d, exitMode: '1m' });
  for (const d of delayList) if (d === 0 || d === 300) modes.push({ key: `control5m_${d}s`, delaySec: d, exitMode: '5m' });
  const acc = {};
  for (const m of modes) acc[m.key] = { trades: [], signals: 0, overlap: 0, invalid: 0, missing1m: 0 };

  const loaded5 = []; const loaded1 = []; let eventCount = 0;
  for (const symbol of symbols) {
    let load5;
    try { load5 = loadSymbol(symbol); } catch (e) { console.warn('skip5', symbol, e.message); continue; }
    if (!load5.bars.length) continue;
    const events = detectEvents(symbol, load5, evalStart, evalEnd);
    eventCount += events.length;
    loaded5.push(symbol);
    const f1 = path.join(CACHE_1M, symbol, 'klines-1m.csv');
    let b1 = null;
    if (fs.existsSync(f1)) { b1 = load1mTyped(f1); loaded1.push(symbol); }
    for (const m of modes) {
      const r = runSymbol(symbol, events, load5, b1, { delaySec: m.delaySec, cost, exitMode: m.exitMode });
      const a = acc[m.key];
      for (const t of r.trades) a.trades.push(t);
      a.signals += r.signals; a.overlap += r.overlap; a.invalid += r.invalid; a.missing1m += r.missing1m;
    }
    const mu = process.memoryUsage();
    console.log(`${symbol} events=${events.length} 1m=${b1 ? b1.n : 0} heapMB=${Math.round(mu.heapUsed / 1e6)} rssMB=${Math.round(mu.rss / 1e6)}`);
    b1 = null; load5 = null;
  }

  const report = {
    meta: {
      generatedAt: new Date().toISOString(),
      script: 'realistic-api-delay-stream.js (per-symbol loading; same rules as realistic-api-delay.js)',
      evalStart: new Date(evalStart).toISOString(),
      evalEnd: new Date(evalEnd).toISOString(),
      symbols: loaded5.sort(),
      symbolCount: loaded5.length,
      symbolCount1m: loaded1.length,
      eventCount,
      cost,
      entryPriceDef: '1m open of the minute that contains (idealEntryTs + delaySec); idealEntryTs = signal 5m bar close = next 5m open',
      exitDef: '1m bars, same-minute stop-first, 1 ATR stop / 2.5R TP from entry, hold ~4h (240 1m bars); ATR from signal 5m bar',
      dataSource5m: 'Binance Vision UM 5m klines + metrics OI',
      dataSource1m: 'Binance Vision UM 1m klines (same exchange as prior backtests)',
      delays: delayList,
    },
    results: {},
  };

  const pack = (a, label) => ({
    funnel: { signals: a.signals, trades: a.trades.length, overlap: a.overlap, invalid: a.invalid, missing1m: a.missing1m },
    full: summarize(a.trades, label),
    orig91d: sliceStats(a.trades, ORIG_START, ORIG_END, 'orig-91d'),
    segments: SEGMENTS.map((s) => sliceStats(a.trades, s.start, s.end, s.label)),
  });

  for (const d of delayList) {
    const a = acc[`delay_${d}s`];
    const row = { delaySec: d, path: '1m_entry_1m_exit', ...pack(a, `d${d}s_1m`) };
    if (acc[`control5m_${d}s`]) {
      row.control5m = { path: d === 0 ? '5m_i+1_open' : '5m_i+2_open', ...pack(acc[`control5m_${d}s`], `d${d}s_5m`) };
    }
    report.results[`delay_${d}s`] = row;
    const f = row.full;
    console.log(`[delay ${d}s 1m] n=${f.trades} win=${f.winRate} avgR=${f.avgR} tot=${f.totalR} dd=${f.maxDdR} tp=${f.targetRate} sl=${f.stopRate} missing1m=${a.missing1m}`);
    if (row.control5m) {
      const c = row.control5m.full;
      console.log(`  control5m n=${c.trades} win=${c.winRate} avgR=${c.avgR} tot=${c.totalR} dd=${c.maxDdR}`);
    }
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const outFile = path.join(OUT_DIR, `${process.env.BT_TAG || 'realistic-delay-stream'}.json`);
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
  console.log('wrote', outFile);
}

if (require.main === module) main();
