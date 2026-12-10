'use strict';

const fs = require('fs');
const path = require('path');
const {
  loadUniverse,
  buildContext,
  signalAt,
  regimeOk,
  STRATEGIES,
  timeframesFor,
} = require('../api/src/opportunity-scan');

const CACHE_DIR = path.join(__dirname, '..', 'api', 'data', 'opportunity-cache');
const OUT = path.join(__dirname, '..', 'backtest-results', 'opportunities', 'optimize-diagnosis.json');

const SYMBOLS = ['BTC', 'ETH', 'SOL', 'QQQ', 'SPY', 'NVDA', 'AMD', 'AAPL', 'MSFT'];

function day(row) {
  return String(row.date || '').slice(0, 10);
}

function load(symbol, tf) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, `${symbol}_${tf}.json`), 'utf8'));
    if (raw && Array.isArray(raw.rows) && raw.rows.length >= 120) return raw;
  } catch (_err) { /* miss */ }
  return null;
}

function simulate(x, i, side, tf, kind, p) {
  const entryIdx = kind === 'gap' ? i : i + 1;
  if (entryIdx >= x.n) return null;
  const entry = kind === 'gap' ? x.o[i] : x.o[entryIdx];
  const atr = kind === 'gap' ? x.atr[i - 1] : x.atr[i];
  if (!(entry > 0) || !(atr > 0)) return null;
  const stopDist = (kind === 'gap' ? 1 : p.stopAtr) * atr;
  const stop = side === 'long' ? entry - stopDist : entry + stopDist;
  const target = kind === 'gap'
    ? x.c[i - 1]
    : (side === 'long' ? entry + p.targetR * stopDist : entry - p.targetR * stopDist);
  const baseBars = { '15m': 16, '1h': 12, '4h': 10, '1d': 10, '1w': 8 };
  const maxBars = kind === 'gap' ? 2 : Math.max(2, Math.round((baseBars[tf] || 10) * p.holdMult));
  const last = Math.min(x.n - 1, entryIdx + maxBars - 1);
  let exit = x.c[last];
  let exitIdx = last;
  let reason = 'time';
  for (let j = entryIdx; j <= last; j += 1) {
    if (side === 'long') {
      if (x.l[j] <= stop) { exit = stop; exitIdx = j; reason = 'stop'; break; }
      if (x.h[j] >= target) { exit = target; exitIdx = j; reason = 'target'; break; }
    } else {
      if (x.h[j] >= stop) { exit = stop; exitIdx = j; reason = 'stop'; break; }
      if (x.l[j] <= target) { exit = target; exitIdx = j; reason = 'target'; break; }
    }
  }
  const raw = side === 'long' ? exit - entry : entry - exit;
  const cost = 2 * p.cost * entry;
  return {
    entryIdx,
    exitIdx,
    r: (raw - cost) / stopDist,
    rawR: raw / stopDist,
    costR: cost / stopDist,
    reason,
    side,
    day: day(x.rows[i]),
  };
}

function summarize(trades) {
  if (!trades.length) return { trades: 0, winRate: null, expectancyR: null, profitFactor: null, totalR: 0, avgCostR: null };
  let wins = 0;
  let gw = 0;
  let gl = 0;
  let total = 0;
  let cost = 0;
  for (const t of trades) {
    total += t.r;
    cost += t.costR || 0;
    if (t.r > 0) { wins += 1; gw += t.r; } else gl += Math.abs(t.r);
  }
  return {
    trades: trades.length,
    winRate: Number((wins / trades.length).toFixed(4)),
    expectancyR: Number((total / trades.length).toFixed(4)),
    profitFactor: gl > 0 ? Number((gw / gl).toFixed(3)) : (gw > 0 ? 99 : 0),
    totalR: Number(total.toFixed(3)),
    avgCostR: Number((cost / trades.length).toFixed(4)),
  };
}

function inWindow(t, from, to) {
  return t.day >= from && t.day <= to;
}

