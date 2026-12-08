'use strict';

/*
 * 延续/反转判定策略回测
 * ------------------------------------------------------------
 * 主口径（预注册，不在 test 段调参）：
 * 1. 5m OI 异动发生后，等待 15 分钟（3 根 5m）让 OI 结构、价格回撤和趋势显形；
 * 2. 用生产环境同一套 judgeOiSignal() 做延续/反转判定；
 * 3. 只做判定方向：延续做同向，反转做反向；
 * 4. 判定 bar 收盘后，下一根 5m 开盘入场；
 * 5. 1.0 ATR 止损，2.5R 止盈，最多持有 4h；同一币种不重叠；
 * 6. 往返成本 0.12%（taker 0.04% + 滑点 0.02% 每边）。
 *
 * 另有即时对照（delayBars=0, judgmentPrice=event）：异动当根收盘判定、下一根开盘入场。
 * 该对照显示等待 15 分钟会丢失优势；结论按象限拆分为
 * “OI↑价↑做多 / OI↓价↓做空 / OI↑价↓做多 / OI↓价↑做空”，即方向只看 OI 变化。
 *
 * 历史数据只有 5m K 线 + 5m OI，没有资金费率和逐笔强平：
 * - funding 按 0 传入，实质不参与打分；
 * - liquidation = null，判定降级为 oi-only，置信度上限 64；
 * - 因此本回测低估了“强平骤增”触发的反转分支，反转样本会明显偏少。
 */

const fs = require('fs');
const path = require('path');
const { loadSymbol } = require('./replay');
const { runStrategy, summarize } = require('./strategy-sim');
const { judgeOiSignal } = require('../../api/src/signals');
const { atrFromBars, vwapOf } = require('../../api/src/watchlist');
const { WINDOWS, PERIODS } = require('./config');

const MIN = 60 * 1000;
const OUT = path.join(__dirname, '..', '..', 'backtest-results', 'judgment');
const EVENTS = path.join(__dirname, '..', '..', 'backtest-results', 'event-study', 'events.json');
const CACHE = path.join(__dirname, '..', '..', 'backtest-cache');

const DEFAULTS = {
  delayBars: 3,
  judgmentPrice: 'since',
  stopAtr: 1.0,
  rr: 2.5,
  holdBars: 48,
  cost: 0.0012,
  minRiskPct: 0.2,
  maxRiskPct: 3.0,
};

function round(n, p = 4) {
  const m = 10 ** p;
  return Math.round((Number(n) || 0) * m) / m;
}

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

function sideOf(direction) {
  if (direction === 'up') return 'long';
  if (direction === 'down') return 'short';
  return null;
}

function lastAtOrBefore(series, ts) {
  let lo = 0;
  let hi = series.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid].ts <= ts) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function emaSeries(values, period) {
  const out = new Array(values.length).fill(0);
  if (!values.length) return out;
  const k = 2 / (period + 1);
  out[0] = values[0];
  for (let i = 1; i < values.length; i += 1) out[i] = values[i] * k + out[i - 1] * (1 - k);
  return out;
}

function completedIdx(groups, bucketMs, decisionClose) {
  let lo = 0;
  let hi = groups.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (groups[mid].ts + bucketMs <= decisionClose) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return idx;
}

function buildTrendCache(bars, bucketMs) {
  const groups = [];
  let cur = null;
  for (const b of bars) {
    const ts = Number(b.ts);
    if (!(ts > 0)) continue;
    const start = Math.floor(ts / bucketMs) * bucketMs;
    if (!cur || cur.ts !== start) {
      cur = { ts: start, close: b.close };
      groups.push(cur);
    }
    cur.close = b.close;
  }
  const closes = groups.map((g) => g.close).filter((x) => x > 0);
  return {
    bucketMs,
    groups,
    fast: emaSeries(closes, 8),
    slow: emaSeries(closes, 21),
  };
}

function trendFromCache(cache, decisionClose) {
  const idx = completedIdx(cache.groups, cache.bucketMs, decisionClose);
  if (idx < 22) return 'unknown';
  const fast = cache.fast[idx];
  const slow = cache.slow[idx];
  if (!(fast > 0) || !(slow > 0)) return 'unknown';
  return fast > slow ? 'up' : 'down';
}

