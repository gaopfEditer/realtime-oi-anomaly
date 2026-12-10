'use strict';

const fs = require('fs');
const path = require('path');
const { loadSeries } = require('./opportunity-scan');

const DATA_DIR = path.join(__dirname, '..', 'data');
const POOL_PATH = path.join(DATA_DIR, 'screen-card-pool.json');
const HISTORY_PATH = path.join(DATA_DIR, 'screen-card-history.json');

const STOCKS = [
  { symbol: 'NVDA', name: '英伟达', sector: 'SMH' },
  { symbol: 'MSFT', name: '微软', sector: 'QQQ' },
  { symbol: 'AAPL', name: '苹果', sector: 'QQQ' },
  { symbol: 'GOOGL', name: '谷歌', sector: 'QQQ' },
  { symbol: 'AMZN', name: '亚马逊', sector: 'QQQ' },
  { symbol: 'META', name: 'Meta', sector: 'QQQ' },
  { symbol: 'AVGO', name: '博通', sector: 'SMH' },
  { symbol: 'AMD', name: 'AMD', sector: 'SMH' },
  { symbol: 'MU', name: '美光', sector: 'SMH' },
  { symbol: 'TSLA', name: '特斯拉', sector: 'QQQ' },
  { symbol: 'PLTR', name: 'Palantir', sector: 'QQQ' },
  { symbol: 'COIN', name: 'Coinbase', sector: 'QQQ' },
  { symbol: 'MSTR', name: '微策略', sector: 'QQQ' },
  { symbol: 'LLY', name: '礼来', sector: 'SPY' },
  { symbol: 'HOOD', name: 'Robinhood', sector: 'QQQ' },
];

const BENCH = [
  { symbol: 'QQQ', name: '纳指100', kind: 'tradfi' },
  { symbol: 'SPY', name: '标普500', kind: 'tradfi' },
  { symbol: 'IWM', name: '罗素2000', kind: 'tradfi' },
  { symbol: 'SMH', name: '半导体', kind: 'tradfi' },
  { symbol: 'KWEB', name: '中概互联', kind: 'tradfi' },
];

let poolMem = null;
let screenState = { running: false, error: null, startedAt: null };

function hkDate() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hong_Kong', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function hkNow() {
  return new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Hong_Kong', hour12: false });
}

function num(v, d = 3) {
  if (v == null || !Number.isFinite(Number(v))) return null;
  return Number(Number(v).toFixed(d));
}

function ema(values, period) {
  const k = 2 / (period + 1);
  let prev = null;
  return values.map((v) => {
    prev = prev == null ? v : v * k + prev * (1 - k);
    return prev;
  });
}

function closedRows(rows) {
  if (!rows || !rows.length) return [];
  return rows[rows.length - 1].closed === false ? rows.slice(0, -1) : rows.slice();
}

function atrAt(rows, i, period = 14) {
  if (i < period) return null;
  let sum = 0;
  for (let j = i - period + 1; j <= i; j += 1) {
    const prev = rows[j - 1] ? rows[j - 1].c : rows[j].c;
    sum += Math.max(rows[j].h - rows[j].l, Math.abs(rows[j].h - prev), Math.abs(rows[j].l - prev));
  }
  return sum / period;
}

function avgVol(rows, i, lookback = 20) {
  let sum = 0;
  let n = 0;
  for (let j = Math.max(0, i - lookback); j < i; j += 1) {
    if (rows[j].v > 0) {
      sum += rows[j].v;
      n += 1;
    }
  }
  return n ? sum / n : null;
}

function retN(rows, n) {
  if (rows.length <= n) return null;
  const a = rows[rows.length - 1 - n].c;
  const b = rows[rows.length - 1].c;
  return a ? b / a - 1 : null;
}

