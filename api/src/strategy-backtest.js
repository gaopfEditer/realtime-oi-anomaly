'use strict';

const fs = require('fs');
const path = require('path');
const {
  loadSeries,
  loadUniverse,
  buildContext,
  backtestStrategy,
  simulateTrade,
  STRATEGIES,
  BASELINE_EXIT,
  timeframesFor,
  OUT_DIR,
} = require('./opportunity-scan');

const DATA_DIR = path.join(__dirname, '..', 'data');
const CACHE_DIR = path.join(DATA_DIR, 'opportunity-cache');
const HEALTH_PATH = path.join(OUT_DIR, 'health.json');
const RANGE_PATH = path.join(OUT_DIR, 'range-latest.json');

let rangeState = { running: false, error: null, progress: '', startedAt: null };

function hkNow() {
  return new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Hong_Kong', hour12: false });
}

function finiteOrNull(v) {
  return v == null || Number.isFinite(Number(v)) ? v : null;
}

function seriesIssues(bt) {
  const issues = [];
  const all = bt.all || {};
  if (all.trades < 0) issues.push('成交笔数为负');
  if (all.winRate != null && (all.winRate < 0 || all.winRate > 1)) issues.push('胜率超出 0 到 1');
  if (all.expectancyR != null && !Number.isFinite(all.expectancyR)) issues.push('期望值不是有效数字');
  if (all.profitFactor != null && !Number.isFinite(all.profitFactor)) issues.push('利润因子不是有效数字');
  if (all.maxDrawdownR != null && all.maxDrawdownR > 0) issues.push('最大回撤符号异常');
  if (bt.train && bt.validation && bt.train.trades + bt.validation.trades !== all.trades) {
    issues.push('训练和验证笔数与合计不一致');
  }
  return issues;
}

function summarizeHealth(recommendations, generatedAtHkt) {
  const byStrategy = new Map();
  const anomalies = [];
  let checked = 0;
  for (const rec of recommendations || []) {
    for (const bt of rec.backtests || []) {
      checked += 1;
      const packed = {
        all: { trades: bt.trades, winRate: bt.winRate, expectancyR: bt.expectancyR, profitFactor: bt.profitFactor, maxDrawdownR: bt.maxDrawdownR },
        train: { trades: null, expectancyR: bt.trainExpectancyR },
        validation: { trades: bt.validationTrades, expectancyR: bt.validationExpectancyR },
      };
      const issues = seriesIssues({
        all: packed.all,
        train: { trades: Math.max(0, (bt.trades || 0) - (bt.validationTrades || 0)), expectancyR: bt.trainExpectancyR },
        validation: packed.validation,
      });
      if (bt.trainExpectancyR != null && bt.validationExpectancyR != null && bt.validationTrades >= 6
        && bt.validationExpectancyR < bt.trainExpectancyR - 0.8) {
        issues.push('验证期望明显低于训练期望');
      }
      if (!byStrategy.has(bt.id)) {
        byStrategy.set(bt.id, {
          id: bt.id,
          name: bt.name,
          series: 0,
          trades: 0,
          validationTrades: 0,
          positiveValidation: 0,
          weakValidation: 0,
          insufficient: 0,
          expectancySum: 0,
          expectancyN: 0,
          issues: 0,
        });
      }
      const row = byStrategy.get(bt.id);
      row.series += 1;
      row.trades += bt.trades || 0;
      row.validationTrades += bt.validationTrades || 0;
      if ((bt.validationTrades || 0) < 6) row.insufficient += 1;
      else if ((bt.validationExpectancyR || 0) > 0 && (bt.profitFactor == null || bt.profitFactor >= 1)) row.positiveValidation += 1;
      else row.weakValidation += 1;
      if (bt.validationExpectancyR != null && bt.validationTrades >= 6) {
        row.expectancySum += bt.validationExpectancyR;
        row.expectancyN += 1;
      }
      if (issues.length) {
        row.issues += issues.length;
        if (anomalies.length < 40) {
          anomalies.push({
            symbol: rec.symbol,
            tf: rec.tf,
            strategy: bt.name,
            issues,
          });
        }
      }
    }
  }

  const strategies = [...byStrategy.values()].map((row) => {
    let status = '正常';
    let note = '样本外有正期望，统计口径完整';
    if (row.issues > 0 && row.series > 0 && row.issues >= row.series) {
      status = '异常';
      note = '统计结果出现口径错误或明显异常';
    } else if (row.trades === 0) {
      status = '样本不足';
      note = '本轮没有形成成交';
    } else if (row.validationTrades < 6) {
      status = '样本不足';
      note = '验证样本少于 6 笔';
    } else if (row.positiveValidation === 0) {
      status = '偏弱';
      note = '样本外期望没有转正，策略仍可计算，但当前窗口不支持继续确认';
    } else if (row.issues > 0) {
      status = '需复核';
      note = '部分标的出现训练与验证背离或其他异常';
    }
    return {
      id: row.id,
      name: row.name,
      status,
      note,
      series: row.series,
      trades: row.trades,
      validationTrades: row.validationTrades,
      positiveValidation: row.positiveValidation,
      weakValidation: row.weakValidation,
      insufficient: row.insufficient,
      avgValidationExpectancyR: row.expectancyN ? Number((row.expectancySum / row.expectancyN).toFixed(4)) : null,
      issues: row.issues,
    };
  });

  const abnormal = strategies.filter((s) => s.status === '异常').length;
  const weak = strategies.filter((s) => s.status === '偏弱' || s.status === '需复核').length;
  return {
    generatedAtHkt: generatedAtHkt || hkNow(),
    checked,
    status: abnormal ? '异常' : weak ? '需复核' : '正常',
    summary: abnormal
      ? '回测统计出现异常，需要先核对口径。'
      : weak
        ? '回测可以完成，但部分策略在当前样本外偏弱或需要复核。'
        : '回测统计口径正常。',
    strategies,
    anomalies,
    rules: '信号收盘确认，下一根开盘入场；止损 1.6 ATR，目标 2.8R；单边成本 5bp；成本过高的信号跳过；训练/验证按时间 7:3。',
  };
}

