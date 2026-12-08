'use strict';

const assert = require('assert');
const {
  summarizeLiquidations,
  judgeOiSignal,
  quadrantOf,
} = require('../api/src/signals');

const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);
const min = 60 * 1000;

function ev(side, notional, minutesAgo, extra = {}) {
  return {
    exchange: 'binance',
    side,
    notional,
    price: 1.2345,
    ts: NOW - minutesAgo * min,
    ...extra,
  };
}

function plan(name) {
  console.log(`- ${name}`);
}

// ---- summarizeLiquidations ----
plan('窗口过滤 + 去重 + 多空净额');
{
  const events = [
    ev('long', 100000, 10),
    ev('long', 100000, 10), // 完全重复，应被去重
    ev('short', 300000, 20),
    ev('long', 50000, 90), // 超出 1h 窗口
    ev('short', 20000, 2),
  ];
  const s = summarizeLiquidations(events, { now: NOW });
  assert.strictEqual(s.available, true);
  assert.strictEqual(s.count, 3);
  assert.strictEqual(s.longUsd, 100000);
  assert.strictEqual(s.shortUsd, 320000);
  assert.strictEqual(s.totalUsd, 420000);
  assert.strictEqual(s.netUsd, 220000);
  assert.strictEqual(s.dominantSide, 'short');
  assert.strictEqual(s.recent5m.shortUsd, 20000);
  assert.strictEqual(s.recent5m.longUsd, 0);
  assert.deepStrictEqual(s.sources, ['binance']);
}

plan('骤增倍数：最近 5 分钟放量');
{
  const events = [
    ev('long', 10000, 50),
    ev('long', 10000, 40),
    ev('long', 10000, 30),
    ev('long', 120000, 1),
  ];
  const s = summarizeLiquidations(events, { now: NOW });
  assert.ok(s.burstRatio >= 3, `burstRatio=${s.burstRatio}`);
  assert.strictEqual(s.recent5m.totalUsd, 120000);
}

plan('空数据降级不编造');
{
  const s = summarizeLiquidations([], { now: NOW });
  assert.strictEqual(s.available, false);
  assert.strictEqual(s.totalUsd, 0);
  assert.strictEqual(s.dominantSide, 'none');
  assert.strictEqual(s.biggest, null);
  assert.match(s.note, /暂无/);
}

plan('四象限');
{
  assert.strictEqual(quadrantOf(1, 1), 'oi_up_price_up');
  assert.strictEqual(quadrantOf(1, -1), 'oi_up_price_down');
  assert.strictEqual(quadrantOf(-1, 1), 'oi_down_price_up');
  assert.strictEqual(quadrantOf(-1, -1), 'oi_down_price_down');
  assert.strictEqual(quadrantOf(0.01, 0.01), 'flat');
}

// ---- judgeOiSignal ----
function liq({ longUsd, shortUsd, burstRatio = 1, recent5m }) {
  const total = longUsd + shortUsd;
  return {
    available: total > 0,
    windowMin: 60,
    longUsd,
    shortUsd,
    totalUsd: total,
    netUsd: shortUsd - longUsd,
    dominantSide: total <= 0 ? 'none' : longUsd / total >= 0.6 ? 'long' : shortUsd / total >= 0.6 ? 'short' : 'balanced',
    burstRatio,
    recent5m: recent5m || { longUsd: 0, shortUsd: 0, totalUsd: 0, netUsd: 0 },
    display: { long: 'L', short: 'S', total: 'T', net: 'N' },
  };
}

plan('增仓上涨 + 空头爆仓 → 延续上涨');
{
  const j = judgeOiSignal({
    oiPct: 6,
    pricePct: 1.2,
    priceSinceDetectPct: 0.8,
    funding: 0.01,
    vwapDistancePct: 0.5,
    trend15: 'up',
    trend1h: 'up',
    liquidation: liq({ longUsd: 200000, shortUsd: 800000 }),
  });
  assert.strictEqual(j.type, 'continuation');
  assert.strictEqual(j.direction, 'up');
  assert.strictEqual(j.quadrant, 'oi_up_price_up');
  assert.ok(j.continuationScore > j.reversalScore);
  assert.ok(j.confidence >= 55);
}