function quadrantOf(impulseOiPct, priceSinceDetectPct) {
  if (Math.abs(impulseOiPct) < 0.05 || Math.abs(priceSinceDetectPct) < 0.02) return 'flat';
  if (impulseOiPct > 0) return priceSinceDetectPct > 0 ? 'oi_up_price_up' : 'oi_up_price_down';
  return priceSinceDetectPct > 0 ? 'oi_down_price_up' : 'oi_down_price_down';
}

function buildDecision(ev, load, cfg) {
  const { bars, oi, tf15, tf1h, barByTs } = load;
  const i = barByTs.get(ev.ts - 5 * MIN);
  if (i == null || i < 1) return { error: 'no_signal_bar' };
  const d = i + cfg.delayBars;
  if (d + 1 >= bars.length) return { error: 'no_decision_bar' };
  const decisionClose = bars[d].ts + 5 * MIN;
  const price = bars[d].close;
  const sinceDetectPct = bars[i].close > 0
    ? ((price - bars[i].close) / bars[i].close) * 100
    : 0;
  // 即时模式：判定发生在异动当根收盘，没有“侦测后”价格，改用异动自身 15m 价格变化。
  const refIdx = Math.max(0, i - 3);
  const impulsePricePct = bars[refIdx].close > 0
    ? ((bars[i].close - bars[refIdx].close) / bars[refIdx].close) * 100
    : 0;
  const priceSinceDetectPct = cfg.judgmentPrice === 'event' ? impulsePricePct : sinceDetectPct;

  const oiAtEventIdx = lastAtOrBefore(oi, ev.ts);
  const oiAtDecisionIdx = lastAtOrBefore(oi, decisionClose);
  if (oiAtEventIdx < 0 || oiAtDecisionIdx < oiAtEventIdx) return { error: 'no_oi' };

  const oiAtDetect = oi[oiAtEventIdx].oiUsdt;
  const oiNow = oi[oiAtDecisionIdx].oiUsdt;
  const absDelta = Math.abs(Number(ev.oiAbsDelta) || 0);
  const baseOiFallback = ev.oiSide === 'up' ? oiAtDetect - absDelta : oiAtDetect + absDelta;
  const baseOi = oiAtEventIdx > 0 && oi[oiAtEventIdx - 1].oiUsdt > 0
    ? oi[oiAtEventIdx - 1].oiUsdt
    : baseOiFallback;

  let peak = oiAtDetect;
  let trough = oiAtDetect;
  for (let k = oiAtEventIdx; k <= oiAtDecisionIdx; k += 1) {
    peak = Math.max(peak, oi[k].oiUsdt);
    trough = Math.min(trough, oi[k].oiUsdt);
  }
  let retention = 100;
  if (ev.oiSide === 'up') {
    const denom = peak - baseOi;
    retention = denom > 0 ? ((oiNow - baseOi) / denom) * 100 : 100;
  } else {
    const denom = baseOi - trough;
    retention = denom > 0 ? ((baseOi - oiNow) / denom) * 100 : 100;
  }
  retention = clamp(retention, 0, 150);

  const after = bars.slice(i, d + 1);
  const vwapBars = (after.length >= 3 ? after : bars.slice(0, d + 1)).slice(-36);
  const vwap = vwapOf(vwapBars) || price;
  const vwapDistancePct = vwap > 0 ? ((price - vwap) / vwap) * 100 : 0;

  const atr = atrFromBars(bars.slice(Math.max(0, d - 14), d + 1), 14);
  if (!(atr > 0)) return { error: 'no_atr' };

  const impulseOiPct = Number(ev.oiPct) || 0;
  const quadrant = quadrantOf(impulseOiPct, priceSinceDetectPct);
  const judgment = judgeOiSignal({
    oiPct: impulseOiPct,
    pricePct: priceSinceDetectPct,
    priceSinceDetectPct,
    oiRetentionPct: retention,
    funding: 0,
    vwapDistancePct,
    trend15: trendFromCache(tf15, decisionClose),
    trend1h: trendFromCache(tf1h, decisionClose),
    quadrant,
    liquidation: null,
  });

  return {
    ev,
    i,
    d,
    entryIdx: d + 1,
    decisionClose,
    entryTs: bars[d + 1].ts,
    price,
    atr,
    vwapDistancePct,
    retention,
    priceSinceDetectPct,
    quadrant,
    judgment,
    tier: ev.tier,
    sector: ev.sector,
  };
}

