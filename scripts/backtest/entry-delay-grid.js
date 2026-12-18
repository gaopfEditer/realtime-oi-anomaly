'use strict';

/*
 * OI 方向规则：入场延迟网格 + 扩展区间。
 *
 * A) entry_delay：即时判定（delayBars=0, judgmentPrice=event），入场从「下一根开盘」再推迟 N 根。
 *    N=0 对齐页面主 KPI（异动当根收盘判定，下一根开盘）。
 * B) judgment_delay：页面「晚 N×5 分钟再判定」口径（delayBars=N, 判定后再下一根开盘）。
 *
 * 另：entry_delay=0 时附加开盘不利偏移（slip）近似「下一根开盘后一小段延迟」。
 */

const fs = require('fs');
const path = require('path');
const { loadSymbol } = require('./replay');
const { atrFromBars } = require('../../api/src/watchlist');
const { summarize } = require('./strategy-sim');
const {
  EVAL_START: ORIG_EVAL_START,
  EVAL_END: ORIG_EVAL_END,
} = require('./config');
const { liquidityTierOf, sectorOf } = require('./context');

const MIN = 60 * 1000;
const CACHE = path.join(__dirname, '..', '..', 'backtest-cache');
const OUT = path.join(__dirname, '..', '..', '..', 'reports');
const EVENTS_FILE = path.join(__dirname, '..', '..', 'backtest-results', 'event-study', 'events.json');
const SIGNALS_FILE = path.join(__dirname, '..', '..', 'backtest-results', 'signals.json');

const COST = 0.0012;
const STOP_ATR = 1.0;
const RR = 2.5;
const HOLD = 48;
const MIN_RISK = 0.2;
const MAX_RISK = 3.0;

function round(n, p = 4) {
  const m = 10 ** p;
  return Math.round((Number(n) || 0) * m) / m;
}

function parseEnvDate(name, fallbackMs) {
  const v = process.env[name];
  if (!v) return fallbackMs;
  const ms = Date.parse(v.includes('T') ? v : `${v}T00:00:00Z`);
  if (!Number.isFinite(ms)) throw new Error(`bad ${name}=${v}`);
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

function quadrantOf(impulseOiPct, pricePct) {
  if (Math.abs(impulseOiPct) < 0.05 || Math.abs(pricePct) < 0.02) return 'flat';
  if (impulseOiPct > 0) return pricePct > 0 ? 'oi_up_price_up' : 'oi_up_price_down';
  return pricePct > 0 ? 'oi_down_price_up' : 'oi_down_price_down';
}

function sideForSelector(tag, quad, oiSide) {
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

function detectRawEvents(symbol, load, startMs, endMs) {
  const { bars, oi } = load;
  const events = [];
  let oiCursor = -1;
  const quotePrefix = (() => {
    const sums = [0];
    for (let i = 0; i < bars.length; i += 1) sums.push(sums[i] + (Number(bars[i].quoteVol) || 0));
    return sums;
  })();
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i];
    const t = bar.ts + 5 * MIN;
    if (t < startMs) {
      while (oiCursor + 1 < oi.length && oi[oiCursor + 1].ts <= t) oiCursor += 1;
      continue;
    }
    if (t >= endMs) break;
    while (oiCursor + 1 < oi.length && oi[oiCursor + 1].ts <= t) oiCursor += 1;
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
      ? ((bar.close - bars[ref].close) / bars[ref].close) * 100
      : 0;
    const quad = quadrantOf(pct, impulsePrice);
    // crude tier proxy using 24h quote vol like context expects via buildRow fields — fallback T2
    let tier = 'T2';
    try {
      const from = Math.max(0, i - 287);
      let q = 0;
      for (let k = from; k <= i; k += 1) q += Number(bars[k].quoteVol) || 0;
      // liquidityTierOf needs a row; approximate
      if (q >= 5e8) tier = 'T1';
      else if (q >= 1e8) tier = 'T2';
      else if (q >= 2e7) tier = 'T3';
      else tier = 'T4';
    } catch (_) { /* ignore */ }
    events.push({
      symbol,
      ts: t,
      i,
      oiSide: delta > 0 ? 'up' : 'down',
      oiPct: pct,
      oiAbsDelta: absDelta,
      impulsePricePct: impulsePrice,
      quadrant: quad,
      atr: atrFromBars(bars.slice(Math.max(0, i - 14), i + 1), 14),
      tier,
      sector: sectorOf(symbol),
      source: 'raw-anomaly',
    });
  }
  return events;
}