function rsiAt(rows, period = 14) {
  if (rows.length < period + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = rows.length - period; i < rows.length; i += 1) {
    const ch = rows[i].c - rows[i - 1].c;
    if (ch >= 0) gain += ch;
    else loss -= ch;
  }
  if (loss === 0) return 100;
  return 100 - 100 / (1 + (gain / period) / (loss / period));
}

function features(rows) {
  const use = closedRows(rows);
  if (use.length < 60) return null;
  const i = use.length - 1;
  const closes = use.map((r) => r.c);
  const e20 = ema(closes, 20);
  const e50 = ema(closes, 50);
  const last = use[i];
  const prev = use[i - 1];
  const atr = atrAt(use, i);
  const volAvg = avgVol(use, i, 20);
  const volRatio = volAvg && last.v > 0 ? last.v / volAvg : null;
  let high20 = -Infinity;
  let low20 = Infinity;
  for (let j = i - 20; j < i; j += 1) {
    high20 = Math.max(high20, use[j].h);
    low20 = Math.min(low20, use[j].l);
  }
  let high60 = -Infinity;
  let low60 = Infinity;
  for (let j = i - 59; j <= i; j += 1) {
    high60 = Math.max(high60, use[j].h);
    low60 = Math.min(low60, use[j].l);
  }
  const range20 = high20 - low20;
  const priorRange = [];
  for (let j = i - 40; j < i - 20; j += 1) priorRange.push(use[j].h - use[j].l);
  const avgRangePrior = priorRange.reduce((s, v) => s + v, 0) / priorRange.length;
  return {
    rows: use,
    i,
    last,
    prev,
    close: last.c,
    date: last.date,
    ema20: e20[i],
    ema50: e50[i],
    ema20Prev: e20[i - 5],
    atr,
    volRatio,
    high20,
    low20,
    high60,
    low60,
    range20,
    compressed: avgRangePrior > 0 && range20 / 20 < avgRangePrior * 0.85,
    ret1: prev ? last.c / prev.c - 1 : null,
    ret5: retN(use, 5),
    ret20: retN(use, 20),
    rsi: rsiAt(use),
    distEma20Atr: atr ? (last.c - e20[i]) / atr : null,
    higherHigh: use[i].h > use[i - 5].h && use[i - 5].h > use[i - 10].h,
    higherLow: use[i].l > use[i - 5].l && use[i - 5].l > use[i - 10].l,
  };
}

function marketRegime(qqq, spy, stockFeats) {
  const reasons = [];
  let label = '待确认';
  let risk = '中性';
  if (!qqq || !spy) {
    return { label, risk, trend: 'unknown', reasons: ['QQQ 或 SPY 日线不足，市场环境无法判定'], breadth: null };
  }
  const qUp = qqq.close > qqq.ema50 && qqq.ema20 > qqq.ema50;
  const qDown = qqq.close < qqq.ema50 && qqq.ema20 < qqq.ema50;
  const sUp = spy.close > spy.ema50 && spy.ema20 > spy.ema50;
  let breadth = null;
  const vals = stockFeats.filter(Boolean);
  if (vals.length) breadth = vals.filter((f) => f.close > f.ema20).length / vals.length;
  if (qUp && sUp) {
    label = '风险偏好上行';
    risk = '偏多';
    reasons.push(`QQQ 收盘 ${num(qqq.close, 2)} 位于 EMA50 上方，EMA20 高于 EMA50`);
  } else if (qDown) {
    label = '风险偏好下行';
    risk = '偏空';
    reasons.push(`QQQ 收盘 ${num(qqq.close, 2)} 位于 EMA50 下方，EMA20 低于 EMA50`);
  } else {
    label = '震荡';
    risk = '中性';
    reasons.push(`QQQ 均线未形成一致方向，收盘 ${num(qqq.close, 2)}`);
  }
  if (qqq.ret5 != null) reasons.push(`QQQ 近 5 日收益 ${num(qqq.ret5 * 100, 2)}%`);
  if (spy.ret5 != null) reasons.push(`SPY 近 5 日收益 ${num(spy.ret5 * 100, 2)}%`);
  if (breadth != null) reasons.push(`样本股站上 EMA20 的比例 ${num(breadth * 100, 1)}%`);
  if (qqq.atr && qqq.close) reasons.push(`QQQ ATR 约占价格 ${num((qqq.atr / qqq.close) * 100, 2)}%`);
  return {
    label,
    risk,
    trend: qUp ? 'up' : qDown ? 'down' : 'range',
    breadth: num(breadth, 3),
    qqqClose: num(qqq.close, 2),
    spyClose: num(spy.close, 2),
    asOf: qqq.date,
    reasons,
  };
}

