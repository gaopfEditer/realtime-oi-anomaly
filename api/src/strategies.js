'use strict';

const fs = require('fs');
const path = require('path');
const { getHistory, computeFeatures } = require('./research');

const PAYLOAD_TTL_MS = 30 * 60 * 1000;
const COST_PER_SIDE = 0.0005;
const DEFAULT_STOP_ATR = 1.5;
const DEFAULT_TARGET_R = 2;
const DEFAULT_MAX_BARS = 10;
const MIN_START = 60;

const UNIVERSE = [
  { key: 'BTC', name: '比特币', cls: '主流加密' },
  { key: 'ETH', name: '以太坊', cls: '主流加密' },
  { key: 'QQQ', name: '纳指100', cls: '美股指数' },
  { key: 'SPY', name: '标普500', cls: '美股指数' },
  { key: 'GLD', name: '黄金ETF', cls: '贵金属' },
  { key: 'TLT', name: '长债ETF', cls: '债券' },
  { key: 'IWM', name: '罗素2000', cls: '美股指数' },
  { key: 'SMH', name: '半导体ETF', cls: '行业龙头' },
  { key: 'HYG', name: '高收益债', cls: '信用' },
];

const UNIVERSE_MAP = new Map(UNIVERSE.map((a) => [a.key, a]));

const ADAPTER_MATRIX = {
  columns: ['BTC/ETH', 'QQQ/SPY', 'NVDA/TSLA', '黄金/白银', '原油/铜', '外汇/债券'],
  rows: [
    { category: '趋势跟随', levels: ['优先', '优先', '优先', '优先', '优先', '优先'] },
    { category: '区间突破', levels: ['优先', '优先', '优先', '优先', '优先', '适合'] },
    { category: '突破回踩', levels: ['优先', '优先', '优先', '适合', '适合', '适合'] },
    { category: '极端反转', levels: ['优先', '适合', '优先', '优先', '适合', '适合'] },
    { category: '流动性陷阱', levels: ['优先', '适合', '适合', '适合', '适合', '条件'] },
    { category: '量价背离', levels: ['优先', '优先', '优先', '优先', '优先', '适合'] },
    { category: '缺口开盘', levels: ['条件', '优先', '优先', '条件', '条件', '条件'] },
    { category: '相对强弱', levels: ['优先', '优先', '优先', '适合', '适合', '适合'] },
    { category: 'OI/资金结构', levels: ['优先', '期权', '期权', '期货', '期货', '期货'] },
    { category: '跨资产联动', levels: ['优先', '优先', '优先', '优先', '适合', '优先'] },
    { category: '波动率扩张', levels: ['优先', '优先', '优先', '优先', '优先', '适合'] },
    { category: '事件驱动', levels: ['适合', '优先', '优先', '优先', '优先', '优先'] },
  ],
};