function writeHealth(report) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(HEALTH_PATH, JSON.stringify(report, null, 2));
  const lines = [
    '# 策略回测健康检查',
    '',
    `检查时点：${report.generatedAtHkt}（香港时间）`,
    `总体：${report.status}。${report.summary}`,
    `检查序列：${report.checked}`,
    '',
    '| 策略 | 状态 | 序列 | 成交 | 验证笔数 | 样本外为正 | 平均验证期望R | 说明 |',
    '|---|---|---|---|---|---|---|---|',
  ];
  for (const s of report.strategies) {
    lines.push(`| ${s.name} | ${s.status} | ${s.series} | ${s.trades} | ${s.validationTrades} | ${s.positiveValidation} | ${s.avgValidationExpectancyR ?? '—'} | ${s.note} |`);
  }
  lines.push('');
  lines.push(report.rules);
  fs.writeFileSync(path.join(OUT_DIR, 'health.md'), lines.join('\n'));
  return report;
}

function readHealth() {
  try {
    return JSON.parse(fs.readFileSync(HEALTH_PATH, 'utf8'));
  } catch (_err) {
    return null;
  }
}

function readRange() {
  try {
    return JSON.parse(fs.readFileSync(RANGE_PATH, 'utf8'));
  } catch (_err) {
    return null;
  }
}

function getRangeState() {
  return { ...rangeState };
}

function readCacheRows(symbol, tf) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, `${symbol}_${tf}.json`), 'utf8'));
    if (raw && Array.isArray(raw.rows) && raw.rows.length) return raw;
  } catch (_err) { /* miss */ }
  return null;
}

function covers(rows, from, to) {
  if (!rows || !rows.length) return false;
  const first = String(rows[0].date).slice(0, 10);
  const last = String(rows[rows.length - 1].date).slice(0, 10);
  return first <= from && last >= to;
}

