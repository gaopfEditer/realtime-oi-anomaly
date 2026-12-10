'use strict';

const { readLatest } = require('../api/src/opportunity-scan');
const { summarizeHealth, writeHealth, checkTradeIntegrity } = require('../api/src/strategy-backtest');

const latest = readLatest();
if (!latest) {
  console.error('尚无扫描结果');
  process.exit(1);
}
const health = summarizeHealth(latest.recommendations, latest.generatedAtHkt);
const integrity = checkTradeIntegrity();
if (integrity.length) {
  health.status = '异常';
  health.summary = `回测完整性检查未通过：${integrity.join('；')}`;
  health.integrity = integrity;
}
writeHealth(health);
console.log(JSON.stringify({
  generatedAtHkt: health.generatedAtHkt,
  status: health.status,
  summary: health.summary,
  checked: health.checked,
  strategies: health.strategies.map((s) => ({ name: s.name, status: s.status, trades: s.trades, avgValidationExpectancyR: s.avgValidationExpectancyR })),
}, null, 2));