function simulate(dec, side, cfg) {
  const bars = dec.load.bars;
  const entryIdx = dec.entryIdx;
  const entry = bars[entryIdx].open;
  const risk = cfg.stopAtr * dec.atr;
  if (!(entry > 0) || !(risk > 0)) return { error: 'bad_entry' };
  const riskPct = (risk / entry) * 100;
  if (!(riskPct >= cfg.minRiskPct && riskPct <= cfg.maxRiskPct)) return { error: 'risk_filter' };

  const stop = side === 'long' ? entry - risk : entry + risk;
  const target = side === 'long' ? entry + cfg.rr * risk : entry - cfg.rr * risk;
  const lastIdx = Math.min(bars.length - 1, entryIdx + cfg.holdBars - 1);
  let exit = 0;
  let exitTs = 0;
  let exitIdx = 0;
  let outcome = 'timeout';

  for (let j = entryIdx; j <= lastIdx; j += 1) {
    const b = bars[j];
    if (side === 'long') {
      if (b.low <= stop) { exit = stop; exitTs = b.ts; exitIdx = j; outcome = 'stop'; break; }
      if (b.high >= target) { exit = target; exitTs = b.ts; exitIdx = j; outcome = 'target'; break; }
    } else {
      if (b.high >= stop) { exit = stop; exitTs = b.ts; exitIdx = j; outcome = 'stop'; break; }
      if (b.low <= target) { exit = target; exitTs = b.ts; exitIdx = j; outcome = 'target'; break; }
    }
  }
  if (!exit) {
    exit = bars[lastIdx].close;
    exitTs = bars[lastIdx].ts;
    exitIdx = lastIdx;
  }

  const grossR = side === 'long' ? (exit - entry) / risk : (entry - exit) / risk;
  const costR = (entry * cfg.cost) / risk;
  const netR = grossR - costR;
  return {
    ts: dec.ev.ts,
    entryTs: dec.entryTs,
    exitTs,
    exitIdx,
    symbol: dec.ev.symbol,
    sector: dec.sector,
    tier: dec.tier,
    side,
    entry,
    stop,
    target,
    risk,
    riskPct,
    barsHeld: exitIdx - entryIdx + 1,
    netR,
    outcome,
    pnlU: netR * (riskPct / 100) * 20,
    judgmentType: dec.judgment.type,
    judgmentLabel: dec.judgment.label,
    judgmentConfidence: dec.judgment.confidence,
    quadrant: dec.quadrant,
    retention: round(dec.retention, 0),
    priceSinceDetectPct: round(dec.priceSinceDetectPct, 2),
    netRBeforeExact: netR,
  };
}

function runSelector(decisions, cfg, selector) {
  const trades = [];
  const bySymbol = new Map();
  for (const dec of decisions) {
    if (!bySymbol.has(dec.ev.symbol)) bySymbol.set(dec.ev.symbol, []);
    bySymbol.get(dec.ev.symbol).push(dec);
  }
  let signals = 0;
  let overlap = 0;
  let invalid = 0;
  for (const [symbol, list] of bySymbol) {
    let busyUntil = -1;
    for (const dec of list.sort((a, b) => a.ev.ts - b.ev.ts)) {
      const side = selector(dec);
      if (!side) continue;
      signals += 1;
      if (dec.entryIdx <= busyUntil) { overlap += 1; continue; }
      const t = simulate(dec, side, cfg);
      if (!t || t.error) { invalid += 1; continue; }
      t.symbol = symbol;
      trades.push(t);
      busyUntil = t.exitIdx == null ? dec.entryIdx + cfg.holdBars : t.exitIdx;
    }
  }
  return { trades, signals, overlap, invalid };
}

