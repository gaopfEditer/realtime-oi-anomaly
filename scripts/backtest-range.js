'use strict';

const { runRangeBacktest, RANGE_PATH } = require('../api/src/strategy-backtest');

function arg(name, fallback) {
  const idx = process.argv.indexOf(name);
  if (idx < 0 || !process.argv[idx + 1]) return fallback;
  return process.argv[idx + 1];
}

const from = arg('--from');
const to = arg('--to');
const symbols = arg('--symbols') ? arg('--symbols').split(',').map((s) => s.trim()).filter(Boolean) : undefined;
const timeframes = arg('--tf') ? arg('--tf').split(',').map((s) => s.trim()).filter(Boolean) : undefined;

runRangeBacktest({ from, to, symbols, timeframes }).then((payload) => {
  console.log(JSON.stringify({
    from: payload.from,
    to: payload.to,
    generatedAtHkt: payload.generatedAtHkt,
    symbols: payload.symbols,
    strategies: payload.strategies,
    rows: payload.rows.length,
    failures: payload.failures,
    path: RANGE_PATH,
  }, null, 2));
}).catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