plan('增仓上涨但趋势背离 + 资金费率过热 + 多爆 → 反转下跌');
{
  const j = judgeOiSignal({
    oiPct: 7,
    pricePct: 1.5,
    priceSinceDetectPct: 0.2,
    funding: 0.09,
    vwapDistancePct: 2.4,
    trend15: 'down',
    trend1h: 'down',
    liquidation: liq({ longUsd: 800000, shortUsd: 200000 }),
  });
  assert.strictEqual(j.type, 'reversal');
  assert.strictEqual(j.direction, 'down');
  assert.ok(j.risks.some((r) => r.includes('资金费率')));
}

plan('减仓下跌 + 多头踩踏骤增 → 反转上涨（多头踩踏 · 反抽）');
{
  const j = judgeOiSignal({
    oiPct: -6,
    pricePct: -2.4,
    priceSinceDetectPct: -3.6,
    funding: -0.01,
    vwapDistancePct: -2.3,
    trend15: 'down',
    trend1h: 'down',
    liquidation: liq({
      longUsd: 500000,
      shortUsd: 100000,
      burstRatio: 5,
      recent5m: { longUsd: 400000, shortUsd: 20000, totalUsd: 420000, netUsd: -380000 },
    }),
  });
  assert.strictEqual(j.quadrant, 'oi_down_price_down');
  assert.strictEqual(j.type, 'reversal');
  assert.strictEqual(j.direction, 'up');
  assert.strictEqual(j.subtype, 'long_capitulation');
  assert.strictEqual(j.label, '多头踩踏 · 反抽');
}

plan('OI 收缩而价格上涨 → 空头回补延续但弱于增仓');
{
  const j = judgeOiSignal({
    oiPct: -4,
    pricePct: 1.1,
    priceSinceDetectPct: 0.6,
    funding: -0.01,
    trend15: 'up',
    trend1h: 'up',
    liquidation: liq({ longUsd: 100000, shortUsd: 300000 }),
  });
  assert.strictEqual(j.type, 'continuation');
  assert.strictEqual(j.direction, 'up');
  assert.strictEqual(j.subtype, 'short_covering');
  assert.strictEqual(j.label, '空头回补 · 上行');
}

plan('OI/价格均无明显变化 → 中性');
{
  const j = judgeOiSignal({ oiPct: 0.02, pricePct: 0.01 });
  assert.strictEqual(j.type, 'neutral');
  assert.strictEqual(j.direction, 'none');
  assert.strictEqual(j.label, '方向待确认');
  assert.ok(j.confidence <= 56);
}

plan('无强平数据时置信度封顶 64，且明确降级');
{
  const j = judgeOiSignal({
    oiPct: 8,
    pricePct: 2,
    priceSinceDetectPct: 1,
    funding: -0.05,
    trend15: 'up',
    trend1h: 'up',
  });
  assert.strictEqual(j.type, 'continuation');
  assert.strictEqual(j.liqAvailable, false);
  assert.strictEqual(j.dataQuality, 'oi-only');
  assert.ok(j.confidence <= 64);
  assert.ok(j.risks.some((r) => r.includes('强平数据')));
}

plan('强平数据缺失但判定逻辑仍可用（回测兼容）');
{
  const j = judgeOiSignal({
    oiPct: 1,
    pricePct: 0.8,
    trend15: 'up',
    trend1h: 'up',
    liquidation: null,
  });
  assert.ok(['continuation', 'neutral'].includes(j.type));
  assert.strictEqual(j.liqAvailable, false);
}

console.log('\nSIGNALS_OK');
