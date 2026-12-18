'use strict';

const path = require('path');
const {
  liquidityTier,
  buildStrategyRoutes,
  buildComposite,
} = require(path.join(__dirname, '..', 'api', 'src', 'decision-scoring'));

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

assert(liquidityTier(2e8, 4e7) === 'T2', 'T2 tier');
assert(liquidityTier(1e7, 1e6) === 'T4', 'T4 tier');

const ctx = {
  tier: 'T2',
  anomaly: { oiPct: 2.1, side: 'up', quadrantLabel: '增仓跌价' },
  watchlist: { stage: 'setup', score: 68, grade: 'B', bias: 'long' },
  judgment: { type: 'continuation', direction: 'down' },
  alignedWithWatchlist: false,
};
const routes = buildStrategyRoutes(ctx);
assert(routes.some((r) => r.id === 'watchlist_volume'), 'watch route');
assert(routes.some((r) => r.id === 'event_S1'), 's1 route');
const comp = buildComposite(ctx, routes);
assert(comp.verdict === 'observe', 'observe verdict');
assert(comp.risks.length >= 1, 'risks');

console.log('test-decision-hub: OK', routes.length, 'routes');