function loadEventsFromFile(startMs, endMs) {
  if (!fs.existsSync(EVENTS_FILE)) return null;
  const all = JSON.parse(fs.readFileSync(EVENTS_FILE, 'utf8'));
  return all.filter((e) => e.ts >= startMs && e.ts < endMs);
}

function simulateTrade({ bars, entryIdx, side, atr, cost, slipPct = 0 }) {
  if (entryIdx >= bars.length) return { error: 'no_entry' };
  let entry = bars[entryIdx].open;
  if (!(entry > 0)) return { error: 'bad_entry' };
  // 不利偏移：多抬高买入价 / 空压低卖出价，近似开盘后延迟成交
  if (slipPct) {
    entry = side === 'long' ? entry * (1 + slipPct) : entry * (1 - slipPct);
  }
  const risk = STOP_ATR * atr;
  if (!(risk > 0)) return { error: 'no_risk' };
  const riskPct = (risk / entry) * 100;
  if (!(riskPct >= MIN_RISK && riskPct <= MAX_RISK)) return { error: 'risk_filter' };
  const stop = side === 'long' ? entry - risk : entry + risk;
  const target = side === 'long' ? entry + RR * risk : entry - RR * risk;
  const lastIdx = Math.min(bars.length - 1, entryIdx + HOLD - 1);
  let exit = 0;
  let exitTs = 0;
  let exitIdx = 0;
  let outcome = 'timeout';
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
  if (!exit) {
    exit = bars[lastIdx].close;
    exitTs = bars[lastIdx].ts;
    exitIdx = lastIdx;
  }
  const grossR = side === 'long' ? (exit - entry) / risk : (entry - exit) / risk;
  const costR = (entry * cost) / risk;
  const netR = grossR - costR;
  return {
    ts: bars[entryIdx].ts, // overwritten by caller with event ts
    entryTs: bars[entryIdx].ts,
    exitTs,
    exitIdx,
    side,
    entry,
    stop,
    target,
    risk,
    riskPct,
    barsHeld: exitIdx - entryIdx + 1,
    netR,
    outcome,
    pnlU: netR * (riskPct / 100) * 20,
  };
}

function runGrid(events, loads, { mode, delayBars, slipPct, cost, selector }) {
  const bySymbol = new Map();
  for (const ev of events) {
    if (!bySymbol.has(ev.symbol)) bySymbol.set(ev.symbol, []);
    bySymbol.get(ev.symbol).push(ev);
  }
  const trades = [];
  let signals = 0;
  let overlap = 0;
  let invalid = 0;
  for (const [symbol, list] of bySymbol) {
    const load = loads.get(symbol);
    if (!load) continue;
    const barByTs = load.barByTs;
    let busyUntil = -1;
    for (const ev of list.sort((a, b) => a.ts - b.ts)) {
      let i = ev.i;
      if (i == null) i = barByTs.get(ev.ts - 5 * MIN);
      if (i == null) { invalid += 1; continue; }

      let decisionIdx;
      let entryIdx;
      let atr;
      let quad;
      let oiSide = ev.oiSide || (ev.oiPct >= 0 ? 'up' : 'down');

      if (mode === 'entry_delay') {
        // 即时判定：异动当根
        decisionIdx = i;
        entryIdx = i + 1 + delayBars;
        const ref = Math.max(0, i - 3);
        const impulsePrice = load.bars[ref].close > 0
          ? ((load.bars[i].close - load.bars[ref].close) / load.bars[ref].close) * 100
          : 0;
        const oiPct = Number(ev.oiPct) || 0;
        quad = ev.quadrant || quadrantOf(oiPct, impulsePrice);
        atr = atrFromBars(load.bars.slice(Math.max(0, decisionIdx - 14), decisionIdx + 1), 14);
      } else {
        // judgment_delay：等 delayBars 根后再判定，再下一根开盘
        decisionIdx = i + delayBars;
        entryIdx = decisionIdx + 1;
        if (decisionIdx >= load.bars.length) { invalid += 1; continue; }
        const priceNow = load.bars[decisionIdx].close;
        const since = load.bars[i].close > 0
          ? ((priceNow - load.bars[i].close) / load.bars[i].close) * 100
          : 0;
        const oiPct = Number(ev.oiPct) || 0;
        // 页面晚做：价格用侦测后变化；但 OI 方向规则只看 OI，象限用 since
        quad = quadrantOf(oiPct, since);
        atr = atrFromBars(load.bars.slice(Math.max(0, decisionIdx - 14), decisionIdx + 1), 14);
      }

      const side = sideForSelector(selector, quad, oiSide);
      if (!side) continue;
      signals += 1;
      if (entryIdx <= busyUntil) { overlap += 1; continue; }
      if (entryIdx >= load.bars.length) { invalid += 1; continue; }

      const t = simulateTrade({
        bars: load.bars,
        entryIdx,
        side,
        atr,
        cost,
        slipPct: mode === 'entry_delay' ? slipPct : 0,
      });
      if (!t || t.error) { invalid += 1; continue; }
      t.ts = ev.ts;
      t.symbol = symbol;
      t.quadrant = quad;
      t.sector = ev.sector || sectorOf(symbol);
      t.tier = ev.tier || 'T2';
      trades.push(t);
      busyUntil = t.exitIdx;
    }
  }
  return { trades, signals, overlap, invalid };
}

