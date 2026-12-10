'use strict';

const assert = require('assert');
const { buildContext, signalAt, simulateTrade, backtestStrategy } = require('../api/src/opportunity-scan');

function makeRows(n, drift) {
  const rows = [];
  let px = 100;
  for (let i = 0; i < n; i += 1) {
    const o = px;
    px = px * (1 + drift + Math.sin(i / 7) * 0.004);
    const c = px;
    rows.push({
      t: i * 3600000,
      date: new Date(i * 3600000).toISOString(),
      o,
      h: Math.max(o, c) * 1.004,
      l: Math.min(o, c) * 0.996,
      c,
      v: 1000 + (i % 9) * 80,
      closed: true,
    });
  }
  return rows;
}

const rows = makeRows(260, 0.0015);
const x = buildContext(rows);
assert.ok(x.ema20[100] > 0, 'ema computed');
assert.ok(x.atr[100] > 0, 'atr computed');

const trade = simulateTrade(x, 120, 'long', '1h', 'normal');
assert.ok(trade, 'trade exists');
assert.strictEqual(trade.entryIdx, 121, 'entry is next bar open');
assert.ok(trade.exitIdx >= trade.entryIdx, 'exit not before entry');

const bt = backtestStrategy(x, { id: 's01', name: '多周期趋势共振', regimes: ['trend_up', 'trend_down'] }, { kind: 'crypto', symbol: 'BTC' }, '1h');
assert.ok(bt.all.trades >= 0, 'backtest returns stats');
assert.ok(bt.train.trades + bt.validation.trades === bt.all.trades, 'split covers trades');

const ranged = backtestStrategy(x, { id: 's01', name: '多周期趋势共振', regimes: ['trend_up', 'trend_down'] }, { kind: 'crypto', symbol: 'BTC' }, '1h', { from: '2026-01-02', to: '2026-01-04' });
assert.ok(ranged.all.trades <= bt.all.trades, 'range backtest stays inside the full sample');
const { checkTradeIntegrity, summarizeHealth } = require('../api/src/strategy-backtest');
assert.deepStrictEqual(checkTradeIntegrity(), [], 'trade integrity');
const health = summarizeHealth([{ symbol: 'BTC', tf: '1h', backtests: [{ id: 's01', name: '多周期趋势共振', trades: bt.all.trades, winRate: bt.all.winRate, expectancyR: bt.all.expectancyR, profitFactor: bt.all.profitFactor, maxDrawdownR: bt.all.maxDrawdownR, trainExpectancyR: bt.train.expectancyR, validationTrades: bt.validation.trades, validationExpectancyR: bt.validation.expectancyR }] }]);
assert.ok(health.strategies.length === 1, 'health summarizes strategy');

const side = signalAt(x, 180, 's01', { kind: 'crypto' }, '1h');
assert.ok(side === null || side === 'long' || side === 'short', 'signal side valid');

console.log('opportunity scan tests passed', { trades: bt.all.trades, sample: side });