const STRATEGY_DEFS = [
  {
    id: 's01',
    name: '多周期趋势共振',
    category: '趋势跟随',
    desc: '日线趋势方向 + 短周期动量的简单共振：均线多头排列、当日顺势推进且量能不弱。仅在趋势状态下评估。',
    direction: '双向',
    assets: ['BTC', 'ETH', 'QQQ', 'SPY', 'GLD', 'SMH', 'IWM'],
    regimes: ['trend_up', 'trend_down'],
    entry: [
      'EMA20 高于 EMA50 且 EMA20 上行，收盘在 EMA20 上方（做多）；反向为做空',
      '当日涨跌幅方向与趋势一致，成交量不低于 20 日均量',
      'ATR 分位不在极端区间（< P90）',
    ],
    exit: ['止损 1.5 ATR', '目标 2R', '最长持有 10 根日线，到期收盘退出'],
    invalidation: ['EMA20/EMA50 关系反转', 'ATR 进入极端分位后重新评估'],
    signal: (x, i) => {
      const f = x.f[i];
      if (!f) return null;
      const st = x.state[i];
      if (!st) return null;
      const volOk = f.volRatio == null || f.volRatio >= 1;
      const atrOk = f.atrPctile == null || f.atrPctile < 0.9;
      if (st.trend === 'up' && f.ret1 > 0 && volOk && atrOk) return 'long';
      if (st.trend === 'down' && f.ret1 < 0 && volOk && atrOk) return 'short';
      return null;
    },
  },
  {
    id: 's02',
    name: '极端涨跌反转',
    category: '极端反转',
    desc: '单日涨跌进入近两年极端分位，同时 RSI 过热/超卖且放量，等收盘结构转弱（或转强）后反向。只在极端状态评估。',
    direction: '双向',
    assets: ['BTC', 'ETH', 'QQQ', 'SPY', 'SMH', 'GLD', 'IWM'],
    regimes: ['extreme'],
    entry: [
      '做空：单日涨幅 ≥ 近 500 日 P95，RSI14 ≥ 70，收盘位于当日区间下半部，量比 ≥ 1.2',
      '做多：单日跌幅 ≤ P5，RSI14 ≤ 30，收盘位于当日区间上半部，量比 ≥ 1.2',
      '极端日不直接反手，先等收盘结构确认',
    ],
    exit: ['止损 1.5 ATR', '目标 2R', '最长持有 10 根日线'],
    invalidation: ['强趋势中超买/超卖可持续，连续极端日需放弃抄底摸顶'],
    signal: (x, i) => {
      const f = x.f[i];
      if (!f || f.ret1Rank == null || f.rsi == null) return null;
      const rng = x.h[i] - x.l[i];
      if (!(rng > 0)) return null;
      const closePos = (x.c[i] - x.l[i]) / rng;
      const volOk = (f.volRatio ?? 0) >= 1.2;
      if (f.ret1Rank >= 0.95 && f.rsi >= 70 && closePos <= 0.5 && volOk) return 'short';
      if (f.ret1Rank <= 0.05 && f.rsi <= 30 && closePos >= 0.5 && volOk) return 'long';
      return null;
    },
  },
  {
    id: 's03',
    name: '波动率压缩突破',
    category: '波动率扩张',
    desc: '前一日仍处于波动压缩（ATR 或布林带宽度低分位），当日放量突破 20 日区间。压缩与突破分开判断，避免把普通突破当成压缩突破。',
    direction: '双向',
    assets: ['BTC', 'ETH', 'QQQ', 'SMH', 'GLD', 'IWM'],
    regimes: ['compression'],
    regimeLag: 1,
    entry: [
      't-1 日 ATR 分位 ≤ P25 或布林带宽度分位 ≤ P25',
      't 日收盘突破前 20 日高点（做多）/ 跌破前 20 日低点（做空）',
      '突破日量比 ≥ 1.5',
    ],
    exit: ['止损 1.5 ATR', '目标 2R', '最长持有 10 根日线'],
    invalidation: ['突破后 3 根内收回区间视为失败'],
    signal: (x, i) => {
      const f = x.f[i];
      const prev = x.state[i - 1];
      if (!f || !prev) return null;
      const compressed = prev.active.includes('compression');
      if (!compressed) return null;
      const volOk = (f.volRatio ?? 0) >= 1.5;
      if (!volOk) return null;
      if (f.maxHigh20Prev != null && x.c[i] > f.maxHigh20Prev) return 'long';
      if (x.low20Prev[i] != null && x.c[i] < x.low20Prev[i]) return 'short';
      return null;
    },
  },
  {
    id: 's04',
    name: '突破回踩确认',
    category: '突破回踩',
    desc: '近 8 根内出现收盘突破 20 日区间，随后回踩突破位不破、缩量收回，顺势入场。追突破改为等回踩。',
    direction: '双向',
    assets: ['BTC', 'ETH', 'QQQ', 'SPY', 'SMH', 'GLD'],
    regimes: ['trend_up', 'trend_down'],
    entry: [
      '近 8 根内存在收盘突破 20 日高点（或跌破低点）的 K 线',
      '当日最低触及突破位 ±0.3% 区域但收盘仍在其上方（做多）；做空反向',
      '回踩日量比低于 1.4，且收盘方向与突破方向一致',
    ],
    exit: ['止损 1.5 ATR', '目标 2R', '最长持有 10 根日线'],
    invalidation: ['收盘重新跌回突破位下方（做多）'],
    signal: (x, i) => {
      const f = x.f[i];
      if (!f) return null;
      const volOk = (f.volRatio ?? 0) < 1.4;
      if (!volOk) return null;
      for (let k = i - 1; k >= i - 8 && k > 0; k -= 1) {
        const g = x.f[k];
        if (!g) continue;
        if (g.maxHigh20Prev != null && x.c[k] > g.maxHigh20Prev) {
          const level = g.maxHigh20Prev;
          if (x.l[i] <= level * 1.003 && x.c[i] > level && x.c[i] > x.o[i]) return 'long';
          break;
        }
        if (x.low20Prev[k] != null && x.c[k] < x.low20Prev[k]) {
          const level = x.low20Prev[k];
          if (x.h[i] >= level * 0.997 && x.c[i] < level && x.c[i] < x.o[i]) return 'short';
          break;
        }
      }
      return null;
    },
  },
  {
    id: 's05',
    name: '假突破反转',
    category: '流动性陷阱',
    desc: '盘中扫过 20 日高点/低点，但收盘重新回到区间内，伴随放量，视为流动性扫单后的反转候选。',
    direction: '双向',
    assets: ['BTC', 'ETH', 'QQQ', 'SPY', 'GLD', 'IWM'],
    regimes: ['range', 'compression'],
    entry: [
      '做空：最高价突破前 20 日高点，收盘跌回其下方，收盘为阴线，量比 ≥ 1.5',
      '做多：最低价跌破前 20 日低点，收盘收回其上方，收盘为阳线，量比 ≥ 1.5',
    ],
    exit: ['止损 1.5 ATR', '目标 2R', '最长持有 10 根日线'],
    invalidation: ['次日重新站上（或跌破）被扫价位'],
    signal: (x, i) => {
      const f = x.f[i];
      if (!f) return null;
      const volOk = (f.volRatio ?? 0) >= 1.5;
      if (!volOk) return null;
      if (f.maxHigh20Prev != null && x.h[i] > f.maxHigh20Prev && x.c[i] < f.maxHigh20Prev && x.c[i] < x.o[i]) return 'short';
      if (x.low20Prev[i] != null && x.l[i] < x.low20Prev[i] && x.c[i] > x.low20Prev[i] && x.c[i] > x.o[i]) return 'long';
      return null;
    },
  },
  {
    id: 's06',
    name: 'OI 四象限与清算反转',
    category: '持仓与杠杆',
    desc: '价格变化 × OI 变化四象限 + 资金费率/清算，判断延续还是去杠杆反转。当前历史数据源不含 OI，模板以既有 5m 事件级回测结果作为证据展示。',
    direction: '双向',
    assets: ['BTC', 'ETH', 'SOL'],
    regimes: ['extreme', 'trend_up', 'trend_down'],
    blocked: true,
    entry: [
      '上涨 + OI 上升：趋势延续或杠杆拥挤，结合资金费率分位判断',
      '上涨 + OI 下降：空头回补，关注是否接近尾声',
      '下跌 + OI 上升：空头扩张或套保增加',
      '下跌 + OI 下降：多头去杠杆，观察是否出现承接',
    ],
    exit: ['沿用事件级回测的 5m 规则；日线版本待 OI 历史数据接入'],
    invalidation: ['OI 与价格同步回落且无承接，说明去杠杆后仍缺买盘'],
  },
  {
    id: 's07',
    name: '量价异常与吸收',
    category: '量价背离',
    desc: '放量但价格无法推进（长上影/长下影、区间内滞涨），视为供给/需求吸收，反向寻找回归。',
    direction: '双向',
    assets: ['BTC', 'QQQ', 'SPY', 'SMH', 'GLD', 'IWM'],
    regimes: ['range', 'extreme'],
    entry: [
      '量比 ≥ 1.8',
      '做空：价格位于 60 日区间上部（≥ P65），上影占振幅 ≥ 55%，阴线',
      '做多：价格位于 60 日区间下部（≤ P35），下影占振幅 ≥ 55%，阳线',
    ],
    exit: ['止损 1.5 ATR', '目标 2R', '最长持有 10 根日线'],
    invalidation: ['放量后继续同向扩张，吸收判断失效'],
    signal: (x, i) => {
      const f = x.f[i];
      if (!f || f.rangePos60 == null) return null;
      if ((f.volRatio ?? 0) < 1.8) return null;
      const rng = x.h[i] - x.l[i];
      if (!(rng > 0)) return null;
      const upperWick = (x.h[i] - x.c[i]) / rng;
      const lowerWick = (x.c[i] - x.l[i]) / rng;
      if (f.rangePos60 >= 0.65 && upperWick >= 0.55 && x.c[i] < x.o[i]) return 'short';
      if (f.rangePos60 <= 0.35 && lowerWick >= 0.55 && x.c[i] > x.o[i]) return 'long';
      return null;
    },
  },
  {
    id: 's08',
    name: '相对强弱与板块轮动',
    category: '相对强弱',
    desc: '用两个资产的比值趋势判断领涨/领跌：SMH/QQQ、IWM/SPY、ETH/BTC。只交易相对强势的一侧。',
    direction: '双向',
    assets: ['SMH', 'IWM', 'ETH'],
    regimes: ['trend_up', 'trend_down'],
    pairs: { SMH: 'QQQ', IWM: 'SPY', ETH: 'BTC' },
    entry: [
      '比值位于其 20 日均值上方且 5 日比值为正，标的价格在 EMA20 上方、5 日收益为正（做多）',
      '反向做空；只做多强侧 / 做空弱侧，不交易基准资产',
    ],
    exit: ['止损 1.5 ATR', '目标 2R', '最长持有 10 根日线'],
    invalidation: ['比值重新跌破/站上均值，相对强弱逻辑失效'],
    signal: (x, i, unit) => {
      const f = x.f[i];
      const r = unit.ratio;
      if (!f || !r) return null;
      const ratio = r.ratio[i];
      const ma = r.ma20[i];
      const ret5 = r.ret5[i];
      if (ratio == null || ma == null || ret5 == null) return null;
      if (ratio > ma && ret5 > 0.005 && x.c[i] > x.ema20[i] && (f.ret5 ?? 0) > 0.005) return 'long';
      if (ratio < ma && ret5 < -0.005 && x.c[i] < x.ema20[i] && (f.ret5 ?? 0) < -0.005) return 'short';
      return null;
    },
  },
  {
    id: 's09',
    name: 'BTC / QQQ 跨市场联动',
    category: '跨资产联动',
    desc: 'QQQ 先行走强/走弱而 BTC 尚未跟上时，交易 BTC 的补涨/补跌。只交易 BTC，QQQ 作为领先信号。',
    direction: '双向',
    assets: ['BTC'],
    regimes: ['trend_up', 'trend_down'],
    entry: [
      '做多：QQQ 5 日收益 > 1% 且在 EMA20 上方，BTC 5 日弱于 QQQ 但收盘仍在 EMA20 上方、当日上涨',
      '做空：QQQ 5 日收益 < -1% 且在 EMA20 下方，BTC 5 日强于 QQQ 但收盘在 EMA20 下方、当日下跌',
    ],
    exit: ['止损 1.5 ATR', '目标 2R', '最长持有 10 根日线'],
    invalidation: ['BTC 与 QQQ 同步后不再补涨/补跌，或相关性明显下降'],
    signal: (x, i, unit) => {
      const f = x.f[i];
      const q = unit.qqqMap ? unit.qqqMap.get(x.rows[i].date) : null;
      if (!f || !q || q.ret5 == null || q.ema20 == null) return null;
      if (q.ret5 > 0.01 && q.close > q.ema20 && (f.ret5 ?? 0) < q.ret5 && x.c[i] > x.ema20[i] && f.ret1 > 0) return 'long';
      if (q.ret5 < -0.01 && q.close < q.ema20 && (f.ret5 ?? 0) > q.ret5 && x.c[i] < x.ema20[i] && f.ret1 < 0) return 'short';
      return null;
    },
  },
  {
    id: 's10',
    name: '美股缺口与开盘区间',
    category: '缺口与开盘',
    desc: '美股 ETF 跳空开盘后做缺口回补：以开盘价入场、前收盘为目标、1 ATR 为止损，最多 2 根日线。仅日线，盘前与开盘区间待接入分钟数据。',
    direction: '双向',
    assets: ['QQQ', 'SPY', 'SMH', 'IWM'],
    kind: 'gap',
    regimes: [],
    gapATR: 0.75,
    entry: [
      '跳空幅度 ≥ 0.75 ATR：高开做空、低开做多（缺口回补）',
      '开盘价入场，前一日收盘价为止盈参考',
    ],
    exit: ['止损 1 ATR（自开盘价）', '目标为前收盘价', '最多持有 2 根日线'],
    invalidation: ['缺口后继续同向扩张，回补失败'],
  },
];