function periodStats(trades, start, end, label) {
  return summarize(trades.filter((t) => t.ts >= start && t.ts < end), label);
}

function main() {
  const evalStart = parseEnvDate('BT_START', Date.UTC(2025, 5, 1)); // 2025-06-01
  const evalEnd = parseEnvDate('BT_END', Date.UTC(2026, 11, 8)); // 2026-12-08 exclusive
  const cost = Number(process.env.BT_COST || COST);
  const manifestPath = path.join(CACHE, 'manifest.json');
  const manifest = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    : { symbols: fs.readdirSync(CACHE).filter((n) => fs.existsSync(path.join(CACHE, n, 'klines.csv'))) };

  const symbols = (manifest.symbols || []).filter((s) => s !== 'BTCUSDT');
  console.log(`cache symbols=${symbols.length} eval=${new Date(evalStart).toISOString()} .. ${new Date(evalEnd).toISOString()} cost=${cost}`);

  const loads = new Map();
  for (const symbol of symbols) {
    try {
      const data = loadSymbol(symbol);
      if (!data.bars.length || !data.oi.length) continue;
      loads.set(symbol, {
        ...data,
        barByTs: new Map(data.bars.map((b, i) => [b.ts, i])),
      });
    } catch (e) {
      console.warn(`skip ${symbol}: ${e.message}`);
    }
  }
  console.log(`loaded ${loads.size} symbols`);

  // Prefer official events if present and covering window; else raw anomalies.
  let eventSource = 'raw-anomaly';
  let events = loadEventsFromFile(evalStart, evalEnd);
  if (events && events.length) {
    eventSource = 'event-study/events.json';
    // attach bar index
    for (const ev of events) {
      const load = loads.get(ev.symbol);
      if (!load) continue;
      ev.i = load.barByTs.get(ev.ts - 5 * MIN);
    }
    events = events.filter((e) => e.i != null);
  } else {
    events = [];
    for (const [symbol, load] of loads) {
      events.push(...detectRawEvents(symbol, load, evalStart, evalEnd));
    }
  }
  console.log(`events=${events.length} source=${eventSource}`);

  const selectors = ['quadrant_oi_direction', 'cont_same_quadrant', 'fade_opposed_quadrant'];
  const entryDelays = [0, 1, 2, 3];
  const judgmentDelays = [0, 1, 2, 3];
  const slips = [0, 0.0005, 0.001]; // 0 / 5bps / 10bps adverse on entry when delay=0

  const report = {
    meta: {
      generatedAt: new Date().toISOString(),
      evalStart: new Date(evalStart).toISOString(),
      evalEnd: new Date(evalEnd).toISOString(),
      origWindow: {
        start: new Date(ORIG_EVAL_START).toISOString(),
        end: new Date(ORIG_EVAL_END).toISOString(),
      },
      symbols: [...loads.keys()].sort(),
      symbolCount: loads.size,
      eventSource,
      eventCount: events.length,
      cost,
      stop: '1 ATR at decision bar (atrFromBars last ~14 completed 5m bars ending decision bar)',
      target: '2.5R where R = 1 ATR risk',
      holdBars: HOLD,
      sameBar: 'stop before target',
      gapFill: 'exit at stop/target price even if gap through',
      dataSource: 'Binance Vision futures um daily archives (5m klines + metrics OI)',
    },
    entry_delay: {},
    judgment_delay: {},
    entry_slip_at_delay0: {},
    orig_window_check: {},
  };

  for (const selector of selectors) {
    report.entry_delay[selector] = [];
    for (const delayBars of entryDelays) {
      const run = runGrid(events, loads, {
        mode: 'entry_delay', delayBars, slipPct: 0, cost, selector,
      });
      const full = summarize(run.trades, `entryDelay${delayBars}`);
      const orig = periodStats(run.trades, ORIG_EVAL_START, ORIG_EVAL_END, 'orig-91d');
      const half = evalStart + Math.floor((evalEnd - evalStart) / 2);
      const p1 = periodStats(run.trades, evalStart, half, 'first-half');
      const p2 = periodStats(run.trades, half, evalEnd, 'second-half');
      const row = {
        delayBars,
        delayMin: delayBars * 5,
        entryDef: delayBars === 0
          ? 'decision=event bar close; entry=next 5m open'
          : `decision=event bar close; entry=(event+1+${delayBars}) 5m open`,
        funnel: { signals: run.signals, trades: run.trades.length, overlap: run.overlap, invalid: run.invalid },
        full,
        orig91d: orig,
        firstHalf: p1,
        secondHalf: p2,
        sameSign: Math.sign(p1.avgR) === Math.sign(p2.avgR) && p1.trades > 0 && p2.trades > 0,
      };
      report.entry_delay[selector].push(row);
      console.log(`[entry_delay ${selector} d=${delayBars}] n=${full.trades} win=${full.winRate} avgR=${full.avgR} tot=${full.totalR} dd=${full.maxDdR} origN=${orig.trades} origWin=${orig.winRate} origAvgR=${orig.avgR}`);
    }

    report.judgment_delay[selector] = [];
    for (const delayBars of judgmentDelays) {
      const run = runGrid(events, loads, {
        mode: 'judgment_delay', delayBars, slipPct: 0, cost, selector,
      });
      const full = summarize(run.trades, `judgDelay${delayBars}`);
      const orig = periodStats(run.trades, ORIG_EVAL_START, ORIG_EVAL_END, 'orig-91d');
      const half = evalStart + Math.floor((evalEnd - evalStart) / 2);
      const p1 = periodStats(run.trades, evalStart, half, 'first-half');
      const p2 = periodStats(run.trades, half, evalEnd, 'second-half');
      report.judgment_delay[selector].push({
        delayBars,
        delayMin: delayBars * 5,
        entryDef: `wait ${delayBars} bars after event, judge at that close, entry=next open (page late-${delayBars * 5}m style)`,
        funnel: { signals: run.signals, trades: run.trades.length, overlap: run.overlap, invalid: run.invalid },
        full,
        orig91d: orig,
        firstHalf: p1,
        secondHalf: p2,
        sameSign: Math.sign(p1.avgR) === Math.sign(p2.avgR) && p1.trades > 0 && p2.trades > 0,
      });
      console.log(`[judg_delay ${selector} d=${delayBars}] n=${full.trades} win=${full.winRate} avgR=${full.avgR} origN=${orig.trades} origAvgR=${orig.avgR}`);
    }
  }

  // slip sensitivity on page-main entry (delay 0)
  report.entry_slip_at_delay0.quadrant_oi_direction = [];
  for (const slipPct of slips) {
    const run = runGrid(events, loads, {
      mode: 'entry_delay', delayBars: 0, slipPct, cost, selector: 'quadrant_oi_direction',
    });
    const full = summarize(run.trades, `slip${slipPct}`);
    const orig = periodStats(run.trades, ORIG_EVAL_START, ORIG_EVAL_END, 'orig-91d');
    report.entry_slip_at_delay0.quadrant_oi_direction.push({
      slipPct,
      slipBps: slipPct * 10000,
      entryDef: `next open * (1±${slipPct}) adverse`,
      full,
      orig91d: orig,
    });
    console.log(`[slip ${slipPct}] n=${full.trades} win=${full.winRate} avgR=${full.avgR} origAvgR=${orig.avgR}`);
  }

  // cost sensitivity main rule delay0
  report.cost_sensitivity = {};
  for (const c of [0.0012, 0.0024, 0.004]) {
    const run = runGrid(events, loads, {
      mode: 'entry_delay', delayBars: 0, slipPct: 0, cost: c, selector: 'quadrant_oi_direction',
    });
    report.cost_sensitivity[c] = {
      full: summarize(run.trades, `cost${c}`),
      orig91d: periodStats(run.trades, ORIG_EVAL_START, ORIG_EVAL_END, 'orig-91d'),
    };
  }

  fs.mkdirSync(OUT, { recursive: true });
  const outFile = path.join(OUT, 'entry-delay-grid.json');
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
  console.log(`wrote ${outFile}`);
}

if (require.main === module) main();
