'use strict';

/*
 * 判定过滤观察池回测
 * ------------------------------------------------------------
 * 不改变现有 watchlist 的箱体/触发规则，只把触发时的 judgeOiSignal 判定
 * 叠加到已触发的交易上，检验“顺着判定方向”是否比原始触发更好。
 *
 * 注意：历史归档没有资金费率与逐笔强平，触发时判定同样是 oi-only，
 * 置信度上限 64。该回测回答的是“判定作为过滤器有没有用”，
 * 不是“带强平数据的线上判定胜率”。
 */

const fs = require('fs');
const path = require('path');
const { run, aggregate } = require('./replay');
const { OPTIMIZED_STRATEGY, VOLUME_STRATEGY } = require('../../api/src/watchlist');
const { EVAL_START, EVAL_END, WINDOWS, PERIODS } = require('./config');

const OUT = path.join(__dirname, '..', '..', 'backtest-results', 'judgment');

const PROFILES = [
  { tag: 'baseline', strategy: {} },
  { tag: 'optimized', strategy: OPTIMIZED_STRATEGY },
  { tag: 'volume', strategy: VOLUME_STRATEGY },
];

function sideOfDirection(direction) {
  if (direction === 'up') return 'long';
  if (direction === 'down') return 'short';
  return null;
}

function aligned(t) {
  const d = sideOfDirection(t.judgmentDirection);
  return d != null && d === t.side;
}

const FILTERS = [
  { tag: 'all', label: '全部触发', fn: () => true },
  { tag: 'judgment_available', label: '有判定', fn: (t) => !!t.judgmentType },
  { tag: 'all_aligned', label: '顺判定方向', fn: (t) => (t.judgmentType === 'continuation' || t.judgmentType === 'reversal') && aligned(t) },
  { tag: 'cont_aligned', label: '延续 · 顺向', fn: (t) => t.judgmentType === 'continuation' && aligned(t) },
  { tag: 'cont_contrary', label: '延续 · 逆向', fn: (t) => t.judgmentType === 'continuation' && !aligned(t) },
  { tag: 'rev_aligned', label: '反转 · 顺向', fn: (t) => t.judgmentType === 'reversal' && aligned(t) },
  { tag: 'rev_contrary', label: '反转 · 逆向', fn: (t) => t.judgmentType === 'reversal' && !aligned(t) },
  { tag: 'neutral', label: '待确认', fn: (t) => t.judgmentType === 'neutral' },
  { tag: 'no_judgment', label: '无判定', fn: (t) => !t.judgmentType },
  { tag: 'high_conf_aligned', label: '置信度≥55 · 顺向', fn: (t) => t.judgmentConfidence >= 55 && (t.judgmentType === 'continuation' || t.judgmentType === 'reversal') && aligned(t) },
];

function main() {
  const results = {
    meta: {
      period: '2026-08-24 ~ 2026-11-22 UTC（91d）',
      entry: '沿用 watchlist 箱体触发；判定只做触发时过滤，不改变入场/止损/目标',
      dataQuality: 'oi-only',
      limitation: '历史归档无资金费率与逐笔强平；判定置信度上限 64',
      alignment: '做多=判定方向 up；做空=判定方向 down',
    },
    profiles: {},
  };

  for (const p of PROFILES) {
    const { trades } = run({
      start: EVAL_START,
      end: EVAL_END,
      strategy: p.strategy,
      tag: p.tag,
      write: false,
      quiet: true,
    });
    const rows = FILTERS.map((f) => {
      const filtered = trades.filter(f.fn);
      return {
        tag: f.tag,
        label: f.label,
        ...aggregate(filtered, f.tag),
        windows: WINDOWS.map((w) => aggregate(filtered.filter((t) => t.at >= w.start && t.at < w.end), w.tag)),
        periods: PERIODS.map((x) => aggregate(filtered.filter((t) => t.at >= x.start && t.at < x.end), x.label)),
      };
    });
    results.profiles[p.tag] = rows;
    console.log(`\n=== ${p.tag} ===`);
    console.table(rows.map((r) => ({
      filter: r.tag,
      n: r.trades,
      resolved: r.resolved,
      win: r.winRateT1,
      avgR: r.avgNetR,
      t2: r.winRateT2,
      stop: r.stopRate,
    })));
    const focus = ['all', 'cont_aligned', 'cont_contrary', 'neutral'];
    console.log('--- 分段（关键过滤） ---');
    console.table(focus.map((tag) => {
      const r = rows.find((x) => x.tag === tag);
      const period = (label) => r.periods.find((x) => x.label === label) || { trades: 0, avgNetR: 0 };
      return {
        filter: tag,
        n: r.trades,
        trainN: period('train-45d').trades,
        trainR: period('train-45d').avgNetR,
        testN: period('test-46d').trades,
        testR: period('test-46d').avgNetR,
        w1N: r.windows[0].trades,
        w1R: r.windows[0].avgNetR,
        w2N: r.windows[1].trades,
        w2R: r.windows[1].avgNetR,
        w3N: r.windows[2].trades,
        w3R: r.windows[2].avgNetR,
      };
    }));
  }

  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'judgment-overlay.json'), JSON.stringify(results, null, 2));
  console.log(`\nwrote ${path.join(OUT, 'judgment-overlay.json')}`);
}

if (require.main === module) main();

module.exports = { FILTERS, aligned, sideOfDirection };