const DEF_MAP = new Map(STRATEGY_DEFS.map((d) => [d.id, d]));

let payloadCache = { at: 0, payload: null };

function mean(values) {
  const nums = values.filter((v) => Number.isFinite(v));
  if (!nums.length) return null;
  return nums.reduce((s, v) => s + v, 0) / nums.length;
}

function pctRankAt(series, i, lookback, value) {
  if (!Number.isFinite(value)) return null;
  let count = 0;
  let below = 0;
  const start = Math.max(0, i - lookback + 1);
  for (let j = start; j <= i; j += 1) {
    const v = series[j];
    if (!Number.isFinite(v)) continue;
    count += 1;
    if (v <= value) below += 1;
  }
  return count >= 80 ? below / count : null;
}

function emaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  const k = 2 / (period + 1);
  let prev = null;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (!Number.isFinite(v)) {
      out[i] = prev;
      continue;
    }
    prev = prev == null ? v : v * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function marketStateAt(x, i) {
  const f = x.f[i];
  if (!f) return null;
  const active = [];
  let trend = null;
  if (x.ema20[i] != null && x.ema50[i] != null && x.ema20[i - 5] != null) {
    if (x.ema20[i] > x.ema50[i] && x.c[i] > x.ema20[i] && x.ema20[i] > x.ema20[i - 5]) trend = 'up';
    else if (x.ema20[i] < x.ema50[i] && x.c[i] < x.ema20[i] && x.ema20[i] < x.ema20[i - 5]) trend = 'down';
  }
  active.push(trend === 'up' ? 'trend_up' : trend === 'down' ? 'trend_down' : 'range');
  const extreme = (f.atrPctile != null && f.atrPctile >= 0.95)
    || (f.ret1Rank != null && (f.ret1Rank >= 0.95 || f.ret1Rank <= 0.05))
    || (f.rsi != null && (f.rsi >= 75 || f.rsi <= 25));
  if (extreme) active.push('extreme');
  const compressed = (f.atrPctile != null && f.atrPctile <= 0.25)
    || (x.bbPct[i] != null && x.bbPct[i] <= 0.25);
  if (compressed) active.push('compression');
  let label = 'range';
  if (extreme) label = 'extreme';
  else if (trend) label = `trend_${trend}`;
  else if (compressed) label = 'compression';
  return { active, label, trend };
}

