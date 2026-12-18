'use strict';

/*
 * 按「判断 + Bitget API 下单」真实可达延迟重算 quadrant_oi_direction。
 *
 * 0 延迟基准：异动当根收盘判定，下一根 5m 开盘入场（时刻 T = signalBar.close = bars[i].ts+5m）。
 * 真实延迟：从 T 再往后 delaySec 秒，用当时所在 1m K 线的 open 作入场价。
 * 出场：默认在 1m 上检查止损/止盈（同分钟先止损）；ATR 仍用信号判定时 5m ATR。
 *
 * 不编造延迟：delaySec 由调用方传入；报告里写明依据。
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
const HOLD_5M_BARS = 48; // ~4h
const HOLD_1M_BARS = HOLD_5M_BARS * 5;
const MIN_RISK = 0.2;
const MAX_RISK = 3.0;

const CACHE_5M = process.env.BT_CACHE
  ? path.resolve(process.env.BT_CACHE)
  : path.join(__dirname, '..', '..', 'backtest-cache');
const CACHE_1M = process.env.BT_CACHE_1M
  ? path.resolve(process.env.BT_CACHE_1M)
  : path.join(__dirname, '..', '..', 'backtest-cache-1m');
const OUT_DIR = process.env.BT_OUT
  ? path.resolve(process.env.BT_OUT)
  : path.join(__dirname, '..', '..', '..', 'reports');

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

function readCsvLines(file) {
  return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
}

function parseKlines1m(file) {
  const lines = readCsvLines(file);
  const rows = [];
  for (let i = 1; i < lines.length; i += 1) {
    const c = lines[i].split(',');
    if (c.length < 5) continue;
    const ts = Number(c[0]);
    const open = Number(c[1]);
    const high = Number(c[2]);
    const low = Number(c[3]);
    const close = Number(c[4]);
    if (!(ts > 0) || !(open > 0) || !(high > 0) || !(low > 0) || !(close > 0)) continue;
    rows.push({ ts, open, high, low, close });
  }
  rows.sort((a, b) => a.ts - b.ts);
  const out = [];
  for (const r of rows) {
    if (out.length && out[out.length - 1].ts === r.ts) out[out.length - 1] = r;
    else out.push(r);
  }
  return out;
}

function buildTsIndex(bars) {
  const map = new Map();
  for (let i = 0; i < bars.length; i += 1) map.set(bars[i].ts, i);
  return map;
}

/** floor to 1m open containing ts */
function find1mIdx(bars1m, idx1m, ts) {
  const openTs = Math.floor(ts / MIN) * MIN;
  if (idx1m.has(openTs)) return idx1m.get(openTs);
  // fallback: binary search last bar with ts <= openTs
  let lo = 0;
  let hi = bars1m.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars1m[mid].ts <= openTs) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (ans >= 0 && openTs - bars1m[ans].ts < 2 * MIN) return ans;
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
      symbol,
      ts: t,
      i,
      oiPct: pct,
      oiSide: delta > 0 ? 'up' : 'down',
      quadrant: quad,
      atr: atrFromBars(bars.slice(Math.max(0, i - 14), i + 1), 14),
      tier,
      sector: sectorOf(symbol),
    });
  }
  return out;
}

function simulate1m({ bars1m, entryIdx, side, atr, cost }) {
  if (entryIdx < 0 || entryIdx >= bars1m.length) return { error: 'no_entry' };
  const entry = bars1m[entryIdx].open;
  const risk = STOP_ATR * atr;
  if (!(entry > 0) || !(risk > 0)) return { error: 'bad' };
  const riskPct = (risk / entry) * 100;
  if (!(riskPct >= MIN_RISK && riskPct <= MAX_RISK)) return { error: 'risk_filter' };
  const stop = side === 'long' ? entry - risk : entry + risk;
  const target = side === 'long' ? entry + RR * risk : entry - RR * risk;
  const lastIdx = Math.min(bars1m.length - 1, entryIdx + HOLD_1M_BARS - 1);
  let exit = 0;
  let exitTs = 0;
  let exitIdx = 0;
  let outcome = 'timeout';
  for (let j = entryIdx; j <= lastIdx; j += 1) {
    const b = bars1m[j];
    if (side === 'long') {
      if (b.low <= stop) { exit = stop; exitTs = b.ts; exitIdx = j; outcome = 'stop'; break; }
      if (b.high >= target) { exit = target; exitTs = b.ts; exitIdx = j; outcome = 'target'; break; }
    } else {
      if (b.high >= stop) { exit = stop; exitTs = b.ts; exitIdx = j; outcome = 'stop'; break; }
      if (b.low <= target) { exit = target; exitTs = b.ts; exitIdx = j; outcome = 'target'; break; }
    }
  }
  if (!exit) {
    exit = bars1m[lastIdx].close;
    exitTs = bars1m[lastIdx].ts;
    exitIdx = lastIdx;
  }
  const grossR = side === 'long' ? (exit - entry) / risk : (entry - exit) / risk;
  const netR = grossR - (entry * cost) / risk;
  return {
    entryTs: bars1m[entryIdx].ts,
    exitTs,
    exitIdx,
    side,
    entry,
    stop,
    target,
    risk,
    riskPct,
    barsHeld1m: exitIdx - entryIdx + 1,
    netR,
    outcome,
    pnlU: netR * (riskPct / 100) * 20,
  };
}