function inRange(trades, start, end) {
  return trades.filter((t) => t.ts >= start && t.ts < end);
}

function strategyResult(trades, cfg) {
  return {
    params: { stopAtr: cfg.stopAtr, rr: cfg.rr, holdBars: cfg.holdBars, cost: cfg.cost },
    full: summarize(trades, 'full'),
    windows: WINDOWS.map((w) => summarize(inRange(trades, w.start, w.end), w.tag)),
    periods: PERIODS.map((p) => summarize(inRange(trades, p.start, p.end), p.label)),
    bySide: ['long', 'short'].map((side) => summarize(trades.filter((t) => t.side === side), side)),
    bySector: [...new Set(trades.map((t) => t.sector || 'other'))].sort()
      .map((v) => summarize(trades.filter((t) => (t.sector || 'other') === v), v)),
    byTier: ['T1', 'T2', 'T3', 'T4'].map((v) => summarize(trades.filter((t) => t.tier === v), v)),
    byQuadrant: [...new Set(trades.map((t) => t.quadrant))].sort()
      .map((v) => summarize(trades.filter((t) => t.quadrant === v), v)),
  };
}

function decisionStats(decisions) {
  const types = { continuation: 0, reversal: 0, neutral: 0 };
  const confidence = [];
  const byQuadrant = new Map();
  for (const d of decisions) {
    types[d.judgment.type] = (types[d.judgment.type] || 0) + 1;
    confidence.push(d.judgment.confidence);
    const q = d.quadrant || 'flat';
    if (!byQuadrant.has(q)) byQuadrant.set(q, { total: 0, continuation: 0, reversal: 0, neutral: 0 });
    const row = byQuadrant.get(q);
    row.total += 1;
    row[d.judgment.type] += 1;
  }
  confidence.sort((a, b) => a - b);
  const quantile = (q) => (confidence.length
    ? confidence[Math.floor((confidence.length - 1) * q)]
    : 0);
  return {
    total: decisions.length,
    types,
    confidence: {
      min: confidence[0] || 0,
      p25: quantile(0.25),
      median: quantile(0.5),
      p75: quantile(0.75),
      max: confidence[confidence.length - 1] || 0,
    },
    byQuadrant: Object.fromEntries(byQuadrant),
  };
}

const SELECTORS = [
  {
    tag: 'cont_all',
    label: '延续 · 全部',
    side: (d) => (d.judgment.type === 'continuation' ? sideOf(d.judgment.direction) : null),
  },
  {
    tag: 'cont_conf60',
    label: '延续 · 置信度 ≥60',
    side: (d) => (d.judgment.type === 'continuation' && d.judgment.confidence >= 60
      ? sideOf(d.judgment.direction) : null),
  },
  {
    tag: 'cont_same_quadrant',
    label: '延续 · OI/价格同向',
    side: (d) => {
      if (d.judgment.type !== 'continuation') return null;
      if (d.quadrant === 'oi_up_price_up') return 'long';
      if (d.quadrant === 'oi_down_price_down') return 'short';
      return null;
    },
  },
  {
    tag: 'cont_opposed_quadrant',
    label: '延续 · OI/价格背离',
    side: (d) => {
      if (d.judgment.type !== 'continuation') return null;
      if (d.quadrant === 'oi_up_price_down') return 'short';
      if (d.quadrant === 'oi_down_price_up') return 'long';
      return null;
    },
  },
  {
    tag: 'fade_opposed_quadrant',
    label: '背离反转 · 只做 OI 方向',
    side: (d) => {
      if (d.quadrant === 'oi_up_price_down') return 'long';
      if (d.quadrant === 'oi_down_price_up') return 'short';
      return null;
    },
  },
  {
    tag: 'quadrant_oi_direction',
    label: 'OI 方向（同向延续 + 背离反转）',
    side: (d) => {
      if (d.quadrant === 'oi_up_price_up' || d.quadrant === 'oi_up_price_down') return 'long';
      if (d.quadrant === 'oi_down_price_up' || d.quadrant === 'oi_down_price_down') return 'short';
      return null;
    },
  },
  {
    tag: 'rev_all',
    label: '反转 · 全部',
    side: (d) => (d.judgment.type === 'reversal' ? sideOf(d.judgment.direction) : null),
  },
  {
    tag: 'all_judgment',
    label: '延续 + 反转',
    side: (d) => (d.judgment.type === 'continuation' || d.judgment.type === 'reversal'
      ? sideOf(d.judgment.direction) : null),
  },
  {
    tag: 'fade_judgment',
    label: '反向跟随判定（安慰剂）',
    side: (d) => {
      const s = sideOf(d.judgment.direction);
      if (s === 'long') return 'short';
      if (s === 'short') return 'long';
      return null;
    },
  },
  {
    tag: 'momentum15',
    label: '15m 价格动量（无判定基线）',
    side: (d) => {
      if (Math.abs(d.priceSinceDetectPct) < 0.03) return null;
      return d.priceSinceDetectPct > 0 ? 'long' : 'short';
    },
  },
];

