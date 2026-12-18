'use strict';

/*
 * 只比较两档（即时判定、方向只看 OI）：
 * 0 延迟：异动当根收盘判定，下一根 5m 开盘入场 = bars[i+1].open
 * 延迟 5 分钟：从该入场时刻再晚 5 分钟 = bars[i+2].open
 *
 * 不用 1m：5 分钟延迟正好落在再下一根 5m 开盘。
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
const HOLD = 48;
const MIN_RISK = 0.2;
const MAX_RISK = 3.0;

const CACHE = process.env.BT_CACHE
  ? path.resolve(process.env.BT_CACHE)
  : path.join(__dirname, '..', '..', 'backtest-cache');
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

function sideOf(tag, quad) {
  if (tag === 'quadrant_oi_direction') {
    if (quad === 'oi_up_price_up' || quad === 'oi_up_price_down') return 'long';
    if (quad === 'oi_down_price_up' || quad === 'oi_down_price_down') return 'short';
    return null;
  }
  if (tag === 'cont_same_quadrant') {
    if (quad === 'oi_up_price_up') return 'long';
    if (quad === 'oi_down_price_down') return 'short';
    return null;
  }
  if (tag === 'fade_opposed_quadrant') {
    if (quad === 'oi_up_price_down') return 'long';
    if (quad === 'oi_down_price_up') return 'short';
    return null;
  }
  return null;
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
      symbol, ts: t, i, oiSide: delta > 0 ? 'up' : 'down', oiPct: pct,
      quadrant: quad, tier, sector: sectorOf(symbol),
      atr: atrFromBars(bars.slice(Math.max(0, i - 14), i + 1), 14),
    });
  }
  return out;
}

function simulate({ bars, entryIdx, side, atr, cost }) {
  if (entryIdx >= bars.length) return { error: 'no_entry' };
  const entry = bars[entryIdx].open;
  const risk = STOP_ATR * atr;
  if (!(entry > 0) || !(risk > 0)) return { error: 'bad' };
  const riskPct = (risk / entry) * 100;
  if (!(riskPct >= MIN_RISK && riskPct <= MAX_RISK)) return { error: 'risk_filter' };
  const stop = side === 'long' ? entry - risk : entry + risk;
  const target = side === 'long' ? entry + RR * risk : entry - RR * risk;
  const lastIdx = Math.min(bars.length - 1, entryIdx + HOLD - 1);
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
    barsHeld: exitIdx - entryIdx + 1, netR, outcome,
    pnlU: netR * (riskPct / 100) * 20,
  };
}

function runSelector(events, loads, { entryOffsetBars, selector, cost }) {
  // entryOffsetBars: 1 => i+1 (0 delay), 2 => i+2 (+5m)
  const bySym = new Map();
  for (const ev of events) {
    if (!bySym.has(ev.symbol)) bySym.set(ev.symbol, []);
    bySym.get(ev.symbol).push(ev);
  }
  const trades = [];
  let signals = 0; let overlap = 0; let invalid = 0;
  for (const [symbol, list] of bySym) {
    const load = loads.get(symbol);
    if (!load) continue;
    let busy = -1;
    for (const ev of [...list].sort((a, b) => a.ts - b.ts)) {
      const side = sideOf(selector, ev.quadrant);
      if (!side) continue;
      signals += 1;
      const entryIdx = ev.i + entryOffsetBars;
      if (entryIdx <= busy) { overlap += 1; continue; }
      const atr = ev.atr || atrFromBars(load.bars.slice(Math.max(0, ev.i - 14), ev.i + 1), 14);
      const t = simulate({ bars: load.bars, entryIdx, side, atr, cost });
      if (!t || t.error) { invalid += 1; continue; }
      t.ts = ev.ts;
      t.symbol = symbol;
      t.quadrant = ev.quadrant;
      t.sector = ev.sector;
      t.tier = ev.tier;
      trades.push(t);
      busy = t.exitIdx;
    }
  }
  return { trades, signals, overlap, invalid };
}

function sliceStats(trades, start, end, label) {
  return summarize(trades.filter((t) => t.ts >= start && t.ts < end), label);
}

function main() {
  const evalStart = parseDateEnv('BT_START', Date.UTC(2025, 5, 1));
  const evalEnd = parseDateEnv('BT_END', Date.UTC(2026, 11, 8));
  const cost = Number(process.env.BT_COST || COST);
  const manifestPath = path.join(CACHE, 'manifest.json');
  let symbols = [];
  if (fs.existsSync(manifestPath)) {
    symbols = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).symbols || [];
  } else {
    symbols = fs.readdirSync(CACHE).filter((n) => fs.existsSync(path.join(CACHE, n, 'klines.csv')) && n !== 'BTCUSDT');
  }
  symbols = symbols.filter((s) => s !== 'BTCUSDT');

  const loads = new Map();
  for (const symbol of symbols) {
    try {
      const data = loadSymbol(symbol);
      // monkeypatch CACHE path used inside loadSymbol — replay uses fixed CACHE
      if (!data.bars.length) continue;
      loads.set(symbol, data);
    } catch (e) {
      console.warn('skip', symbol, e.message);
    }
  }

  console.log(`CACHE=${CACHE} symbols_requested=${symbols.length} loaded=${loads.size}`);
  if (!loads.size) {
    console.error('no symbols loaded');
    process.exit(1);
  }

  const events = [];
  for (const [symbol, load] of loads) {
    events.push(...detectEvents(symbol, load, evalStart, evalEnd));
  }
  console.log(`events=${events.length} eval=${new Date(evalStart).toISOString()}..${new Date(evalEnd).toISOString()}`);

  const selectors = ['quadrant_oi_direction', 'cont_same_quadrant', 'fade_opposed_quadrant'];
  const modes = [
    { key: 'delay0', entryOffsetBars: 1, label: '0延迟：下一根5m开盘 bars[i+1].open' },
    { key: 'delay5m', entryOffsetBars: 2, label: '延迟5分钟：再下一根5m开盘 bars[i+2].open' },
  ];

  const half = evalStart + Math.floor((evalEnd - evalStart) / 2);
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
      origWindow: { start: new Date(ORIG_START).toISOString(), end: new Date(ORIG_END).toISOString() },
      symbols: [...loads.keys()].sort(),
      symbolCount: loads.size,
      eventCount: events.length,
      eventSource: 'raw-anomaly (same qualifiesOiAnomaly as replay; no watchlist register filter)',
      noteReproduce: '页面 4750/74.2% 来自 watchlist 过滤后的 events.json；本脚本用原始 OI 异动，原91天行用于对照量级与符号，精确笔数可能不同。若存在 events.json 可设 BT_EVENTS=1 走官方事件。',
      dataSource: 'Binance Vision futures um daily 5m klines + metrics OI',
      cost,
      judgment: '即时：异动当根收盘，方向只看 OI，价格仅分象限',
      delays: {
        delay0: 'entry = open of bar after signal bar (i+1)',
        delay5m: 'entry = open 5 minutes after delay0 entry (i+2); same as next 5m open after 0-delay entry',
      },
      stop: '1 ATR (14-bar mean TR ending decision/signal bar), 2.5R target, same-bar stop-first, timeout at bar 48 close',
    },
    results: {},
  };

  for (const selector of selectors) {
    report.results[selector] = {};
    for (const mode of modes) {
      const run = runSelector(events, loads, { entryOffsetBars: mode.entryOffsetBars, selector, cost });
      const full = summarize(run.trades, mode.key);
      const orig = sliceStats(run.trades, ORIG_START, ORIG_END, 'orig-91d');
      const p1 = sliceStats(run.trades, evalStart, half, 'first-half');
      const p2 = sliceStats(run.trades, half, evalEnd, 'second-half');
      report.results[selector][mode.key] = {
        label: mode.label,
        entryOffsetBars: mode.entryOffsetBars,
        funnel: { signals: run.signals, trades: run.trades.length, overlap: run.overlap, invalid: run.invalid },
        full,
        orig91d: orig,
        firstHalf: p1,
        secondHalf: p2,
        halvesSameSign: p1.trades > 0 && p2.trades > 0 && Math.sign(p1.avgR) === Math.sign(p2.avgR),
        segments: SEGMENTS.map((s) => sliceStats(run.trades, s.start, s.end, s.label)),
      };
      console.log(`[${selector} ${mode.key}] n=${full.trades} win=${full.winRate} avgR=${full.avgR} tot=${full.totalR} dd=${full.maxDdR} | orig n=${orig.trades} win=${orig.winRate} avgR=${orig.avgR}`);
    }
  }

  // optional stricter cost on main rule
  report.costSensitivity = {};
  for (const c of [0.0012, 0.0024]) {
    report.costSensitivity[c] = {};
    for (const mode of modes) {
      const run = runSelector(events, loads, {
        entryOffsetBars: mode.entryOffsetBars, selector: 'quadrant_oi_direction', cost: c,
      });
      report.costSensitivity[c][mode.key] = summarize(run.trades, `${mode.key}@${c}`);
    }
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const outFile = path.join(OUT_DIR, 'delay0-vs-5m.json');
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
  console.log('wrote', outFile);
}

module.exports = { detectEvents, runSelector };