function simulate5m({ bars, entryIdx, side, atr, cost }) {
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

function runMode(events, loads5, loads1, { delaySec, cost, exitMode }) {
  const bySym = new Map();
  for (const ev of events) {
    if (!bySym.has(ev.symbol)) bySym.set(ev.symbol, []);
    bySym.get(ev.symbol).push(ev);
  }
  const trades = [];
  let signals = 0; let overlap = 0; let invalid = 0; let missing1m = 0;
  for (const [symbol, list] of bySym) {
    const load5 = loads5.get(symbol);
    const load1 = loads1.get(symbol);
    if (!load5) continue;
    let busyUntilTs = -1;
    for (const ev of [...list].sort((a, b) => a.ts - b.ts)) {
      const side = sideOf(ev.quadrant);
      if (!side) continue;
      signals += 1;
      const idealEntryTs = ev.ts; // next 5m open = signal close
      const fillTs = idealEntryTs + delaySec * 1000;
      if (fillTs <= busyUntilTs) { overlap += 1; continue; }

      const atr = ev.atr || atrFromBars(load5.bars.slice(Math.max(0, ev.i - 14), ev.i + 1), 14);
      let t;
      if (exitMode === '5m') {
        if (delaySec === 0) {
          t = simulate5m({ bars: load5.bars, entryIdx: ev.i + 1, side, atr, cost });
        } else if (delaySec === 300) {
          t = simulate5m({ bars: load5.bars, entryIdx: ev.i + 2, side, atr, cost });
        } else {
          invalid += 1; continue;
        }
      } else {
        if (!load1) { missing1m += 1; invalid += 1; continue; }
        const entryIdx1 = find1mIdx(load1.bars, load1.idx, fillTs);
        if (entryIdx1 < 0) { missing1m += 1; invalid += 1; continue; }
        t = simulate1m({ bars1m: load1.bars, entryIdx: entryIdx1, side, atr, cost });
      }
      if (!t || t.error) { invalid += 1; continue; }
      t.ts = ev.ts;
      t.symbol = symbol;
      t.quadrant = ev.quadrant;
      t.sector = ev.sector;
      t.tier = ev.tier;
      t.delaySec = delaySec;
      t.idealEntryTs = idealEntryTs;
      t.fillTs = fillTs;
      trades.push(t);
      busyUntilTs = t.exitTs;
    }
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
  const delayList = (process.env.BT_DELAYS || '0,60,180,300')
    .split(',')
    .map((x) => Number(x.trim()))
    .filter((x) => Number.isFinite(x) && x >= 0);

  const symbols = fs.readdirSync(CACHE_5M)
    .filter((n) => fs.existsSync(path.join(CACHE_5M, n, 'klines.csv')) && n !== 'BTCUSDT')
    .sort();

  process.env.BT_CACHE = CACHE_5M; // ensure loadSymbol reads same cache
  const loads5 = new Map();
  const loads1 = new Map();
  for (const symbol of symbols) {
    try {
      const data = loadSymbol(symbol);
      if (!data.bars.length) continue;
      loads5.set(symbol, data);
    } catch (e) {
      console.warn('skip5', symbol, e.message);
      continue;
    }
    const f1 = path.join(CACHE_1M, symbol, 'klines-1m.csv');
    if (fs.existsSync(f1)) {
      try {
        const bars = parseKlines1m(f1);
        loads1.set(symbol, { bars, idx: buildTsIndex(bars) });
      } catch (e) {
        console.warn('skip1', symbol, e.message);
      }
    }
  }

  console.log(`5m_cache=${CACHE_5M} 1m_cache=${CACHE_1M}`);
  console.log(`symbols5=${loads5.size} symbols1m=${loads1.size} delays=${delayList.join(',')} eval=${new Date(evalStart).toISOString()}..${new Date(evalEnd).toISOString()}`);

  const events = [];
  for (const [symbol, load] of loads5) {
    events.push(...detectEvents(symbol, load, evalStart, evalEnd));
  }
  console.log(`events=${events.length}`);

  const SEGMENTS = [
    { label: '2025-06-01~2025-08-31', start: Date.UTC(2025, 5, 1), end: Date.UTC(2025, 8, 1) },
    { label: '2025-09-01~2025-11-30', start: Date.UTC(2025, 8, 1), end: Date.UTC(2025, 11, 1) },
    { label: '2025-12-01~2026-02-28', start: Date.UTC(2025, 11, 1), end: Date.UTC(2026, 2, 1) },
    { label: '2026-03-01~2026-05-31', start: Date.UTC(2026, 2, 1), end: Date.UTC(2026, 5, 1) },
    { label: '2026-06-01~2026-08-23', start: Date.UTC(2026, 5, 1), end: ORIG_START },
    { label: 'orig-91d 2026-08-24~2026-11-22', start: ORIG_START, end: ORIG_END },
    { label: '2026-11-23~2026-12-07', start: ORIG_END, end: Date.UTC(2026, 11, 8) },
  ];

  const report = {
    meta: {
      generatedAt: new Date().toISOString(),
      evalStart: new Date(evalStart).toISOString(),
      evalEnd: new Date(evalEnd).toISOString(),
      symbols: [...loads5.keys()].sort(),
      symbolCount: loads5.size,
      symbolCount1m: loads1.size,
      eventCount: events.length,
      cost,
      entryPriceDef: '1m open of the minute that contains (idealEntryTs + delaySec); idealEntryTs = signal 5m bar close = next 5m open',
      exitDef: '1m bars, same-minute stop-first, 1 ATR stop / 2.5R TP from entry, hold ~4h (240 1m bars); ATR from signal 5m bar',
      dataSource5m: 'Binance Vision UM 5m klines + metrics OI',
      dataSource1m: 'Binance Vision UM 1m klines (same exchange as prior backtests)',
      delays: delayList,
    },
    results: {},
  };

  for (const delaySec of delayList) {
    const use5mControl = delaySec === 0 || delaySec === 300;
    // Always prefer 1m path when 1m available; also keep 5m control for 0/300
    const run1 = runMode(events, loads5, loads1, { delaySec, cost, exitMode: '1m' });
    const full = summarize(run1.trades, `d${delaySec}s_1m`);
    const orig = sliceStats(run1.trades, ORIG_START, ORIG_END, 'orig-91d');
    const row = {
      delaySec,
      path: '1m_entry_1m_exit',
      funnel: {
        signals: run1.signals,
        trades: run1.trades.length,
        overlap: run1.overlap,
        invalid: run1.invalid,
        missing1m: run1.missing1m,
      },
      full,
      orig91d: orig,
      segments: SEGMENTS.map((s) => sliceStats(run1.trades, s.start, s.end, s.label)),
    };
    if (use5mControl) {
      const run5 = runMode(events, loads5, loads1, {
        delaySec,
        cost,
        exitMode: '5m',
      });
      row.control5m = {
        path: delaySec === 0 ? '5m_i+1_open' : '5m_i+2_open',
        funnel: {
          signals: run5.signals,
          trades: run5.trades.length,
          overlap: run5.overlap,
          invalid: run5.invalid,
        },
        full: summarize(run5.trades, `d${delaySec}s_5m`),
        orig91d: sliceStats(run5.trades, ORIG_START, ORIG_END, 'orig-91d'),
        segments: SEGMENTS.map((s) => sliceStats(run5.trades, s.start, s.end, s.label)),
      };
    }
    report.results[`delay_${delaySec}s`] = row;
    console.log(`[delay ${delaySec}s 1m] n=${full.trades} win=${full.winRate} avgR=${full.avgR} tot=${full.totalR} dd=${full.maxDdR} missing1m=${run1.missing1m} | orig n=${orig.trades} avgR=${orig.avgR}`);
    if (row.control5m) {
      const c = row.control5m.full;
      console.log(`  control5m n=${c.trades} win=${c.winRate} avgR=${c.avgR} tot=${c.totalR}`);
    }
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const tag = process.env.BT_TAG || 'realistic-delay';
  const outFile = path.join(OUT_DIR, `${tag}.json`);
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
  console.log('wrote', outFile);
}

if (require.main === module) main();