function planFrom(f, side) {
  const stopDist = f.atr ? 1.5 * f.atr : null;
  if (!stopDist) return { entry: num(f.close, 2), stop: null, target: null, rr: null };
  const entry = f.close;
  const stop = side === 'short' ? entry + stopDist : entry - stopDist;
  const target = side === 'short' ? entry - 2 * stopDist : entry + 2 * stopDist;
  const risk = Math.abs(entry - stop);
  const reward = Math.abs(target - entry);
  return {
    entry: num(entry, 2),
    stop: num(stop, 2),
    target: num(target, 2),
    rr: risk > 0 ? num(reward / risk, 2) : null,
  };
}

function skillHit(id, name, stage, score, reasons, counters, extra = {}) {
  return { id, name, stage, score, reasons, counters, ...extra };
}

function trendDiscovery(f, regime) {
  const reasons = [];
  const counters = [];
  const base = f.compressed || (f.range20 && f.atr && f.range20 < f.atr * 8);
  const breakout = f.close > f.high20;
  const volumeOk = f.volRatio != null && f.volRatio >= 1.3;
  const structure = f.ema20 > f.ema50 && f.ema20 >= f.ema20Prev;
  const extended = f.distEma20Atr != null && f.distEma20Atr > 2.5;
  if (base) reasons.push('近 20 日振幅相对此前收缩，存在盘整基础');
  else counters.push('近 20 日振幅未明显收缩，盘整基础不足');
  if (breakout) reasons.push(`收盘 ${num(f.close, 2)} 突破前 20 日高点 ${num(f.high20, 2)}`);
  else counters.push(`收盘尚未站上前 20 日高点 ${num(f.high20, 2)}`);
  if (volumeOk) reasons.push(`突破日量比 ${num(f.volRatio, 2)}，高于 20 日均量`);
  else counters.push(`量比 ${f.volRatio == null ? '缺失' : num(f.volRatio, 2)}，未达到 1.3`);
  if (structure) reasons.push('EMA20 高于 EMA50，且 EMA20 近 5 日上行');
  else counters.push('均线结构尚未改善');
  if (extended) counters.push(`价格偏离 EMA20 达 ${num(f.distEma20Atr, 2)} ATR，涨幅可能已过大`);
  else if (f.distEma20Atr != null) reasons.push(`偏离 EMA20 为 ${num(f.distEma20Atr, 2)} ATR，尚未过度延伸`);
  if (regime.trend === 'down') counters.push('QQQ 处于下行，趋势启动降级');
  const ok = breakout && volumeOk && structure && !extended;
  if (!ok) return null;
  let score = 62 + (base ? 8 : 0) + (f.volRatio >= 1.8 ? 6 : 0) - (regime.trend === 'down' ? 12 : 0);
  return skillHit('trend-discovery', '趋势启动', base ? '趋势初期' : '趋势推进', Math.max(0, Math.min(100, score)), reasons, counters, {
    direction: 'long',
    confirmed: breakout && volumeOk,
  });
}