function buildContext(rows, symbol) {
  const n = rows.length;
  const f = computeFeatures(rows);
  const c = rows.map((r) => r.c);
  const o = rows.map((r) => (r.o != null ? r.o : r.c));
  const h = rows.map((r) => (r.h != null ? r.h : r.c));
  const l = rows.map((r) => (r.l != null ? r.l : r.c));
  const atrAbs = new Array(n).fill(null);
  for (let i = 0; i < n; i += 1) {
    if (f[i] && f[i].atrPct != null) atrAbs[i] = (f[i].atrPct / 100) * f[i].close;
  }
  const ema20 = emaSeries(c, 20);
  const ema50 = emaSeries(c, 50);
  const low20Prev = new Array(n).fill(null);
  const bbW = new Array(n).fill(null);
  for (let i = 20; i < n; i += 1) {
    let lo = Infinity;
    for (let j = i - 20; j < i; j += 1) lo = Math.min(lo, l[j]);
    low20Prev[i] = Number.isFinite(lo) ? lo : null;
    if (i >= 19) {
      let s = 0;
      for (let j = i - 19; j <= i; j += 1) s += c[j];
      const mu = s / 20;
      let sq = 0;
      for (let j = i - 19; j <= i; j += 1) sq += (c[j] - mu) ** 2;
      const sd = Math.sqrt(sq / 20);
      bbW[i] = mu > 0 ? (4 * sd / mu) * 100 : null;
    }
  }
  const bbPct = new Array(n).fill(null);
  for (let i = 19; i < n; i += 1) bbPct[i] = pctRankAt(bbW, i, 120, bbW[i]);
  const state = new Array(n).fill(null);
  const x = { symbol, rows, c, o, h, l, f, ema20, ema50, atrAbs, low20Prev, bbPct, state };
  for (let i = 0; i < n; i += 1) state[i] = marketStateAt(x, i);
  return x;
}

function buildRatio(baseCtx, refRows) {
  const map = new Map();
  for (const r of refRows) map.set(r.date, r.c);
  const n = baseCtx.rows.length;
  const ratio = new Array(n).fill(null);
  for (let i = 0; i < n; i += 1) {
    const b = map.get(baseCtx.rows[i].date);
    if (b != null && b > 0) ratio[i] = baseCtx.c[i] / b;
  }
  const ma20 = new Array(n).fill(null);
  for (let i = 19; i < n; i += 1) {
    let s = 0;
    let k = 0;
    for (let j = i - 19; j <= i; j += 1) {
      if (ratio[j] != null) { s += ratio[j]; k += 1; }
    }
    if (k >= 15) ma20[i] = s / k;
  }
  const ret5 = new Array(n).fill(null);
  for (let i = 5; i < n; i += 1) {
    if (ratio[i] != null && ratio[i - 5] != null) ret5[i] = ratio[i] / ratio[i - 5] - 1;
  }
  return { ratio, ma20, ret5 };
}

