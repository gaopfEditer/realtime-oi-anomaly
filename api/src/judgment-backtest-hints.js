'use strict';

const fs = require('fs');
const path = require('path');

const STRATEGY_FILE = path.join(__dirname, '..', '..', 'backtest-results', 'judgment', 'judgment-strategy.json');

let cache = { mtime: 0, summary: null };

function slimRun(run) {
  if (!run?.full) return null;
  const f = run.full;
  return {
    label: run.label || '',
    trades: f.trades,
    winRate: f.winRate,
    avgR: f.avgR,
    tStat: f.tStat,
  };
}

function loadJudgmentBacktestSummary() {
  if (!fs.existsSync(STRATEGY_FILE)) {
    return {
      available: false,
      note: '尚无 judgment-strategy.json；运行 npm run backtest:judgment',
    };
  }
  const mtime = fs.statSync(STRATEGY_FILE).mtimeMs;
  if (cache.mtime === mtime && cache.summary) return cache.summary;

  let strategy;
  try {
    strategy = JSON.parse(fs.readFileSync(STRATEGY_FILE, 'utf8'));
  } catch (_err) {
    return { available: false, note: '回测 JSON 解析失败' };
  }

  const strategies = strategy.strategies || {};
  const summary = {
    available: true,
    period: strategy.meta?.period || '',
    dataQuality: strategy.meta?.dataQuality || '',
    limitation: strategy.meta?.limitation || '',
    byType: {
      continuation: slimRun(strategies.cont_all),
      reversal: slimRun(strategies.rev_all),
    },
    caveat: '跨币种 OI 异动事件池统计，不能外推为单标的胜率',
  };
  cache = { mtime, summary };
  return summary;
}

function backtestHintForJudgmentType(type) {
  const summary = loadJudgmentBacktestSummary();
  if (!summary.available) {
    return { available: false, note: summary.note || '回测不可用' };
  }
  if (!type || !summary.byType[type]) {
    return {
      available: false,
      note: type === 'neutral' ? '中性判定未单独挂牌策略' : '需 OI 异动判定才挂回测',
      period: summary.period,
    };
  }
  return {
    available: true,
    type,
    ...summary.byType[type],
    period: summary.period,
    caveat: summary.caveat,
  };
}

module.exports = {
  loadJudgmentBacktestSummary,
  backtestHintForJudgmentType,
};
