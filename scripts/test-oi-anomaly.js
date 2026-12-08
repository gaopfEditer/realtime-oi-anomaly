'use strict';

const assert = require('assert');
const {
  qualifiesOiAnomaly,
  qualifiesOiAnomalyLegacy,
  passesOiGlitchGuards,
  OI_PCT_SUFFICIENT,
} = require('../api/src/oi-anomaly');

function plan(name) {
  console.log(`- ${name}`);
}

plan('严格大于 5% 时不要求美元规模');
{
  assert.strictEqual(qualifiesOiAnomaly(6, 5000, 'SHIT'), true);
  assert.strictEqual(qualifiesOiAnomaly(5.01, 1, 'ALT'), true);
  assert.strictEqual(qualifiesOiAnomalyLegacy(6, 5000, 'SHIT'), false);
}

plan('恰好 5% 仍走旧联合门槛（4%+$200K 等）');
{
  assert.strictEqual(qualifiesOiAnomaly(5, 250000, 'ALT'), true);
  assert.strictEqual(qualifiesOiAnomaly(5, 150000, 'ALT'), false);
}

plan('旧的大额 / 低% 通道保留');
{
  assert.strictEqual(qualifiesOiAnomaly(2.5, 350000, 'ALT'), true);
  assert.strictEqual(qualifiesOiAnomaly(0.9, 3.5e6, 'BTC'), true);
  assert.strictEqual(qualifiesOiAnomaly(0.3, 1e7, 'BTC'), false);
}

plan('异常尖刺仍由 glitch guard 挡在 scan 之后');
{
  assert.strictEqual(passesOiGlitchGuards(26, 1e6, 1e8), false);
  assert.strictEqual(passesOiGlitchGuards(6, 5000, 1e8), true);
}

plan('合成网格：仅因 >5% 新过门槛的 (pct, $) 组合数');
{
  const pcts = [5.01, 5.5, 6, 8, 12, 20];
  const deltas = [1, 1e4, 5e4, 1e5, 150000, 199999, 250000, 299999];
  let newly = 0;
  for (const pct of pcts) {
    for (const delta of deltas) {
      const n = qualifiesOiAnomaly(pct, delta, 'ALT');
      const o = qualifiesOiAnomalyLegacy(pct, delta, 'ALT');
      if (n && !o) newly += 1;
    }
  }
  console.log(`  合成网格新增通过组合: ${newly} / ${pcts.length * deltas.length}（非线上实时条数）`);
  assert.ok(newly > 0);
}

assert.strictEqual(OI_PCT_SUFFICIENT, 5.0);
console.log('oi-anomaly filter ok');