function summarizeTrades(trades) {
  const n = trades.length;
  if (!n) {
    return {
      trades: 0, win: null, expR: null, pf: null, avgWinR: null, avgLossR: null,
      maxDDR: null, mfeR: null, maeR: null, sharpe: null, sortino: null,
      maxConsecLoss: null, tradesPerMonth: null,
    };
  }
  const wins = trades.filter((t) => t.R > 0);
  const losses = trades.filter((t) => t.R <= 0);
  const grossWin = wins.reduce((s, t) => s + t.R, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.R, 0));
  const rs = trades.map((t) => t.R);
  const mu = rs.reduce((s, v) => s + v, 0) / n;
  const sd = Math.sqrt(rs.reduce((s, v) => s + (v - mu) ** 2, 0) / n);
  const sorted = trades.slice().sort((a, b) => (a.entryDate < b.entryDate ? -1 : 1));
  let cum = 0;
  let peak = 0;
  let maxDd = 0;
  for (const t of sorted) {
    cum += t.R;
    peak = Math.max(peak, cum);
    maxDd = Math.min(maxDd, cum - peak);
  }
  let consec = 0;
  let maxConsec = 0;
  for (const t of sorted) {
    if (t.R <= 0) { consec += 1; maxConsec = Math.max(maxConsec, consec); }
    else consec = 0;
  }
  const downside = rs.filter((v) => v < 0);
  const downDev = downside.length
    ? Math.sqrt(downside.reduce((s, v) => s + v * v, 0) / downside.length)
    : 0;
  const spanMs = Math.max(1, Date.parse(sorted[n - 1].entryDate) - Date.parse(sorted[0].entryDate));
  const months = Math.max(1, spanMs / (86400000 * 30.44));
  return {
    trades: n,
    win: wins.length / n,
    expR: mu,
    pf: grossLoss > 0 ? grossWin / grossLoss : null,
    avgWinR: wins.length ? grossWin / wins.length : null,
    avgLossR: losses.length ? -(grossLoss / losses.length) : null,
    maxDDR: maxDd,
    mfeR: mean(trades.map((t) => t.mfeR)),
    maeR: mean(trades.map((t) => t.maeR)),
    sharpe: sd > 0 ? mu / sd : null,
    sortino: downDev > 0 ? mu / downDev : null,
    maxConsecLoss: maxConsec,
    tradesPerMonth: n / months,
  };
}

function splitStats(trades, last90Cutoff) {
  const sorted = trades.slice().sort((a, b) => (a.entryDate < b.entryDate ? -1 : 1));
  const n = sorted.length;
  const cut = Math.floor(n * 0.7);
  const train = sorted.slice(0, cut);
  const test = sorted.slice(cut);
  const recent = last90Cutoff ? sorted.filter((t) => t.entryDate >= last90Cutoff) : [];
  return {
    trainExpR: summarizeTrades(train).expR,
    testExpR: summarizeTrades(test).expR,
    testWin: summarizeTrades(test).win,
    testTrades: test.length,
    recent90Trades: recent.length,
    recent90ExpR: summarizeTrades(recent).expR,
  };
}

function makeTrade(unit, entryIdx, exitIdx, dir, entry, exit, stopDist, reason) {
  const effEntry = dir === 'long' ? entry * (1 + COST_PER_SIDE) : entry * (1 - COST_PER_SIDE);
  const effExit = dir === 'long' ? exit * (1 - COST_PER_SIDE) : exit * (1 + COST_PER_SIDE);
  const R = dir === 'long' ? (effExit - effEntry) / stopDist : (effEntry - effExit) / stopDist;
  const x = unit.ctx;
  let mfeR = -Infinity;
  let maeR = Infinity;
  for (let j = entryIdx; j <= exitIdx; j += 1) {
    const hi = x.h[j];
    const lo = x.l[j];
    const fav = dir === 'long' ? (hi - effEntry) / stopDist : (effEntry - lo) / stopDist;
    const adv = dir === 'long' ? (lo - effEntry) / stopDist : (effEntry - hi) / stopDist;
    mfeR = Math.max(mfeR, fav);
    maeR = Math.min(maeR, adv);
  }
  return {
    symbol: unit.symbol,
    strategyId: unit.strategyId,
    dir,
    entryDate: x.rows[entryIdx].date,
    exitDate: x.rows[exitIdx].date,
    entryIdx,
    exitIdx,
    R,
    reason,
    state: x.state[entryIdx] ? x.state[entryIdx].label : null,
    mfeR: Number.isFinite(mfeR) ? mfeR : null,
    maeR: Number.isFinite(maeR) ? maeR : null,
  };
}

function runTrendTrades(unit, opts) {
  const x = unit.ctx;
  const n = x.rows.length;
  const trades = [];
  let i = MIN_START;
  while (i < n - 1) {
    const dir = unit.signal(x, i, unit);
    if (!dir) { i += 1; continue; }
    const entryIdx = i + 1;
    const entry = x.o[entryIdx];
    const atr = x.atrAbs[i] != null ? x.atrAbs[i] : x.atrAbs[i - 1];
    if (!(entry > 0) || !(atr > 0)) { i += 1; continue; }
    const stopDist = DEFAULT_STOP_ATR * atr;
    const stop = dir === 'long' ? entry - stopDist : entry + stopDist;
    const target = dir === 'long' ? entry + DEFAULT_TARGET_R * stopDist : entry - DEFAULT_TARGET_R * stopDist;
    const maxIdx = Math.min(entryIdx + DEFAULT_MAX_BARS - 1, n - 1);
    let exit = null;
    let exitIdx = null;
    let reason = null;
    for (let j = entryIdx; j <= maxIdx; j += 1) {
      const hitStop = dir === 'long' ? x.l[j] <= stop : x.h[j] >= stop;
      const hitTarget = dir === 'long' ? x.h[j] >= target : x.l[j] <= target;
      if (hitStop) { exit = stop; exitIdx = j; reason = 'stop'; break; }
      if (hitTarget) { exit = target; exitIdx = j; reason = 'target'; break; }
    }
    if (exit == null) { exitIdx = maxIdx; exit = x.c[maxIdx]; reason = 'time'; }
    const lag = opts.regimeLag || 0;
    const st = x.state[Math.max(0, i - lag)];
    const regimeOk = !opts.regimes.length ? true : Boolean(st && opts.regimes.some((r) => st.active.includes(r)));
    const trade = makeTrade(unit, entryIdx, exitIdx, dir, entry, exit, stopDist, reason);
    trade.regimeOk = regimeOk;
    trades.push(trade);
    i = exitIdx + 1;
  }
  return trades;
}

