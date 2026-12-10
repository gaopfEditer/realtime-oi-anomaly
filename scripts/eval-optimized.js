'use strict';

const fs = require('fs');
const path = require('path');
const { loadUniverse, buildContext, signalAt, regimeOk, STRATEGIES, timeframesFor } = require('../api/src/opportunity-scan');

const CACHE_DIR = path.join(__dirname, '..', 'api', 'data', 'opportunity-cache');
const SYMBOLS = ['BTC', 'ETH', 'SOL', 'QQQ', 'SPY', 'NVDA', 'AMD', 'AAPL', 'MSFT'];

function day(row) { return String(row.date || '').slice(0, 10); }
function load(symbol, tf) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, `${symbol}_${tf}.json`), 'utf8'));
    if (raw && raw.rows && raw.rows.length >= 120) return raw;
  } catch (_e) { /* miss */ }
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
  const target = kind === 'gap' ? x.c[i - 1] : (side === 'long' ? entry + p.targetR * stopDist : entry - p.targetR * stopDist);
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
  return { entryIdx, exitIdx, r: (raw - cost) / stopDist, costR: cost / stopDist, reason, day: day(x.rows[i]) };
}

function summarize(trades) {
  if (!trades.length) return { trades: 0 };
  let wins = 0;
  let gw = 0;
  let gl = 0;
  let total = 0;
  for (const t of trades) {
    total += t.r;
    if (t.r > 0) { wins += 1; gw += t.r; } else gl += Math.abs(t.r);
  }
  return {
    trades: trades.length,
    winRate: Number((wins / trades.length).toFixed(4)),
    expectancyR: Number((total / trades.length).toFixed(4)),
    profitFactor: gl > 0 ? Number((gw / gl).toFixed(3)) : (gw > 0 ? 99 : 0),
    totalR: Number(total.toFixed(3)),
  };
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
          const feat = { ...trade, symbol: asset.symbol, tf, id: def.id };
          if (filter && !filter(feat)) continue;
          trades.push(feat);
          busyUntil = trade.exitIdx;
        }
      }
    }
  }
  return trades;
}

const p = { stopAtr: 1.6, targetR: 2.8, holdMult: 1.8, cost: 0.0005 };
const trades = collect(p, (t) => t.costR <= 0.08);
const windows = [
  ['train', '2026-08-20', '2026-10-15'],
  ['validation', '2026-10-16', '2026-11-15'],
  ['test', '2026-11-16', '2026-12-09'],
  ['nov', '2026-11-01', '2026-11-30'],
  ['oct', '2026-10-01', '2026-10-31'],
];
for (const [name, a, b] of windows) {
  const rows = trades.filter((t) => t.day >= a && t.day <= b);
  console.log(name, JSON.stringify(summarize(rows)));
  const byTf = {};
  const byId = {};
  for (const t of rows) {
    (byTf[t.tf] || (byTf[t.tf] = [])).push(t);
    (byId[t.id] || (byId[t.id] = [])).push(t);
  }
  console.log(' tf', Object.entries(byTf).map(([k, v]) => `${k}:${JSON.stringify(summarize(v))}`).join(' | '));
  console.log(' id', Object.entries(byId).map(([k, v]) => `${k}:${JSON.stringify(summarize(v))}`).join(' | '));
}