function breakoutPullback(f, regime) {
  const rows = f.rows;
  const i = f.i;
  let breakIdx = -1;
  let level = null;
  for (let k = i - 1; k >= i - 8 && k > 20; k -= 1) {
    let hi = -Infinity;
    for (let j = k - 20; j < k; j += 1) hi = Math.max(hi, rows[j].h);
    const avg = avgVol(rows, k, 20);
    const vr = avg && rows[k].v > 0 ? rows[k].v / avg : null;
    if (rows[k].c > hi && (vr == null || vr >= 1.2)) {
      breakIdx = k;
      level = hi;
      break;
    }
  }
  if (breakIdx < 0 || level == null) return null;
  const reasons = [`${rows[breakIdx].date} 收盘突破前 20 日高点 ${num(level, 2)}`];
  const counters = [];
  const pulled = f.last.l <= level * 1.01 && f.close >= level;
  const volContract = f.volRatio != null && f.volRatio < 1.1;
  const hold = f.close > level;
  if (pulled) reasons.push('回踩触及突破位附近');
  else counters.push('尚未回到突破位附近，仍在等待回踩');
  if (volContract) reasons.push(`回踩量比 ${num(f.volRatio, 2)}，成交量收缩`);
  else counters.push(`回踩量比 ${f.volRatio == null ? '缺失' : num(f.volRatio, 2)}，缩量不明显`);
  if (hold) reasons.push('收盘仍守在突破位上方');
  else counters.push('收盘跌回突破位下方，突破可能失效');
  if (f.close < level) counters.push('假突破风险：收盘重新回到突破位下方');
  if (f.distEma20Atr != null && f.distEma20Atr > 3) counters.push('偏离均线过远，回踩空间不足');
  if (regime.trend === 'down') counters.push('QQQ 下行，突破回踩降级');
  const reclaim = f.close > f.last.o && hold;
  if (reclaim) reasons.push('回踩后收阳，出现二次启动迹象');
  else counters.push('二次启动尚未确认');
  if (!hold) return null;
  const stage = pulled && volContract && reclaim ? '回踩确认' : pulled ? '回踩观察' : '已突破待回踩';
  let score = 58 + (pulled ? 8 : 0) + (volContract ? 8 : 0) + (reclaim ? 8 : 0) - (regime.trend === 'down' ? 12 : 0);
  return skillHit('breakout-pullback', '突破回踩', stage, Math.max(0, Math.min(100, score)), reasons, counters, {
    direction: 'long',
    confirmed: Boolean(pulled && volContract && reclaim),
    level: num(level, 2),
  });
}

function relativeStrength(f, spy, qqq, sectorFeat, sectorName) {
  if (!spy || !qqq || f.ret20 == null || spy.ret20 == null || qqq.ret20 == null) return null;
  const reasons = [];
  const counters = [];
  const vsSpy = f.ret20 - spy.ret20;
  const vsQqq = f.ret20 - qqq.ret20;
  const vsSector = sectorFeat && sectorFeat.ret20 != null ? f.ret20 - sectorFeat.ret20 : null;
  if (vsSpy > 0.02) reasons.push(`近 20 日收益 ${num(f.ret20 * 100, 2)}%，强于 SPY ${num(vsSpy * 100, 2)} 个百分点`);
  else counters.push(`相对 SPY 的 20 日超额仅 ${num(vsSpy * 100, 2)} 个百分点`);
  if (vsQqq > 0) reasons.push(`相对 QQQ 超额 ${num(vsQqq * 100, 2)} 个百分点`);
  else counters.push(`近 20 日未强于 QQQ`);
  if (vsSector != null) {
    if (vsSector > 0) reasons.push(`相对 ${sectorName} 超额 ${num(vsSector * 100, 2)} 个百分点`);
    else counters.push(`相对 ${sectorName} 偏弱 ${num(vsSector * 100, 2)} 个百分点`);
  }
  const resilient = spy.ret5 != null && spy.ret5 < 0 && f.ret5 != null && f.ret5 > spy.ret5;
  if (resilient) reasons.push('大盘近 5 日下跌时，该股跌幅更小或仍上涨');
  if (!(vsSpy > 0.02 && vsQqq > 0)) return null;
  let score = 60 + Math.min(15, vsSpy * 100) + (resilient ? 6 : 0) + (vsSector > 0 ? 5 : 0);
  return skillHit('relative-strength', '相对强弱', resilient ? '抗跌领先' : '相对强势', Math.max(0, Math.min(100, Math.round(score))), reasons, counters, {
    direction: 'long',
    confirmed: vsSpy > 0.02,
  });
}