function confidenceBuckets(decisions, cfg) {
  const bands = [
    ['<=44', (c) => c <= 44],
    ['45-54', (c) => c >= 45 && c <= 54],
    ['55-59', (c) => c >= 55 && c <= 59],
    ['60-64', (c) => c >= 60],
  ];
  const cont = runSelector(decisions, cfg,
    (d) => (d.judgment.type === 'continuation' ? sideOf(d.judgment.direction) : null)).trades;
  const rev = runSelector(decisions, cfg,
    (d) => (d.judgment.type === 'reversal' ? sideOf(d.judgment.direction) : null)).trades;
  const out = {};
  for (const [label, fn] of bands) {
    const contRows = cont.filter((t) => fn(t.judgmentConfidence));
    const revRows = rev.filter((t) => fn(t.judgmentConfidence));
    out[label] = {
      decisions: decisions.filter((d) => fn(d.judgment.confidence)).length,
      continuation: decisions.filter((d) => d.judgment.type === 'continuation'
        && fn(d.judgment.confidence)).length,
      reversal: decisions.filter((d) => d.judgment.type === 'reversal'
        && fn(d.judgment.confidence)).length,
      continuationTrades: summarize(contRows, `cont-${label}`),
      reversalTrades: summarize(revRows, `rev-${label}`),
    };
  }
  return out;
}

function delaySensitivity(events, loads, cfg) {
  const out = {};
  for (const delay of [1, 2, 3, 4, 6]) {
    const decisions = [];
    let invalid = 0;
    for (const [symbol, list] of loads) {
      for (const ev of events.filter((e) => e.symbol === symbol)) {
        const dec = buildDecision(ev, list, { ...cfg, delayBars: delay });
        if (dec.error) { invalid += 1; continue; }
        dec.load = list;
        decisions.push(dec);
      }
    }
    const cont = runSelector(decisions, cfg, (d) => (d.judgment.type === 'continuation'
      ? sideOf(d.judgment.direction) : null));
    const rev = runSelector(decisions, cfg, (d) => (d.judgment.type === 'reversal'
      ? sideOf(d.judgment.direction) : null));
    out[delay] = {
      decisions: decisions.length,
      invalid,
      continuation: summarize(cont.trades, `cont@${delay}`),
      reversal: summarize(rev.trades, `rev@${delay}`),
    };
  }
  return out;
}