function runGapTrades(unit, opts) {
  const x = unit.ctx;
  const n = x.rows.length;
  const trades = [];
  let i = MIN_START;
  while (i < n - 2) {
    const prevClose = x.c[i - 1];
    const atr = x.atrAbs[i - 1];
    if (!(prevClose > 0) || !(atr > 0)) { i += 1; continue; }
    const gap = x.o[i] / prevClose - 1;
    const gapATR = gap / (atr / prevClose);
    let dir = null;
    if (gapATR >= opts.gapATR) dir = 'short';
    else if (gapATR <= -opts.gapATR) dir = 'long';
    if (!dir) { i += 1; continue; }
    const entry = x.o[i];
    const stopDist = 1 * atr;
    const stop = dir === 'short' ? entry + stopDist : entry - stopDist;
    const target = prevClose;
    const maxIdx = Math.min(i + 1, n - 1);
    let exit = null;
    let exitIdx = null;
    let reason = null;
    for (let j = i; j <= maxIdx; j += 1) {
      const hitStop = dir === 'short' ? x.h[j] >= stop : x.l[j] <= stop;
      const hitTarget = dir === 'short' ? x.l[j] <= target : x.h[j] >= target;
      if (hitStop) { exit = stop; exitIdx = j; reason = 'stop'; break; }
      if (hitTarget) { exit = target; exitIdx = j; reason = 'target'; break; }
    }
    if (exit == null) { exitIdx = maxIdx; exit = x.c[maxIdx]; reason = 'time'; }
    const trade = makeTrade(unit, i, exitIdx, dir, entry, exit, stopDist, reason);
    trade.regimeOk = true;
    trade.gapATR = gapATR;
    trades.push(trade);
    i = exitIdx + 1;
  }
  return trades;
}

function buildUnits(history, ctxs) {
  const units = [];
  for (const def of STRATEGY_DEFS) {
    if (def.blocked) continue;
    if (def.id === 's08') {
      for (const [target, base] of Object.entries(def.pairs)) {
        const ctx = ctxs[target];
        const ref = history.series[base];
        if (!ctx || !ref) continue;
        const ratio = buildRatio(ctx, ref);
        units.push({
          strategyId: def.id, symbol: target, baseSymbol: base, ctx, ratio, signal: def.signal,
        });
      }
      continue;
    }
    if (def.id === 's09') {
      const ctx = ctxs.BTC;
      const qqq = ctxs.QQQ;
      if (!ctx) continue;
      const qqqMap = new Map();
      if (qqq) {
        for (let i = 0; i < qqq.rows.length; i += 1) {
          qqqMap.set(qqq.rows[i].date, { ret5: qqq.f[i] ? qqq.f[i].ret5 : null, close: qqq.c[i], ema20: qqq.ema20[i] });
        }
      }
      units.push({ strategyId: def.id, symbol: 'BTC', ctx, signal: def.signal, qqqMap });
      continue;
    }
    for (const symbol of def.assets) {
      const ctx = ctxs[symbol];
      if (!ctx) continue;
      units.push({ strategyId: def.id, symbol, ctx, signal: def.signal });
    }
  }
  return units;
}

function classifyStatus(stats) {
  const f = stats.filtered;
  if (!f || f.trades < 30) return { key: 'thin', label: '样本不足' };
  if (stats.test.testExpR != null && stats.test.testExpR <= 0) return { key: 'weak', label: '样本外无优势' };
  if (stats.recent90 && stats.recent90.trades >= 8 && stats.recent90.expR != null && stats.recent90.expR < 0) {
    return { key: 'decay', label: '近期衰减' };
  }
  return { key: 'ok', label: '历史正优势' };
}

function loadOiEvidence() {
  try {
    const file = path.join(__dirname, '..', '..', 'backtest-results', 'judgment', 'judgment-strategy.json');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const q = raw.immediate && raw.immediate.strategies && raw.immediate.strategies.quadrant_oi_direction;
    const fade = raw.immediate && raw.immediate.strategies && raw.immediate.strategies.fade_opposed_quadrant;
    const all = raw.immediate && raw.immediate.strategies && raw.immediate.strategies.all_judgment;
    const pick = (s) => (s ? {
      trades: s.full ? s.full.trades : null,
      winRate: s.full ? s.full.winRate : null,
      avgR: s.full ? s.full.avgR : null,
      pf: s.full ? (s.full.profitFactor != null ? s.full.profitFactor : s.full.pf) : null,
      maxDdR: s.full ? s.full.maxDdR : null,
    } : null);
    return { quadrant: pick(q), fade: pick(fade), allJudgment: pick(all) };
  } catch (_err) {
    return null;
  }
}

function round(v, d = 4) {
  if (v == null || !Number.isFinite(v)) return null;
  const p = 10 ** d;
  return Math.round(v * p) / p;
}