function extremeReversal(f) {
  const reasons = [];
  const counters = [];
  const drop = f.ret5 != null && f.ret5 <= -0.08;
  const oversold = f.rsi != null && f.rsi <= 32;
  const climax = f.volRatio != null && f.volRatio >= 1.5;
  const bounce = f.close > f.last.o && f.ret1 > 0;
  if (drop) reasons.push(`近 5 日下跌 ${num(f.ret5 * 100, 2)}%`);
  if (oversold) reasons.push(`RSI ${num(f.rsi, 1)}，处于超卖区`);
  if (climax) reasons.push(`量比 ${num(f.volRatio, 2)}，抛压伴随放量`);
  if (bounce) reasons.push('当日收阳，出现止跌迹象');
  else counters.push('尚未出现收阳确认，可能只是下跌中继');
  if (f.close < f.ema50 && f.ema20 < f.ema50) counters.push('仍在中期均线下方，更像超跌反弹而非趋势反转');
  if (!(drop && oversold)) return null;
  const stage = bounce ? '超跌反弹待确认' : '超跌观察';
  let score = 52 + (climax ? 8 : 0) + (bounce ? 8 : 0) - (f.close < f.ema50 ? 6 : 0);
  return skillHit('extreme-reversal', '极端反转', stage, Math.max(0, Math.min(100, score)), reasons, counters, {
    direction: 'long',
    confirmed: Boolean(bounce && climax),
  });
}

function eventGap(f) {
  if (!f.prev || !f.atr) return null;
  const gap = f.last.o - f.prev.c;
  if (Math.abs(gap) < 0.75 * f.atr) return null;
  const reasons = [`开盘相对前收跳空 ${num(gap, 2)}，约 ${num(gap / f.atr, 2)} ATR`];
  const counters = [];
  const up = gap > 0;
  const follow = up ? f.close > f.last.o : f.close < f.last.o;
  const fade = up ? f.close < f.prev.c : f.close > f.prev.c;
  if (f.volRatio != null) reasons.push(`当日量比 ${num(f.volRatio, 2)}`);
  if (follow) reasons.push(up ? '收盘高于开盘，缺口后仍有跟随' : '收盘低于开盘，向下缺口仍有跟随');
  else counters.push('缺口后未能延续开盘方向');
  if (fade) counters.push('价格回到缺口前收盘附近，更像情绪脉冲');
  if (f.volRatio != null && f.volRatio < 1.1) counters.push('缺口缺乏放量，持续性存疑');
  const stage = fade ? '缺口回补' : follow ? '缺口延续' : '缺口待观察';
  let score = 55 + (follow ? 8 : 0) + (f.volRatio >= 1.3 ? 6 : 0) - (fade ? 10 : 0);
  return skillHit('event-gap', '缺口与事件', stage, Math.max(0, Math.min(100, score)), reasons, counters, {
    direction: up ? 'long' : 'short',
    confirmed: Boolean(follow && !fade),
  });
}

function sectorRotation(sectorRows) {
  const ranked = sectorRows
    .filter((s) => s.feat && s.feat.ret20 != null)
    .map((s) => ({ symbol: s.symbol, name: s.name, ret20: s.feat.ret20, ret5: s.feat.ret5 }))
    .sort((a, b) => b.ret20 - a.ret20);
  return ranked;
}