function main() {
  if (!fs.existsSync(EVENTS)) {
    throw new Error(`missing ${EVENTS}; run "npm run backtest:event-study" first`);
  }
  const events = JSON.parse(fs.readFileSync(EVENTS, 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(CACHE, 'manifest.json'), 'utf8'));
  const loads = new Map();
  for (const symbol of manifest.symbols) {
    const data = loadSymbol(symbol);
    if (!data.bars.length || !data.oi.length) continue;
    loads.set(symbol, {
      ...data,
      barByTs: new Map(data.bars.map((b, i) => [b.ts, i])),
      tf15: buildTrendCache(data.bars, 15 * MIN),
      tf1h: buildTrendCache(data.bars, 60 * MIN),
    });
  }

  const cfg = { ...DEFAULTS };
  const decisions = [];
  const skipped = { no_signal_bar: 0, no_decision_bar: 0, no_oi: 0, no_atr: 0, no_symbol: 0 };
  const seen = new Set();
  for (const ev of events) {
    const load = loads.get(ev.symbol);
    if (!load) { skipped.no_symbol += 1; continue; }
    const key = `${ev.symbol}|${ev.ts}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const dec = buildDecision(ev, load, cfg);
    if (dec.error) { skipped[dec.error] = (skipped[dec.error] || 0) + 1; continue; }
    dec.load = load;
    decisions.push(dec);
  }

  const results = {
    meta: {
      period: '2026-08-24 ~ 2026-11-22 UTC（91d）',
      strategy: '5m OI 异动 → 15m 确认 → judgeOiSignal 判定方向 → 下一根开盘',
      entry: '判定 bar 收盘后，下一根 5m 开盘入场',
      stop: `${cfg.stopAtr} ATR`,
      target: `${cfg.rr}R`,
      hold: '4h（48 根 5m）',
      cost: '0.12% round trip',
      noOverlap: '同一币种不重叠持仓',
      noLookahead: '判定只使用异动后 15m 已收盘的 5m bar 与对应时点 OI',
      dataQuality: 'oi-only',
      limitation: '历史归档无资金费率与逐笔强平，funding=0、liquidation=null；置信度上限 64，反转分支缺少强平骤增证据',
      eventSource: 'backtest-results/event-study/events.json（baseline watchlist 的 5m OI 异动）',
      selection: '策略参数固定；按判定类型/置信度分组只做归因，不用 test 段反选',
    },
    funnel: {
      events: events.length,
      decisions: decisions.length,
      skipped,
      ...decisionStats(decisions),
    },
    strategies: {},
  };

  for (const s of SELECTORS) {
    const run = runSelector(decisions, cfg, s.side);
    const result = strategyResult(run.trades, cfg);
    results.strategies[s.tag] = {
      label: s.label,
      funnel: { signals: run.signals, trades: run.trades.length, overlap: run.overlap, invalid: run.invalid },
      ...result,
    };
    console.log(`\n${s.tag} (${s.label})`);
    console.log(`  n=${result.full.trades} win=${(result.full.winRate * 100).toFixed(1)}%`
      + ` avgR=${result.full.avgR} totalR=${result.full.totalR}`
      + ` DD=${result.full.maxDdR}R t=${result.full.tStat}`);
    console.table(result.windows.map((w) => ({
      window: w.label, n: w.trades, win: w.winRate, avgR: w.avgR, totalR: w.totalR,
    })));
    console.table(result.periods.map((p) => ({
      period: p.label, n: p.trades, win: p.winRate, avgR: p.avgR, totalR: p.totalR,
    })));
  }

  // 即时判定：异动当根收盘就用异动自身的 15m 价格变化做判定，下一根开盘入场。
  const immediateCfg = { ...cfg, delayBars: 0, judgmentPrice: 'event' };
  const immediate = [];
  for (const ev of events) {
    const load = loads.get(ev.symbol);
    if (!load) continue;
    const dec = buildDecision(ev, load, immediateCfg);
    if (dec.error) continue;
    dec.load = load;
    immediate.push(dec);
  }
  results.immediate = {
    meta: {
      entry: '异动 bar 收盘判定，下一根 5m 开盘入场',
      priceInput: '异动自身 15m 价格变化（不是“侦测后”变化）',
      ...decisionStats(immediate),
    },
    strategies: {},
  };
  console.log('\n=== 即时判定（不等 15m） ===');
  for (const s of SELECTORS.filter((x) => ['cont_all', 'cont_same_quadrant', 'cont_opposed_quadrant', 'fade_opposed_quadrant', 'quadrant_oi_direction', 'all_judgment', 'fade_judgment'].includes(x.tag))) {
    const run = runSelector(immediate, cfg, s.side);
    const result = strategyResult(run.trades, cfg);
    results.immediate.strategies[s.tag] = {
      label: s.label,
      funnel: { signals: run.signals, trades: run.trades.length, overlap: run.overlap, invalid: run.invalid },
      ...result,
    };
    console.log(`  ${s.tag}: n=${result.full.trades} win=${(result.full.winRate * 100).toFixed(1)}%`
      + ` avgR=${result.full.avgR} totalR=${result.full.totalR} DD=${result.full.maxDdR}R t=${result.full.tStat}`);
  }
  console.table(Object.entries(results.immediate.strategies).map(([tag, v]) => ({
    tag,
    n: v.full.trades,
    win: v.full.winRate,
    avgR: v.full.avgR,
    totalR: v.full.totalR,
    dd: v.full.maxDdR,
    t: v.full.tStat,
    trainR: v.periods.find((p) => p.label === 'train-45d').avgR,
    testR: v.periods.find((p) => p.label === 'test-46d').avgR,
    w1R: v.windows[0].avgR,
    w2R: v.windows[1].avgR,
    w3R: v.windows[2].avgR,
  })));

  results.confidenceBuckets = confidenceBuckets(decisions, cfg);
  console.log('\n=== 置信度分组（延续 / 反转） ===');
  console.table(Object.entries(results.confidenceBuckets).map(([label, v]) => ({
    bucket: label,
    decisions: v.decisions,
    contN: v.continuation,
    contWin: v.continuationTrades.winRate,
    contAvgR: v.continuationTrades.avgR,
    revN: v.reversal,
    revWin: v.reversalTrades.winRate,
    revAvgR: v.reversalTrades.avgR,
  })));

  // 同口径对比：原来的 OI 方向策略（事件当根收盘入场，T2/T3）。
  results.baselineS1 = {
    label: 'S1 OI 方向（事件当根，T2/T3）',
    ...strategyResult(runStrategy(events, loads, {
      side: (e) => (e.oiSide === 'up' ? 'long' : 'short'),
      filter: (e) => (e.tier === 'T2' || e.tier === 'T3') && (e.oiSide === 'up' || e.oiSide === 'down'),
      stopAtr: cfg.stopAtr,
      rr: cfg.rr,
      holdBars: cfg.holdBars,
      cost: cfg.cost,
    }).map((t) => ({ ...t, judgmentType: 'baseline', quadrant: 'baseline' })), cfg),
    note: '入场时点与判定策略不同，仅作同期参照',
  };

  results.delaySensitivity = delaySensitivity(events, loads, cfg);
  console.log('\n=== 确认延迟敏感性（分钟） ===');
  console.table(Object.entries(results.delaySensitivity).map(([delay, v]) => ({
    delayMin: Number(delay) * 5,
    contN: v.continuation.trades,
    contWin: v.continuation.winRate,
    contAvgR: v.continuation.avgR,
    revN: v.reversal.trades,
    revWin: v.reversal.winRate,
    revAvgR: v.reversal.avgR,
  })));

  // 成本敏感性：只对固定策略 all_judgment / cont_all 做诊断。
  results.costSensitivity = {};
  for (const cost of [0.0012, 0.0024, 0.004]) {
    const c = { ...cfg, cost };
    const cont = runSelector(decisions, c, (d) => (d.judgment.type === 'continuation'
      ? sideOf(d.judgment.direction) : null));
    const all = runSelector(decisions, c, (d) => (d.judgment.type === 'continuation' || d.judgment.type === 'reversal'
      ? sideOf(d.judgment.direction) : null));
    results.costSensitivity[cost] = {
      cont: summarize(cont.trades, `cont@${cost}`),
      all: summarize(all.trades, `all@${cost}`),
    };
  }
  console.log('\n=== 成本敏感性 ===');
  console.table(Object.entries(results.costSensitivity).map(([cost, v]) => ({
    cost: `${Number(cost) * 100}%`,
    contN: v.cont.trades,
    contAvgR: v.cont.avgR,
    allN: v.all.trades,
    allAvgR: v.all.avgR,
  })));

  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'judgment-strategy.json'), JSON.stringify(results, null, 2));
  console.log(`\nwrote ${path.join(OUT, 'judgment-strategy.json')}`);
}

if (require.main === module) main();

module.exports = {
  DEFAULTS,
  buildDecision,
  simulate,
  runSelector,
  SELECTORS,
  buildTrendCache,
  trendFromCache,
};