function collect(p, filter) {
  const universe = loadUniverse().filter((a) => SYMBOLS.includes(a.symbol));
  const trades = [];
  for (const asset of universe) {
    for (const tf of timeframesFor(asset)) {
      const series = load(asset.symbol, tf);
      if (!series) continue;
      const x = buildContext(series.rows);
      for (const def of STRATEGIES) {
        if (def.dailyOnly && !(tf === '1d' && asset.kind === 'tradfi')) continue;
        let busyUntil = -1;
        for (let i = 60; i < x.n - 2; i += 1) {
          if (i <= busyUntil) continue;
          if (x.rows[i].closed === false) continue;
          if (!regimeOk(x, i, def)) continue;
          const side = signalAt(x, i, def.id, asset, tf);
          if (!side) continue;
          const trade = simulate(x, i, side, tf, def.id === 's10' ? 'gap' : 'normal', p);
          if (!trade) continue;
          const feat = {
            ...trade,
            symbol: asset.symbol,
            kind: asset.kind,
            tf,
            id: def.id,
            volRatio: x.volRatio[i],
            atrPctile: x.atrPctile[i],
            distAtr: x.atr[i] ? Math.abs(x.c[i] - x.ema20[i]) / x.atr[i] : null,
            body: (x.h[i] - x.l[i]) > 0 ? Math.abs(x.c[i] - x.o[i]) / (x.h[i] - x.l[i]) : 0,
            ret1: x.ret1[i],
          };
          if (filter && !filter(feat)) continue;
          trades.push(feat);
          busyUntil = trade.exitIdx;
        }
      }
    }
  }
  return trades;
}

const base = { stopAtr: 1.5, targetR: 2, holdMult: 1, cost: 0.0005 };
const baseline = collect(base);

function bucket(trades, key) {
  const map = new Map();
  for (const t of trades) {
    const k = key(t);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(t);
  }
  return [...map.entries()].map(([k, rows]) => ({ key: k, ...summarize(rows) })).sort((a, b) => a.key.localeCompare(b.key));
}

const trainFrom = '2026-08-20';
const trainTo = '2026-10-15';
const valFrom = '2026-10-16';
const valTo = '2026-11-15';
const testFrom = '2026-11-16';
const testTo = '2026-12-09';

const diagnosis = {
  baselineAll: summarize(baseline),
  byTf: bucket(baseline, (t) => t.tf),
  byStrategy: bucket(baseline, (t) => t.id),
  byReason: bucket(baseline, (t) => t.reason),
  bySide: bucket(baseline, (t) => t.side),
  train: summarize(baseline.filter((t) => inWindow(t, trainFrom, trainTo))),
  validation: summarize(baseline.filter((t) => inWindow(t, valFrom, valTo))),
  test: summarize(baseline.filter((t) => inWindow(t, testFrom, testTo))),
};

const filters = {
  none: () => true,
  cost12: (t) => t.costR <= 0.12,
  cost08: (t) => t.costR <= 0.08,
  no15m: (t) => t.tf !== '15m',
  strongVol: (t) => t.volRatio == null || t.volRatio >= 1.2,
  notExtended: (t) => t.distAtr == null || t.distAtr <= 1.6,
  body: (t) => t.body >= 0.45,
  combo: (t) => t.tf !== '15m' && t.costR <= 0.12 && (t.distAtr == null || t.distAtr <= 1.8) && t.body >= 0.35,
  trendOnly: (t) => t.id === 's01' || t.id === 's04' || t.id === 's03',
};

const exits = [
  { name: 'base', stopAtr: 1.5, targetR: 2, holdMult: 1 },
  { name: 'tight', stopAtr: 1.2, targetR: 1.6, holdMult: 1 },
  { name: 'wide', stopAtr: 1.8, targetR: 2.4, holdMult: 1.4 },
  { name: 'runner', stopAtr: 1.6, targetR: 2.8, holdMult: 1.8 },
];

const grid = [];
for (const exit of exits) {
  const p = { ...base, ...exit };
  for (const [fname, filter] of Object.entries(filters)) {
    const trades = collect(p, filter);
    const train = summarize(trades.filter((t) => inWindow(t, trainFrom, trainTo)));
    const validation = summarize(trades.filter((t) => inWindow(t, valFrom, valTo)));
    grid.push({ exit: exit.name, filter: fname, train, validation });
  }
}

grid.sort((a, b) => (b.train.expectancyR ?? -99) - (a.train.expectancyR ?? -99));
const eligible = grid.filter((g) => g.train.trades >= 40);
const chosen = eligible[0] || grid[0];

const report = {
  windows: { trainFrom, trainTo, valFrom, valTo, testFrom, testTo },
  diagnosis,
  topTrain: eligible.slice(0, 8),
  chosen,
  baselineWindows: {
    train: diagnosis.train,
    validation: diagnosis.validation,
    test: diagnosis.test,
  },
};

fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
console.log(JSON.stringify({
  baselineAll: diagnosis.baselineAll,
  byTf: diagnosis.byTf,
  byStrategy: diagnosis.byStrategy,
  byReason: diagnosis.byReason,
  windows: report.baselineWindows,
  chosen,
  top: eligible.slice(0, 6).map((g) => ({
    exit: g.exit,
    filter: g.filter,
    trainN: g.train.trades,
    trainExp: g.train.expectancyR,
    valN: g.validation.trades,
    valExp: g.validation.expectancyR,
    valPf: g.validation.profitFactor,
  })),
}, null, 2));