async function loadForRange(asset, tf, from, to) {
  const cached = readCacheRows(asset.symbol, tf);
  if (cached && covers(cached.rows, from, to)) return cached;
  const fresh = await loadSeries(asset, tf, true);
  return fresh;
}

function validDate(v) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
}

async function runRangeBacktest(opts = {}) {
  const from = String(opts.from || '');
  const to = String(opts.to || '');
  if (!validDate(from) || !validDate(to)) throw new Error('请提供开始和结束日期，格式 YYYY-MM-DD');
  if (from > to) throw new Error('开始日期不能晚于结束日期');
  if (rangeState.running) return { started: false, reason: 'already-running', state: rangeState };

  rangeState = { running: true, error: null, progress: 'start', startedAt: Date.now() };
  const universe = loadUniverse();
  const wanted = Array.isArray(opts.symbols) && opts.symbols.length
    ? new Set(opts.symbols.map((s) => String(s).toUpperCase()))
    : null;
  const assets = wanted ? universe.filter((a) => wanted.has(a.symbol)) : universe.filter((a) => ['BTC', 'ETH', 'QQQ', 'SPY', 'NVDA', 'AMD'].includes(a.symbol));
  const tfWanted = Array.isArray(opts.timeframes) && opts.timeframes.length ? new Set(opts.timeframes) : null;
  const failures = [];
  const rows = [];
  const coverage = [];

  try {
    for (const asset of assets) {
      const tfs = timeframesFor(asset).filter((tf) => !tfWanted || tfWanted.has(tf));
      for (const tf of tfs) {
        rangeState.progress = `${asset.symbol} ${tf}`;
        let series;
        try {
          series = await loadForRange(asset, tf, from, to);
        } catch (err) {
          failures.push({ symbol: asset.symbol, tf, error: String(err.message || err) });
          continue;
        }
        const first = series.rows[0] ? String(series.rows[0].date).slice(0, 10) : null;
        const last = series.rows.length ? String(series.rows[series.rows.length - 1].date).slice(0, 10) : null;
        coverage.push({ symbol: asset.symbol, tf, first, last, source: series.source, bars: series.rows.length });
        if (!series.rows || series.rows.length < 120) {
          failures.push({ symbol: asset.symbol, tf, error: `K线不足 ${series.rows ? series.rows.length : 0}` });
          continue;
        }
        const x = buildContext(series.rows);
        for (const def of STRATEGIES) {
          if (def.dailyOnly && !(tf === '1d' && asset.kind === 'tradfi')) continue;
          const bt = backtestStrategy(x, def, asset, tf, { from, to });
          const baseline = backtestStrategy(x, def, asset, tf, { from, to }, BASELINE_EXIT);
          rows.push({
            baselineTrades: baseline.all.trades,
            baselineExpectancyR: finiteOrNull(baseline.all.expectancyR),
            baselineTotalR: finiteOrNull(baseline.all.totalR),
            symbol: asset.symbol,
            tf,
            id: def.id,
            name: def.name,
            trades: bt.all.trades,
            winRate: finiteOrNull(bt.all.winRate),
            expectancyR: finiteOrNull(bt.all.expectancyR),
            profitFactor: finiteOrNull(bt.all.profitFactor),
            totalR: finiteOrNull(bt.all.totalR),
            maxDrawdownR: finiteOrNull(bt.all.maxDrawdownR),
            trainTrades: bt.train.trades,
            trainExpectancyR: finiteOrNull(bt.train.expectancyR),
            validationTrades: bt.validation.trades,
            validationWinRate: finiteOrNull(bt.validation.winRate),
            validationExpectancyR: finiteOrNull(bt.validation.expectancyR),
            source: series.source,
          });
        }
      }
    }

    const byStrategy = new Map();
    for (const row of rows) {
      if (!byStrategy.has(row.id)) {
        byStrategy.set(row.id, { id: row.id, name: row.name, trades: 0, totalR: 0, series: 0, positive: 0, baselineTrades: 0, baselineTotalR: 0 });
      }
      const item = byStrategy.get(row.id);
      item.series += 1;
      item.trades += row.trades || 0;
      item.totalR += row.totalR || 0;
      item.baselineTrades += row.baselineTrades || 0;
      item.baselineTotalR += row.baselineTotalR || 0;
      if ((row.validationTrades || 0) >= 6 && (row.validationExpectancyR || 0) > 0) item.positive += 1;
    }

    const payload = {
      available: true,
      from,
      to,
      generatedAt: new Date().toISOString(),
      generatedAtHkt: hkNow(),
      symbols: assets.map((a) => a.symbol),
      rules: {
        entry: '信号收盘确认，下一根开盘入场',
        stop: '1.6 ATR',
        target: '2.8R',
        costGate: '双边成本超过止损距离 0.08R 的信号跳过',
        costPerSide: 0.0005,
        split: '区间内按时间 7:3 训练/验证',
        window: '只统计信号日落在区间内、且平仓日不晚于结束日的成交。指标用区间开始前的已有K线预热。',
      },
      strategies: [...byStrategy.values()].map((s) => ({ ...s, totalR: Number(s.totalR.toFixed(3)), baselineTotalR: Number(s.baselineTotalR.toFixed(3)) })),
      optimization: {
        selectedOn: '2026-08-20 至 2026-10-15 训练段',
        checkedOn: '2026-10-16 至 2026-11-15 验证段',
        rule: '止损 1.6 ATR，目标 2.8R，持有时间 1.8 倍；双边成本超过止损距离 0.08R 时跳过。',
      },
      rows,
      coverage,
      failures,
      disclaimer: '历史区间回测仅供研究，不构成投资建议，也不会下单。',
    };
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(RANGE_PATH, JSON.stringify(payload, null, 2));
    const md = [
      `# 历史区间回测 ${from} 至 ${to}`,
      '',
      `生成时点：${payload.generatedAtHkt}（香港时间）`,
      `标的：${payload.symbols.join('、')}`,
      '',
      '| 策略 | 序列 | 成交 | 合计R | 优化前合计R | 样本外为正的序列 |',
      '|---|---|---|---|---|---|',
      ...payload.strategies.map((s) => `| ${s.name} | ${s.series} | ${s.trades} | ${s.totalR} | ${s.baselineTotalR} | ${s.positive} |`),
      '',
      payload.rules.window,
      payload.disclaimer,
    ];
    fs.writeFileSync(path.join(OUT_DIR, 'range-latest.md'), md.join('\n'));
    rangeState = { running: false, error: null, progress: 'done', startedAt: rangeState.startedAt, finishedAt: Date.now() };
    return payload;
  } catch (err) {
    rangeState = { running: false, error: String(err.message || err), progress: 'error', startedAt: rangeState.startedAt };
    throw err;
  }
}

function checkTradeIntegrity() {
  const rows = [];
  let px = 100;
  for (let i = 0; i < 180; i += 1) {
    const o = px;
    px *= 1.001;
    rows.push({
      t: i * 3600000,
      date: new Date(Date.UTC(2026, 0, 1) + i * 3600000).toISOString(),
      o,
      h: Math.max(o, px) * 1.01,
      l: Math.min(o, px) * 0.99,
      c: px,
      v: 1000,
      closed: true,
    });
  }
  const x = buildContext(rows);
  const trade = simulateTrade(x, 120, 'long', '1h', 'normal');
  const issues = [];
  if (!trade) issues.push('样例成交未能生成');
  else {
    if (trade.entryIdx !== 121) issues.push('入场不是下一根开盘');
    if (trade.exitIdx < trade.entryIdx) issues.push('平仓早于入场');
  }
  return issues;
}

module.exports = {
  summarizeHealth,
  writeHealth,
  readHealth,
  readRange,
  getRangeState,
  runRangeBacktest,
  checkTradeIntegrity,
  HEALTH_PATH,
  RANGE_PATH,
};