function evaluateTrade(stock, hits, regime, f) {
  if (!hits.length) return null;
  const reasons = [];
  const counters = [];
  const longs = hits.filter((h) => h.direction === 'long');
  const shorts = hits.filter((h) => h.direction === 'short');
  const direction = longs.length >= shorts.length ? 'long' : 'short';
  const aligned = hits.filter((h) => h.direction === direction);
  reasons.push(`方向判断：${direction === 'long' ? '偏多' : '偏空'}，来自 ${aligned.map((h) => h.name).join('、')}`);
  reasons.push(`机会判断：${aligned.map((h) => `${h.name}处于${h.stage}`).join('；')}`);
  const confirmed = aligned.some((h) => h.confirmed);
  reasons.push(confirmed ? '入场判断：已有确认条件' : '入场判断：方向或机会存在，但入场确认尚未出现');
  if (regime.trend === 'down' && direction === 'long') counters.push('市场环境偏空，多头机会降级');
  if (regime.trend === 'up' && direction === 'short') counters.push('市场环境偏多，空头机会降级');
  const plan = planFrom(f, direction);
  if (plan.rr != null && plan.rr < 1.5) counters.push(`盈亏比 ${plan.rr}，低于 1.5`);
  else if (plan.rr != null) reasons.push(`按 1.5 ATR 止损、2R 目标，盈亏比 ${plan.rr}`);
  const avg = aligned.reduce((s, h) => s + h.score, 0) / aligned.length;
  let score = Math.round(avg + (aligned.length > 1 ? 6 : 0) + (confirmed ? 4 : 0) - (regime.trend === 'down' && direction === 'long' ? 10 : 0));
  score = Math.max(0, Math.min(100, score));
  let grade = 'C';
  if (score >= 78 && confirmed && counters.length <= 1) grade = 'A';
  else if (score >= 66) grade = 'B';
  if (regime.trend === 'down' && direction === 'long' && grade === 'A') grade = 'B';
  if (plan.rr != null && plan.rr < 1.5) grade = 'C';
  const tradable = grade !== 'C' && confirmed && !(plan.rr != null && plan.rr < 1.5);
  return {
    symbol: stock.symbol,
    name: stock.name,
    grade,
    score,
    direction,
    directionText: direction === 'long' ? '偏多' : '偏空',
    stage: aligned[0].stage,
    skills: aligned.map((h) => h.name),
    skillIds: aligned.map((h) => h.id),
    opportunity: aligned.map((h) => `${h.name}：${h.stage}`).join('；'),
    entryReady: confirmed,
    tradable,
    reasons: [...reasons, ...aligned.flatMap((h) => h.reasons.map((r) => `${h.name}：${r}`))],
    counters: [...counters, ...aligned.flatMap((h) => h.counters.map((r) => `${h.name}：${r}`))],
    wait: confirmed ? '确认条件已出现，仍需观察失效条件' : '等待回踩、放量或收盘确认',
    entry: plan.entry,
    stop: plan.stop,
    target: plan.target,
    rr: plan.rr,
    invalidation: direction === 'long'
      ? `收盘跌破止损参考 ${plan.stop}，或重新跌回突破/均线结构下方`
      : `收盘升破止损参考 ${plan.stop}`,
    close: num(f.close, 2),
    asOf: f.date,
    market: regime.label,
    dataNotes: ['使用日线已收盘数据', '基本面营收、利润、估值未接入，未参与评分'],
  };
}

async function loadDaily(symbol) {
  const asset = { symbol, name: symbol, kind: 'tradfi', group: 'leaders' };
  const series = await loadSeries(asset, '1d', false);
  return features(series.rows);
}

function readPool() {
  if (poolMem) return poolMem;
  try {
    poolMem = JSON.parse(fs.readFileSync(POOL_PATH, 'utf8'));
    return poolMem;
  } catch (_err) {
    return null;
  }
}