async function buildStrategyPayload(force) {
  const now = Date.now();
  if (!force && payloadCache.payload && now - payloadCache.at < PAYLOAD_TTL_MS) return payloadCache.payload;
  const history = await getHistory(false);
  const keys = Object.keys(history.series || {});
  if (keys.length < 3) {
    return { available: false, error: '历史行情不足，至少需要 3 个资产', warnings: history.warnings || [] };
  }
  const ctxs = {};
  for (const asset of UNIVERSE) {
    const rows = history.series[asset.key];
    if (rows && rows.length >= 300) ctxs[asset.key] = buildContext(rows, asset.key);
  }
  const availableCtx = Object.keys(ctxs);
  if (availableCtx.length < 3) {
    return { available: false, error: '可用日线资产不足 3 个', warnings: history.warnings || [] };
  }
  const to = availableCtx
    .map((k) => ctxs[k].rows[ctxs[k].rows.length - 1].date)
    .sort()
    .pop();
  const last90 = new Date(`${to}T00:00:00Z`);
  last90.setUTCDate(last90.getUTCDate() - 90);
  const last90Cutoff = last90.toISOString().slice(0, 10);

  const units = buildUnits(history, ctxs);
  const byStrategy = new Map();
  for (const unit of units) {
    if (!byStrategy.has(unit.strategyId)) byStrategy.set(unit.strategyId, []);
    byStrategy.get(unit.strategyId).push(unit);
  }

  const oiEvidence = loadOiEvidence();
  const strategies = [];
  const allTrades = [];

  for (const def of STRATEGY_DEFS) {
    if (def.blocked) {
      strategies.push({
        id: def.id,
        name: def.name,
        category: def.category,
        desc: def.desc,
        direction: def.direction,
        assets: def.assets,
        timeframes: ['5m（既有回测）'],
        data: 'OHLCV + OI + 清算',
        regimes: def.regimes,
        status: { key: 'external', label: '外部证据（5m）' },
        params: { note: '需要 OI/资金费率/清算历史数据；当前日线库不含' },
        spec: {
          strategy_id: def.id,
          strategy_name: def.name,
          strategy_category: def.category,
          applicable_assets: def.assets,
          applicable_timeframes: ['5m', '1D (待数据)'],
          applicable_market_regimes: def.regimes || [],
          required_data_sources: ['OI', 'funding rate', 'liquidations', 'price'],
          parameters: { note: '需 OI/资金费率/清算历史' },
          backtest_status: 'external_5m_evidence',
          live_status: 'blocked_missing_data',
        },
        entry: def.entry,
        exit: def.exit,
        invalidation: def.invalidation,
        stats: null,
        byAsset: [],
        current: [],
        recent: [],
        evidence: oiEvidence,
      });
      continue;
    }
    const list = byStrategy.get(def.id) || [];
    const trades = [];
    for (const unit of list) {
      const opts = {
        regimes: def.regimes || [],
        regimeLag: def.regimeLag || 0,
        gapATR: def.gapATR || 0,
      };
      const t = def.kind === 'gap' ? runGapTrades(unit, opts) : runTrendTrades(unit, opts);
      trades.push(...t);
    }
    const filtered = trades.filter((t) => t.regimeOk);
    const allSummary = summarizeTrades(trades);
    const filteredSummary = summarizeTrades(filtered);
    const test = splitStats(filtered, last90Cutoff);
    const stats = {
      all: allSummary,
      filtered: filteredSummary,
      test,
      recent90: { trades: test.recent90Trades, expR: test.recent90ExpR },
    };
    const byAsset = [];
    for (const symbol of def.assets) {
      const own = filtered.filter((t) => t.symbol === symbol);
      if (own.length < 5) continue;
      const s = summarizeTrades(own);
      const ts = splitStats(own, last90Cutoff);
      const asset = UNIVERSE_MAP.get(symbol);
      byAsset.push({
        symbol,
        name: asset ? asset.name : symbol,
        trades: s.trades,
        win: round(s.win),
        expR: round(s.expR),
        pf: round(s.pf, 2),
        maxDDR: round(s.maxDDR, 2),
        testExpR: round(ts.testExpR),
        recent90ExpR: round(ts.recent90ExpR),
        recent90Trades: ts.recent90Trades,
      });
    }
    byAsset.sort((a, b) => (b.expR ?? -99) - (a.expR ?? -99));
    const current = [];
    for (const unit of list) {
      if (!unit.signal) continue;
      const i = unit.ctx.rows.length - 1;
      const dir = unit.signal(unit.ctx, i, unit);
      if (!dir) continue;
      const st = unit.ctx.state[i];
      const lag = def.regimeLag || 0;
      const stLag = unit.ctx.state[Math.max(0, i - lag)];
      const regimeOk = !(def.regimes || []).length ? true : Boolean(stLag && def.regimes.some((r) => stLag.active.includes(r)));
      if (!regimeOk) continue;
      const atr = unit.ctx.atrAbs[i];
      const close = unit.ctx.c[i];
      if (!(atr > 0)) continue;
      const stopDist = DEFAULT_STOP_ATR * atr;
      const own = byAsset.find((a) => a.symbol === unit.symbol);
      current.push({
        symbol: unit.symbol,
        name: (UNIVERSE_MAP.get(unit.symbol) || {}).name || unit.symbol,
        direction: dir,
        date: unit.ctx.rows[i].date,
        close: round(close, 2),
        atr: round(atr, 2),
        stop: round(dir === 'long' ? close - stopDist : close + stopDist, 2),
        target: round(dir === 'long' ? close + DEFAULT_TARGET_R * stopDist : close - DEFAULT_TARGET_R * stopDist, 2),
        regime: st ? st.label : null,
        trades: own ? own.trades : 0,
        win: own ? own.win : null,
        expR: own ? own.expR : null,
        testExpR: own ? own.testExpR : null,
      });
    }
    const recent = [];
    if (def.kind !== 'gap') {
      const seenSym = new Set();
      for (const unit of list) {
        if (!unit.signal || seenSym.has(unit.symbol)) continue;
        const last = unit.ctx.rows.length - 1;
        let found = null;
        for (let i = last; i >= Math.max(MIN_START, last - 20); i -= 1) {
          const dir = unit.signal(unit.ctx, i, unit);
          if (!dir) continue;
          const lag = def.regimeLag || 0;
          const stLag = unit.ctx.state[Math.max(0, i - lag)];
          const ok = !(def.regimes || []).length ? true : Boolean(stLag && def.regimes.some((r) => stLag.active.includes(r)));
          if (!ok) continue;
          found = { i, dir };
          break;
        }
        if (!found) continue;
        seenSym.add(unit.symbol);
        const own = byAsset.find((a) => a.symbol === unit.symbol) || null;
        const fireDate = unit.ctx.rows[found.i].date;
        const daysAgo = Math.max(0, Math.round(
          (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${fireDate}T00:00:00Z`)) / 86400000,
        ));
        recent.push({
          symbol: unit.symbol,
          name: (UNIVERSE_MAP.get(unit.symbol) || {}).name || unit.symbol,
          direction: found.dir,
          date: fireDate,
          daysAgo,
          close: round(unit.ctx.c[found.i], 2),
          regime: unit.ctx.state[found.i] ? unit.ctx.state[found.i].label : null,
          trades: own ? own.trades : 0,
          win: own ? own.win : null,
          expR: own ? own.expR : null,
        });
      }
      recent.sort((a, b) => a.daysAgo - b.daysAgo);
    }
    const status = classifyStatus(stats);
    const params = {
      stopATR: def.kind === 'gap' ? 1 : DEFAULT_STOP_ATR,
      targetR: def.targetR != null ? def.targetR : def.kind === 'gap' ? 1 : DEFAULT_TARGET_R,
      maxBars: def.kind === 'gap' ? 2 : DEFAULT_MAX_BARS,
      costPerSideBp: COST_PER_SIDE * 10000,
      gapATR: def.gapATR || null,
      regimeLag: def.regimeLag || 0,
    };
    strategies.push({
      id: def.id,
      name: def.name,
      category: def.category,
      desc: def.desc,
      direction: def.direction,
      assets: def.assets,
      timeframes: ['1D'],
      data: 'OHLCV',
      regimes: def.regimes || [],
      status,
      params,
      spec: {
        strategy_id: def.id,
        strategy_name: def.name,
        strategy_category: def.category,
        applicable_assets: def.assets,
        applicable_timeframes: ['1D'],
        applicable_market_regimes: def.regimes || [],
        required_data_sources: def.kind === 'gap' ? ['daily OHLCV (ETF)'] : ['daily OHLCV'],
        parameters: params,
        backtest_status: stats.filtered.trades ? 'daily_backtested' : 'insufficient_samples',
        live_status: 'research_only',
      },
      entry: def.entry,
      exit: def.exit,
      invalidation: def.invalidation,
      stats,
      byAsset,
      current,
      recent,
    });
    allTrades.push(...filtered);
  }

  const opportunities = [];
  for (const s of strategies) {
    for (const c of s.current) {
      if (s.id === 's10') continue;
      if (c.expR == null || c.expR <= 0 || c.trades < 8) continue;
      opportunities.push({
        strategyId: s.id,
        strategyName: s.name,
        category: s.category,
        ...c,
        score: (c.expR || 0) * Math.min(1.2, Math.sqrt(Math.max(c.trades, 1)) / 5),
      });
    }
  }
  opportunities.sort((a, b) => b.score - a.score);
  const seen = new Set();
  const unique = [];
  for (const o of opportunities) {
    if (seen.has(o.symbol)) continue;
    seen.add(o.symbol);
    unique.push(o);
    if (unique.length >= 8) break;
  }

  const recentSignals = [];
  for (const s of strategies) {
    for (const r of s.recent || []) {
      if (r.daysAgo > 10) continue;
      recentSignals.push({ strategyId: s.id, strategyName: s.name, category: s.category, ...r });
    }
  }
  recentSignals.sort((a, b) => a.daysAgo - b.daysAgo || (b.expR ?? -99) - (a.expR ?? -99));
  const recentTop = recentSignals.slice(0, 10);

  const regimeStates = [];
  for (const asset of UNIVERSE) {
    const x = ctxs[asset.key];
    if (!x) continue;
    const i = x.rows.length - 1;
    const f = x.f[i];
    const st = x.state[i];
    if (!st) continue;
    regimeStates.push({
      symbol: asset.key,
      name: asset.name,
      label: st.label,
      active: st.active,
      ret1: round(f.ret1),
      ret5: round(f.ret5),
      rsi: round(f.rsi, 1),
      atrPct: round(f.atrPct, 2),
      volRatio: round(f.volRatio, 2),
      date: x.rows[i].date,
    });
  }

  const tested = strategies.filter((s) => s.stats).length;
  const positive = strategies.filter((s) => s.stats && s.status.key === 'ok').length;
  const payload = {
    available: true,
    updatedAt: now,
    historyFetchedAt: history.fetchedAt,
    window: {
      from: availableCtx.map((k) => ctxs[k].rows[0].date).sort()[0],
      to,
      bars: availableCtx.reduce((s, k) => s + ctxs[k].rows.length, 0),
    },
    universe: UNIVERSE.filter((a) => ctxs[a.key]).map((a) => ({ ...a, bars: ctxs[a.key].rows.length })),
    regimes: regimeStates,
    matrix: ADAPTER_MATRIX,
    strategies,
    summary: {
      templates: strategies.length,
      tested,
      positive,
      external: strategies.filter((s) => s.status.key === 'external').length,
      signals: unique.length,
      recentSignals: recentTop.length,
      filteredTrades: allTrades.length,
    },
    opportunities: unique,
    recentSignals: recentTop,
    notes: [
      '全部统计基于日线（09:30 美东/00:00 UTC 收盘），8H/4H 与盘中信号待分钟数据接入后扩展。',
      '最新日线可能尚未收盘（尤其 BTC 当日 K 线），今日扫描与近期触发仅作研究参考。',
      '入场为信号次日开盘，止损 1.5 ATR，目标 2R，最长 10 根日线；缺口策略单独规则。',
      '固定单边成本 5bp，未建模滑点；R 为按止损距离归一的收益单位，不是资金收益率。',
      '同一资产同一策略的交易不重叠；状态过滤统计是同一交易序列的子集，因此过滤后交易数更少。',
      '样本外为按时间排序的 7:3 切分；近 90 日仅作衰减提示，不用于评级。',
      'S06 的 OI 数字来自既有 5m 事件级回测，不是本页日线重算；其日线版本需 OI/清算历史数据。',
      '适配矩阵是研究优先级，不是已验证的收益排名；本页不构成投资建议。',
    ],
  };
  payloadCache = { at: now, payload };
  return payload;
}

module.exports = { buildStrategyPayload, buildContext };