function writePool(payload) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${POOL_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2));
  fs.renameSync(tmp, POOL_PATH);
  poolMem = payload;
  let history = [];
  try { history = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8')); } catch (_err) { history = []; }
  history.push({
    date: payload.date,
    generatedAtHkt: payload.generatedAtHkt,
    cards: payload.cards.map((c) => ({ symbol: c.symbol, grade: c.grade, score: c.score, direction: c.direction, skills: c.skills })),
  });
  fs.writeFileSync(HISTORY_PATH, JSON.stringify(history.slice(-60), null, 2));
}

async function runDailyScreen(opts = {}) {
  if (screenState.running) return readPool();
  screenState = { running: true, error: null, startedAt: Date.now() };
  try {
    const benchFeat = {};
    const failures = [];
    for (const b of BENCH) {
      try { benchFeat[b.symbol] = await loadDaily(b.symbol); } catch (err) {
        failures.push({ symbol: b.symbol, error: String(err.message || err) });
        benchFeat[b.symbol] = null;
      }
    }
    const stockFeat = {};
    for (const s of STOCKS) {
      try { stockFeat[s.symbol] = await loadDaily(s.symbol); } catch (err) {
        failures.push({ symbol: s.symbol, error: String(err.message || err) });
        stockFeat[s.symbol] = null;
      }
    }
    const regime = marketRegime(benchFeat.QQQ, benchFeat.SPY, STOCKS.map((s) => stockFeat[s.symbol]));
    const sectors = sectorRotation(BENCH.map((b) => ({ ...b, feat: benchFeat[b.symbol] })));
    const leaderSector = sectors[0] || null;
    const cards = [];
    for (const stock of STOCKS) {
      const f = stockFeat[stock.symbol];
      if (!f) continue;
      const hits = [
        trendDiscovery(f, regime),
        breakoutPullback(f, regime),
        relativeStrength(f, benchFeat.SPY, benchFeat.QQQ, benchFeat[stock.sector], stock.sector),
        extremeReversal(f),
        eventGap(f),
      ].filter(Boolean);
      if (leaderSector && stock.sector === leaderSector.symbol && hits.length) {
        hits.forEach((h) => h.reasons.push(`所属参照 ${stock.sector} 当前 20 日强度靠前`));
      }
      const card = evaluateTrade(stock, hits, regime, f);
      if (card) {
        card.reasons = [...new Set(card.reasons)];
        card.counters = [...new Set(card.counters)];
      }
      if (card) cards.push(card);
    }
    cards.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
    const payload = {
      available: true,
      date: hkDate(),
      generatedAt: new Date().toISOString(),
      generatedAtHkt: hkNow(),
      regime,
      sectors: sectors.map((s) => ({ symbol: s.symbol, name: s.name, ret20: num(s.ret20 * 100, 2), ret5: num((s.ret5 || 0) * 100, 2) })),
      cards,
      rejectedNote: '未进入卡片池的股票表示当日没有通过任一发现规则，或数据不足。',
      fundamentals: { available: false, note: '营收、利润、现金流、估值数据未接入，基本面质量筛选未执行。' },
      failures,
      disclaimer: '筛选结果用于研究观察，不构成投资建议，也不会下单。',
      source: 'Nasdaq 日线为主；缺失时回退到已缓存的日线序列。只使用信号日当时已收盘数据。',
    };
    writePool(payload);
    screenState = { running: false, error: null, startedAt: screenState.startedAt, finishedAt: Date.now() };
    return payload;
  } catch (err) {
    screenState = { running: false, error: String(err.message || err), startedAt: screenState.startedAt };
    throw err;
  }
}

function getScreenState() {
  return { ...screenState };
}

function startDailyScreenScheduler() {
  const tick = () => {
    const pool = readPool();
    if (pool && pool.date === hkDate()) return;
    runDailyScreen().catch((err) => console.warn('[screen-pool]', err.message));
  };
  setTimeout(tick, 12000);
  setInterval(tick, 30 * 60 * 1000);
  console.log('[screen-pool] daily scheduler on');
}

module.exports = {
  runDailyScreen,
  readPool,
  getScreenState,
  startDailyScreenScheduler,
  POOL_PATH,
};
