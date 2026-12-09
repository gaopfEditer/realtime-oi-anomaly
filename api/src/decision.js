const fs = require('fs');
const path = require('path');
const { getHistory } = require('./research');
const { buildStrategyPayload, buildContext } = require('./strategies');

const PAYLOAD_TTL_MS = 30 * 60 * 1000;
const LEDGER_PATH = path.join(__dirname, '..', 'data', 'decision-ledger.json');
const LEDGER_MAX = 6000;
const STOP_ATR = 1.5;
const TARGET_R = 2;
const MAX_BARS = 10;

const FOCUS = [
  { key: 'QQQ', name: '纳指100 ETF', cls: '美股指数' },
  { key: 'BTC', name: '比特币', cls: '加密' },
  { key: 'NVDA', name: '英伟达', cls: '龙头股' },
  { key: 'ETH', name: '以太坊', cls: '加密' },
  { key: 'GLD', name: '黄金（GLD 代理 XAU）', cls: '商品 / 避险' },
  { key: 'SPY', name: '标普500 ETF', cls: '美股指数' },
  { key: 'SMH', name: '半导体 ETF', cls: '板块' },
  { key: 'IWM', name: '罗素2000 ETF', cls: '美股指数' },
  { key: 'TLT', name: '长债 ETF', cls: '债券' },
  { key: 'HYG', name: '高收益债 ETF', cls: '信用' },
];

const STATE_TEXT = {
  trend_up: '趋势上行',
  trend_down: '趋势下行',
  range: '区间震荡',
  compression: '波动压缩',
  extreme: '极端状态',
};

let payloadCache = { at: 0, payload: null };

function round(v, d = 4) {
  if (v == null || !Number.isFinite(v)) return null;
  const p = 10 ** d;
  return Math.round(v * p) / p;
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function pct(v, d = 2) {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${v > 0 ? '+' : ''}${(v * 100).toFixed(d)}%`;
}

function num(v, d = 2) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  return Number(v).toFixed(d);
}

function pctRank(series, i, lookback, value) {
  const start = Math.max(0, i - lookback + 1);
  let count = 0;
  let below = 0;
  for (let j = start; j <= i; j += 1) {
    const v = series[j];
    if (v == null || !Number.isFinite(v)) continue;
    count += 1;
    if (v <= value) below += 1;
  }
  return count >= 80 ? below / count : null;
}

function indexAtOrBefore(x, date) {
  for (let i = x.rows.length - 1; i >= 0; i -= 1) {
    if (x.rows[i].date <= date) return i;
  }
  return -1;
}

function retKAt(x, date, k) {
  if (!date) return null;
  const i = indexAtOrBefore(x, date);
  if (i - k < 0) return null;
  const a = x.c[i - k];
  if (!(a > 0)) return null;
  return x.c[i] / a - 1;
}

function biasBand(score) {
  if (score >= 3.5) return { key: 'strong_long', label: '强多', tone: 'up' };
  if (score >= 1.5) return { key: 'long', label: '偏多', tone: 'up' };
  if (score > -1.5) return { key: 'neutral', label: '中性', tone: 'flat' };
  if (score > -3.5) return { key: 'short', label: '偏空', tone: 'down' };
  return { key: 'strong_short', label: '强空', tone: 'down' };
}

function biasAt(x, i) {
  const f = x.f[i];
  if (!f) return null;
  const ema20 = x.ema20[i];
  const ema50 = x.ema50[i];
  const ema20Prev = x.ema20[i - 5];
  if (ema20 == null || ema50 == null || ema20Prev == null) return null;
  let score = 0;
  const evidence = [];
  const counter = [];

  if (ema20 > ema50) {
    score += 1.2;
    evidence.push(`EMA20 ${num(ema20)} 高于 EMA50 ${num(ema50)}`);
  } else if (ema20 < ema50) {
    score -= 1.2;
    evidence.push(`EMA20 ${num(ema20)} 低于 EMA50 ${num(ema50)}`);
  } else {
    counter.push('EMA20 与 EMA50 粘合，趋势方向不明确');
  }

  if (x.c[i] > ema20) {
    score += 0.7;
    evidence.push(`收盘 ${num(x.c[i])} 位于 EMA20 上方`);
  } else if (x.c[i] < ema20) {
    score -= 0.7;
    evidence.push(`收盘 ${num(x.c[i])} 位于 EMA20 下方`);
  }

  const slope = (ema20 - ema20Prev) / ema20;
  if (Math.abs(slope) >= 0.001) {
    score += clamp(slope * 60, -0.6, 0.6);
    evidence.push(`EMA20 5 日斜率 ${pct(slope)}`);
  } else {
    counter.push('EMA20 5 日斜率接近走平');
  }

  if (f.ret5 != null) {
    score += clamp(f.ret5 * 40, -1, 1);
    evidence.push(`5 日收益 ${pct(f.ret5)}`);
  }
  if (f.ret20 != null) {
    score += clamp(f.ret20 * 15, -1, 1);
    evidence.push(`20 日收益 ${pct(f.ret20)}`);
  }
  if (f.rsi != null) {
    if (f.rsi >= 60) score += 0.5;
    else if (f.rsi <= 40) score -= 0.5;
    evidence.push(`RSI14 ${num(f.rsi, 1)}`);
    if (f.rsi >= 70) counter.push(`RSI14 ${num(f.rsi, 1)} 已超买，追多性价比下降`);
    if (f.rsi <= 30) counter.push(`RSI14 ${num(f.rsi, 1)} 已超卖，追空性价比下降`);
  }
  if (f.rangePos20 != null) {
    score += clamp((f.rangePos20 - 0.5) * 1.4, -0.7, 0.7);
  }
  if (f.rangePos60 != null && f.rangePos60 >= 0.9 && score > 0) {
    counter.push(`位于 60 日区间 ${num(f.rangePos60 * 100, 0)}% 分位，接近上沿`);
  }
  if (f.rangePos60 != null && f.rangePos60 <= 0.1 && score < 0) {
    counter.push(`位于 60 日区间 ${num(f.rangePos60 * 100, 0)}% 分位，接近下沿`);
  }
  if (f.volRatio != null) {
    if (f.volRatio >= 1.2 && f.ret1 != null) {
      score += Math.sign(f.ret1) * 0.4;
      evidence.push(`量比 ${num(f.volRatio)}，${f.ret1 >= 0 ? '上涨' : '下跌'}放量`);
    } else if (f.volRatio < 0.8) {
      counter.push(`量比 ${num(f.volRatio)} 低于均值，趋势确认不足`);
    }
  }
  if (f.ma20DistATR != null && Math.abs(f.ma20DistATR) >= 2) {
    if (f.ma20DistATR > 0) counter.push(`偏离 EMA20 ${num(f.ma20DistATR)} ATR，短线过热`);
    else counter.push(`偏离 EMA20 ${num(f.ma20DistATR)} ATR，短线超跌`);
  }

  const band = biasBand(score);
  const st = x.state[i];
  const atr = x.atrAbs[i];
  const high20 = f.maxHigh20Prev;
  const low20 = x.low20Prev[i];
  let invalidation;
  if (band.tone === 'up') {
    invalidation = `日线收盘跌破 EMA20（${num(ema20)}）或 20 日低点（${num(low20)}）→ 偏多判断失效`;
  } else if (band.tone === 'down') {
    invalidation = `日线收盘站上 EMA20（${num(ema20)}）或 20 日高点（${num(high20)}）→ 偏空判断失效`;
  } else {
    invalidation = `收盘突破 20 日区间 ${num(low20)} – ${num(high20)} 后重新评估方向`;
  }

  return {
    score: round(score, 2),
    band,
    state: st ? { key: st.label, label: STATE_TEXT[st.label] || st.label, active: st.active } : null,
    evidence: evidence.slice(0, 5),
    counter: counter.slice(0, 3),
    invalidation,
    levels: {
      close: round(x.c[i], 2),
      ema20: round(ema20, 2),
      high20: round(high20, 2),
      low20: round(low20, 2),
      atr: round(atr, 2),
      ma20DistATR: round(f.ma20DistATR, 2),
    },
  };
}

// 同一评分规则的历史方向命中率（次日开盘入场，5 根日线后收盘计；样本内）
function biasHistory(x) {
  const n = x.rows.length;
  let samples = 0;
  let hits = 0;
  let longs = 0;
  let longHits = 0;
  let shorts = 0;
  let shortHits = 0;
  for (let i = 250; i < n - 5; i += 1) {
    if (x.f[i] == null) continue;
    const b = biasAt(x, i);
    if (!b || Math.abs(b.score) < 1.5) continue;
    const entry = x.rows[i + 1] && x.rows[i + 1].o != null ? x.rows[i + 1].o : x.c[i + 1];
    const exit = x.c[i + 5];
    if (!(entry > 0) || !(exit > 0)) continue;
    const fwd = exit / entry - 1;
    const dir = b.score > 0 ? 1 : -1;
    samples += 1;
    if (Math.sign(fwd) === dir) hits += 1;
    if (dir > 0) {
      longs += 1;
      if (fwd > 0) longHits += 1;
    } else {
      shorts += 1;
      if (fwd < 0) shortHits += 1;
    }
  }
  return {
    samples,
    hits,
    hitRate: samples ? round(hits / samples, 3) : null,
    longs,
    longHitRate: longs ? round(longHits / longs, 3) : null,
    shorts,
    shortHitRate: shorts ? round(shortHits / shorts, 3) : null,
  };
}

function corrReturns(ctxA, ctxB, lookback) {
  const mapB = new Map();
  for (let i = 1; i < ctxB.rows.length; i += 1) {
    mapB.set(ctxB.rows[i].date, ctxB.c[i] / ctxB.c[i - 1] - 1);
  }
  const xs = [];
  const ys = [];
  for (let i = Math.max(1, ctxA.rows.length - lookback); i < ctxA.rows.length; i += 1) {
    const b = mapB.get(ctxA.rows[i].date);
    if (b == null) continue;
    xs.push(ctxA.c[i] / ctxA.c[i - 1] - 1);
    ys.push(b);
  }
  if (xs.length < 20) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / xs.length;
  const my = ys.reduce((s, v) => s + v, 0) / ys.length;
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < xs.length; i += 1) {
    cov += (xs[i] - mx) * (ys[i] - my);
    vx += (xs[i] - mx) ** 2;
    vy += (ys[i] - my) ** 2;
  }
  if (!(vx > 0) || !(vy > 0)) return null;
  return round(cov / Math.sqrt(vx * vy), 2);
}

function buildRegime(ctxs) {
  const qqq = ctxs.QQQ;
  const btc = ctxs.BTC;
  const eth = ctxs.ETH;
  const spy = ctxs.SPY;
  const iwm = ctxs.IWM;
  const smh = ctxs.SMH;
  const gld = ctxs.GLD;
  const tlt = ctxs.TLT;
  const hyg = ctxs.HYG;
  const vix = ctxs.VIX;
  const dxy = ctxs.DXY;
  const us10y = ctxs.US10Y;

  // 只用当前交易最活跃的美股 ETF 与加密资产定共同日；FRED 序列常有 1–5 天发布延迟，不能反向拖慢整个环境
  const anchorKeys = ['QQQ', 'BTC'];
  let latestDates = anchorKeys
    .map((k) => ctxs[k])
    .filter((x) => x && x.rows.length)
    .map((x) => x.rows[x.rows.length - 1].date)
    .sort();
  if (!latestDates.length) {
    latestDates = Object.values(ctxs)
      .filter((x) => x && x.rows.length)
      .map((x) => x.rows[x.rows.length - 1].date)
      .sort();
  }
  // 跨资产比较统一落到共同可用日，避免 BTC 周末/美股休市造成“不同时间直接比较”
  const commonDate = latestDates[0] || null;
  const r5 = (x) => (x ? retKAt(x, commonDate, 5) : null);
  const qqq5 = r5(qqq);
  const btc5 = r5(btc);
  const eth5 = r5(eth);
  const spy5 = r5(spy);
  const iwm5 = r5(iwm);
  const smh5 = r5(smh);
  const gld5 = r5(gld);
  const tlt5 = r5(tlt);
  const hyg5 = r5(hyg);
  const vix5 = r5(vix);
  const dxy5 = r5(dxy);
  const vixI = vix ? indexAtOrBefore(vix, commonDate) : -1;
  const vixLast = vixI >= 0 ? vix.c[vixI] : null;
  const vixPct = vixI >= 0 ? pctRank(vix.c, vixI, 500, vixLast) : null;
  const qqqI = qqq ? indexAtOrBefore(qqq, commonDate) : -1;
  const qqqAtrPctile = qqqI >= 0 ? qqq.f[qqqI]?.atrPctile ?? null : null;
  const us10yI = us10y ? indexAtOrBefore(us10y, commonDate) : -1;
  const us10yLast = us10yI >= 0 ? us10y.c[us10yI] : null;
  const us10yPrev = us10yI >= 5 ? us10y.c[us10yI - 5] : null;
  const us10yBp = us10yLast != null && us10yPrev != null ? (us10yLast - us10yPrev) * 100 : null;
  const btcQqqCorr30 = btc && qqq ? corrReturns(btc, qqq, 30) : null;

  let riskScore = 0;
  if (qqq5 != null) riskScore += qqq5 > 0.005 ? 1 : qqq5 < -0.005 ? -1 : 0;
  if (btc5 != null) riskScore += btc5 > 0.005 ? 1 : btc5 < -0.005 ? -1 : 0;
  if (vix5 != null) riskScore += vix5 < -0.03 ? 1 : vix5 > 0.03 ? -1 : 0;
  if (dxy5 != null) riskScore += dxy5 < -0.005 ? 1 : dxy5 > 0.005 ? -1 : 0;
  if (hyg5 != null) riskScore += hyg5 > 0.003 ? 0.5 : hyg5 < -0.003 ? -0.5 : 0;

  let key = 'neutral';
  let label = '中性待确认';
  let tone = 'flat';
  if (riskScore >= 1.5) {
    key = 'risk_on';
    label = '风险偏好';
    tone = 'up';
  } else if (riskScore <= -1.5) {
    key = 'risk_off';
    label = '风险规避';
    tone = 'down';
  } else if (qqqAtrPctile != null && qqqAtrPctile <= 0.3) {
    key = 'compression';
    label = '波动压缩';
    tone = 'cool';
  } else if (qqq5 != null && btc5 != null && Math.sign(qqq5) !== Math.sign(btc5)
    && Math.abs(qqq5) > 0.005 && Math.abs(btc5) > 0.005) {
    key = 'divergence';
    label = '股币分化';
    tone = 'warn';
  }

  const evidence = [];
  if (qqq5 != null) evidence.push(`QQQ 5 日 ${pct(qqq5)}`);
  if (btc5 != null) evidence.push(`BTC 5 日 ${pct(btc5)}`);
  if (vix5 != null) evidence.push(`VIX 5 日 ${pct(vix5, 1)}，收 ${num(vixLast, 1)}（500 日 ${num((vixPct ?? 0) * 100, 0)}% 分位）`);
  if (dxy5 != null) evidence.push(`美元指数 5 日 ${pct(dxy5)}`);
  if (hyg5 != null) evidence.push(`HYG（信用）5 日 ${pct(hyg5)}`);
  if (us10yBp != null) evidence.push(`US10Y 5 日 ${us10yBp > 0 ? '+' : ''}${num(us10yBp, 0)}bp`);
  const counter = [];
  if (key === 'risk_on' && vix5 != null && vix5 > 0) counter.push(`风险偏多但 VIX 5 日上行 ${pct(vix5, 1)}`);
  if (key === 'risk_on' && dxy5 != null && dxy5 > 0.005) counter.push('风险偏多但美元走强，流动性并非全面宽松');
  if (key === 'risk_off' && btc5 != null && btc5 > 0.005) counter.push('避险判断与 BTC 反弹相矛盾');
  if (key === 'risk_off' && hyg5 != null && hyg5 > 0) counter.push('信用债未同步走弱，避险证据不完整');
  if (!counter.length) {
    if (key === 'divergence' && qqq5 != null && btc5 != null) {
      counter.push(`QQQ ${pct(qqq5)} 与 BTC ${pct(btc5)} 方向相反，风险资产未形成共振`);
    } else if (key === 'compression') {
      counter.push('压缩区间内方向信号可靠性下降，突破后仍需量能确认');
    } else {
      counter.push('宏观与风险资产未形成一致方向，暂无显著反向证据');
    }
  }

  const dims = [];
  {
    const score = (qqq5 == null ? 0 : qqq5 > 0.005 ? 1 : qqq5 < -0.005 ? -1 : 0)
      + (vix5 == null ? 0 : vix5 < -0.03 ? 0.5 : vix5 > 0.03 ? -0.5 : 0)
      + (iwm5 != null && spy5 != null ? (iwm5 - spy5 > 0.005 ? 0.5 : iwm5 - spy5 < -0.005 ? -0.5 : 0) : 0);
    dims.push({
      key: 'us_equity',
      label: '美股风险环境',
      verdict: score >= 0.5 ? '偏多' : score <= -0.5 ? '偏空' : '中性',
      tone: score >= 0.5 ? 'up' : score <= -0.5 ? 'down' : 'flat',
      evidence: [
        qqq5 != null ? `QQQ 5 日 ${pct(qqq5)}` : 'QQQ 数据缺失',
        spy5 != null ? `SPY 5 日 ${pct(spy5)}` : null,
        iwm5 != null && spy5 != null ? `IWM 相对 SPY 5 日 ${pct(iwm5 - spy5)}` : null,
        vixPct != null ? `VIX ${num(vixLast, 1)}（分位 ${num(vixPct * 100, 0)}%）` : null,
      ].filter(Boolean),
    });
  }
  {
    const spread = btc5 != null && qqq5 != null ? btc5 - qqq5 : null;
    const score = (btc5 == null ? 0 : btc5 > 0.005 ? 1 : btc5 < -0.005 ? -1 : 0)
      + (eth5 == null ? 0 : eth5 > 0.005 ? 0.5 : eth5 < -0.005 ? -0.5 : 0);
    dims.push({
      key: 'crypto',
      label: '加密风险环境',
      verdict: score >= 0.5 ? '偏多' : score <= -0.5 ? '偏空' : '中性',
      tone: score >= 0.5 ? 'up' : score <= -0.5 ? 'down' : 'flat',
      evidence: [
        btc5 != null ? `BTC 5 日 ${pct(btc5)}` : 'BTC 数据缺失',
        eth5 != null ? `ETH 5 日 ${pct(eth5)}` : null,
        spread != null ? `BTC 相对 QQQ 5 日 ${pct(spread)}` : null,
        btcQqqCorr30 != null ? `BTC/QQQ 30 日收益相关性 ${num(btcQqqCorr30, 2)}` : null,
      ].filter(Boolean),
    });
  }
  {
    const score = (dxy5 == null ? 0 : dxy5 < -0.005 ? 1 : dxy5 > 0.005 ? -1 : 0)
      + (us10yBp == null ? 0 : us10yBp < -10 ? 0.5 : us10yBp > 10 ? -0.5 : 0);
    dims.push({
      key: 'liquidity',
      label: '宏观流动性',
      verdict: score >= 0.5 ? '偏宽松' : score <= -0.5 ? '偏收紧' : '中性',
      tone: score >= 0.5 ? 'up' : score <= -0.5 ? 'down' : 'flat',
      evidence: [
        dxy5 != null ? `美元指数 5 日 ${pct(dxy5)}` : '美元数据缺失',
        us10yBp != null ? `US10Y 5 日 ${us10yBp > 0 ? '+' : ''}${num(us10yBp, 0)}bp（${num(us10yLast, 2)}%）` : null,
        tlt5 != null ? `TLT 5 日 ${pct(tlt5)}` : null,
      ].filter(Boolean),
    });
  }
  {
    const score = (hyg5 == null ? 0 : hyg5 > 0.003 ? 1 : hyg5 < -0.003 ? -1 : 0)
      + (gld5 == null ? 0 : gld5 > 0.01 ? -0.5 : 0)
      + (vixPct == null ? 0 : vixPct >= 0.8 ? -0.5 : vixPct <= 0.2 ? 0.5 : 0);
    dims.push({
      key: 'hedge',
      label: '避险与信用',
      verdict: score <= -0.5 ? '避险升温' : score >= 0.5 ? '风险偏好' : '中性',
      tone: score <= -0.5 ? 'warn' : score >= 0.5 ? 'up' : 'flat',
      evidence: [
        gld5 != null ? `黄金（GLD）5 日 ${pct(gld5)}` : '黄金数据缺失',
        hyg5 != null ? `HYG 5 日 ${pct(hyg5)}` : null,
        vixPct != null ? `VIX 分位 ${num(vixPct * 100, 0)}%` : null,
      ].filter(Boolean),
    });
  }
  {
    const smhRel = smh5 != null && qqq5 != null ? smh5 - qqq5 : null;
    const iwmRel = iwm5 != null && spy5 != null ? iwm5 - spy5 : null;
    const verdict = smhRel != null && smhRel > 0.005 ? '科技领先'
      : iwmRel != null && iwmRel > 0.005 ? '小盘领先'
        : smhRel != null && iwmRel != null && smhRel < -0.005 && iwmRel < -0.005 ? '板块同步偏弱' : '分化 / 均衡';
    dims.push({
      key: 'sector',
      label: '板块强弱',
      verdict,
      tone: smhRel != null && smhRel > 0.005 ? 'up' : smhRel != null && smhRel < -0.005 ? 'down' : 'flat',
      evidence: [
        smh5 != null ? `SMH 5 日 ${pct(smh5)}` : 'SMH 数据缺失',
        smhRel != null ? `SMH 相对 QQQ 5 日 ${pct(smhRel)}` : null,
        iwmRel != null ? `IWM 相对 SPY 5 日 ${pct(iwmRel)}` : null,
      ].filter(Boolean),
    });
  }
  {
    const p = qqqAtrPctile;
    const verdict = p == null ? '未知' : p <= 0.25 ? '波动压缩' : p >= 0.8 ? '波动扩张' : '波动正常';
    dims.push({
      key: 'volatility',
      label: '波动状态',
      verdict,
      tone: p == null ? 'flat' : p <= 0.25 ? 'cool' : p >= 0.8 ? 'warn' : 'flat',
      evidence: [
        p != null ? `QQQ ATR 分位 ${num(p * 100, 0)}%` : 'QQQ ATR 分位缺失',
        vixPct != null ? `VIX 分位 ${num(vixPct * 100, 0)}%` : null,
        vix5 != null ? `VIX 5 日 ${pct(vix5, 1)}` : null,
      ].filter(Boolean),
    });
  }

  let invalidations;
  if (key === 'risk_on') {
    invalidations = ['QQQ 5 日收益转负且 VIX 上行 → 风险偏好判断失效', 'BTC 与 QQQ 同步跌破 EMA20 → 风险资产共振转弱'];
  } else if (key === 'risk_off') {
    invalidations = ['QQQ 与 BTC 同时收复 5 日跌幅且 VIX 回落 → 避险判断失效', 'HYG 重新走强而 VIX 走低 → 信用端先修复'];
  } else if (key === 'compression') {
    invalidations = ['任一主要资产 ATR 分位升破 75% 并放量突破 → 压缩状态结束', 'VIX 快速抬升 → 压缩转为风险事件'];
  } else {
    invalidations = ['QQQ 与 BTC 5 日方向重新一致 → 重新评估风险环境', 'VIX 单边变化超过 30% → 环境可能需要重定价'];
  }

  const asOf = {};
  for (const [k, x] of Object.entries(ctxs)) {
    if (x) asOf[k] = x.rows[x.rows.length - 1].date;
  }
  const asOfDates = Object.values(asOf);
  const aligned = Boolean(commonDate) && asOfDates.every((d) => d === commonDate);

  return {
    key,
    label,
    tone,
    score: round(riskScore, 1),
    evidence,
    counter,
    invalidations,
    dimensions: dims,
    asOf,
    asOfCommon: commonDate,
    aligned,
    inputs: {
      asOfCommon: commonDate, aligned,
      qqq5: round(qqq5), btc5: round(btc5), eth5: round(eth5), vix5: round(vix5),
      dxy5: round(dxy5), hyg5: round(hyg5), us10yBp: round(us10yBp, 0),
      vix: round(vixLast, 2), vixPct: round(vixPct), qqqAtrPctile: round(qqqAtrPctile),
      btcQqqCorr30,
    },
  };
}

function buildOpportunities(strat, biasMap, regime) {
  const triggered = [];
  const triggeredSymbols = new Set();
  for (const s of strat.strategies || []) {
    if (!s.stats) continue;
    for (const c of s.current || []) {
      const b = biasMap.get(c.symbol);
      const aligned = b && b.bias.key !== 'neutral'
        ? (c.direction === 'long' ? b.score > 0 : b.score < 0)
        : null;
      const conflict = aligned === false;
      const weak = c.expR == null || c.expR <= 0;
      const regimeSupport = regime.key === 'risk_on' && c.direction === 'long'
        || regime.key === 'risk_off' && c.direction === 'short';
      const reasons = [
        `策略 ${s.id.toUpperCase()}「${s.name}」当日收盘触发`,
        c.regime ? `触发时状态：${STATE_TEXT[c.regime] || c.regime}` : null,
        b ? `当前偏置：${b.bias.label}（评分 ${b.score}）` : null,
        regimeSupport ? `市场环境 ${regime.label} 与方向一致` : null,
      ].filter(Boolean);
      if (b) reasons.push(...b.evidence.slice(0, 2));
      triggeredSymbols.add(c.symbol);
      triggered.push({
        id: `t-${s.id}-${c.symbol}`,
        state: conflict ? 'conflict' : 'triggered',
        stateLabel: conflict ? '信号与偏置冲突' : '触发入场',
        symbol: c.symbol,
        name: c.name,
        direction: c.direction,
        strategyId: s.id,
        strategyName: s.name,
        category: s.category,
        status: s.status,
        bias: b ? b.bias : null,
        conflict,
        weak,
        reasons: reasons.slice(0, 5),
        waiting: [
          `入场时点：信号次日开盘（日线收盘确认，非盘中触发）`,
          `止损 ${num(c.stop)}（1.5 ATR）`,
          `目标 ${num(c.target)}（2R），最长 10 根日线`,
        ],
        invalidation: [
          ...(s.invalidation || []),
          ...(b ? [b.invalidation] : []),
        ].slice(0, 3),
        stats: { trades: c.trades, win: c.win, expR: c.expR, testExpR: c.testExpR },
        levels: { close: c.close, stop: c.stop, target: c.target },
        score: round((conflict ? 0.5 : 3) - (weak ? 1 : 0) + Math.max(0, c.expR || 0) * 2 + (regimeSupport ? 0.5 : 0), 2),
      });
    }
  }

  const waiting = [];
  for (const b of biasMap.values()) {
    if (Math.abs(b.score) < 1.5) continue;
    if (triggeredSymbols.has(b.symbol)) continue;
    if (!b.timeframes.find((t) => t.id === '1D' && t.status === 'ok')) continue;
    const candidates = [];
    for (const s of strat.strategies || []) {
      if (!s.stats) continue;
      if (!(s.assets || []).includes(b.symbol)) continue;
      const own = (s.byAsset || []).find((a) => a.symbol === b.symbol);
      const stateOk = !(s.regimes || []).length
        || (b.state && (s.regimes.includes(b.state.key)
          || (b.state.active || []).some((a) => s.regimes.includes(a))));
      candidates.push({ s, own, stateOk });
    }
    if (!candidates.length) continue;
    candidates.sort((a, b2) => (Number(b2.stateOk) - Number(a.stateOk))
      || ((b2.own?.expR ?? -9) - (a.own?.expR ?? -9)));
    const pick = candidates[0];
    if (!pick.stateOk) continue;
    const dir = b.score > 0 ? 'long' : 'short';
    const reasons = [
      `方向偏置：${b.bias.label}（评分 ${b.score}）`,
      ...b.evidence.slice(0, 2),
      `与策略 ${pick.s.id.toUpperCase()}「${pick.s.name}」的适配状态一致`,
    ];
    const regimeSupport = regime.key === 'risk_on' && dir === 'long'
      || regime.key === 'risk_off' && dir === 'short';
    waiting.push({
      id: `w-${pick.s.id}-${b.symbol}`,
      state: 'waiting',
      stateLabel: '等待确认',
      symbol: b.symbol,
      name: b.name,
      direction: dir,
      strategyId: pick.s.id,
      strategyName: pick.s.name,
      category: pick.s.category,
      status: pick.s.status,
      bias: b.bias,
      conflict: false,
      reasons,
      waiting: [`按${dir === 'long' ? '偏多' : '偏空'}方向取对应条款；以下为策略完整入场条件：`]
        .concat((pick.s.entry || []).map((x) => `策略条件：${x}`)).concat([
        dir === 'long'
          ? `失效参考：跌破 EMA20 ${num(b.levels.ema20)} 或 20 日低点 ${num(b.levels.low20)}`
          : `失效参考：站上 EMA20 ${num(b.levels.ema20)} 或 20 日高点 ${num(b.levels.high20)}`,
      ]),
      invalidation: [
        ...(pick.s.invalidation || []),
        b.invalidation,
      ].slice(0, 3),
      stats: pick.own ? {
        trades: pick.own.trades, win: pick.own.win, expR: pick.own.expR, testExpR: pick.own.testExpR,
      } : null,
      levels: null,
      score: round(Math.abs(b.score) * 0.6 + (pick.own?.expR > 0 ? 1 : 0) + (regimeSupport ? 0.5 : 0), 2),
    });
  }

  const all = [...triggered, ...waiting].sort((a, b) => b.score - a.score);
  return { all, triggered, waiting };
}

// 近期（≤10 日）策略触发的结果复盘：次日开盘入场，止损/目标按 1.5 ATR / 2R，先止损后目标
function buildRecent(strat, ctxs) {
  const rows = [];
  for (const s of strat.strategies || []) {
    for (const r of s.recent || []) {
      if (r.daysAgo > 10) continue;
      const x = ctxs[r.symbol];
      if (!x) continue;
      const i = x.rows.findIndex((row) => row.date === r.date);
      if (i < 0) continue;
      const atr = x.atrAbs[i];
      if (!(atr > 0)) continue;
      const entryIdx = i + 1;
      const stopDist = STOP_ATR * atr;
      let outcome = 'pending';
      let rNow = null;
      if (entryIdx < x.rows.length) {
        const entry = x.rows[entryIdx].o != null ? x.rows[entryIdx].o : x.c[entryIdx];
        const stop = r.direction === 'long' ? entry - stopDist : entry + stopDist;
        const target = r.direction === 'long' ? entry + TARGET_R * stopDist : entry - TARGET_R * stopDist;
        let done = false;
        for (let j = entryIdx; j <= Math.min(entryIdx + MAX_BARS - 1, x.rows.length - 1); j += 1) {
          const hitStop = r.direction === 'long' ? x.l[j] <= stop : x.h[j] >= stop;
          if (hitStop) {
            outcome = 'stopped';
            rNow = -1;
            done = true;
            break;
          }
          const hitTarget = r.direction === 'long' ? x.h[j] >= target : x.l[j] <= target;
          if (hitTarget) {
            outcome = 'target';
            rNow = TARGET_R;
            done = true;
            break;
          }
        }
        if (!done) {
          const last = x.c[x.rows.length - 1];
          outcome = 'holding';
          rNow = ((last - entry) / stopDist) * (r.direction === 'long' ? 1 : -1);
        }
      }
      rows.push({
        strategyId: s.id,
        strategyName: s.name,
        symbol: r.symbol,
        name: r.name,
        direction: r.direction,
        date: r.date,
        daysAgo: r.daysAgo,
        outcome,
        rNow: round(rNow, 2),
        stats: { trades: r.trades, win: r.win, expR: r.expR },
      });
    }
  }
  rows.sort((a, b) => a.daysAgo - b.daysAgo);
  return rows.slice(0, 12);
}

function loadLedger() {
  try {
    const raw = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
    if (Array.isArray(raw?.entries)) return raw;
  } catch (_err) { /* first run */ }
  return { entries: [] };
}

function saveLedger(ledger) {
  try {
    fs.mkdirSync(path.dirname(LEDGER_PATH), { recursive: true });
    fs.writeFileSync(LEDGER_PATH, JSON.stringify(ledger));
  } catch (_err) { /* best effort */ }
}

function updateLedger(biases, regime, history) {
  const ledger = loadLedger();
  const seen = new Set(ledger.entries.map((e) => `${e.d}|${e.s}`));
  let appended = 0;
  for (const b of biases) {
    const key = `${b.date}|${b.symbol}`;
    if (seen.has(key)) continue;
    ledger.entries.push({
      d: b.date,
      s: b.symbol,
      b: b.bias.key,
      sc: b.score,
      r: regime.key,
      c: b.close,
    });
    seen.add(key);
    appended += 1;
  }
  let evaluatedNow = 0;
  for (const e of ledger.entries) {
    if (e.f != null) continue;
    const rows = history.series[e.s];
    if (!rows) continue;
    const i = rows.findIndex((row) => row.date === e.d);
    if (i < 0 || i + 5 >= rows.length) continue;
    const base = rows[i].c;
    if (!(base > 0)) continue;
    const fwd = rows[i + 5].c / base - 1;
    e.f = round(fwd);
    const dir = e.b === 'long' || e.b === 'strong_long' ? 1 : e.b === 'short' || e.b === 'strong_short' ? -1 : 0;
    e.h = dir === 0 ? null : Math.sign(fwd) === dir;
    evaluatedNow += 1;
  }
  if (ledger.entries.length > LEDGER_MAX) ledger.entries = ledger.entries.slice(-LEDGER_MAX);
  if (appended || evaluatedNow) saveLedger(ledger);

  const evaluated = ledger.entries.filter((e) => e.f != null);
  const withDir = evaluated.filter((e) => e.h != null);
  const hits = withDir.filter((e) => e.h).length;
  const byBias = [];
  for (const [key, label] of [['strong_long', '强多'], ['long', '偏多'], ['short', '偏空'], ['strong_short', '强空']]) {
    const own = withDir.filter((e) => e.b === key);
    if (!own.length) continue;
    byBias.push({
      key,
      label,
      samples: own.length,
      hitRate: round(own.filter((e) => e.h).length / own.length, 3),
    });
  }
  return {
    recorded: ledger.entries.length,
    evaluated: evaluated.length,
    directional: withDir.length,
    hitRate: withDir.length ? round(hits / withDir.length, 3) : null,
    byBias,
    appended,
    evaluatedNow,
    note: '每次构建记录当日各资产偏置快照（日期、收盘、评分、风险环境）；满 5 根日线后按第 5 根收盘相对快照日收盘的方向评估命中。样本内累计，不等同实盘跟踪。',
  };
}

async function buildDecisionPayload(force) {
  const now = Date.now();
  if (!force && payloadCache.payload && now - payloadCache.at < PAYLOAD_TTL_MS) return payloadCache.payload;
  const history = await getHistory(false);
  const strategy = await buildStrategyPayload(false);
  if (!strategy.available) return { available: false, error: strategy.error || '策略库不可用', warnings: history.warnings || [] };

  const ctxs = {};
  for (const f of FOCUS) {
    const rows = history.series[f.key];
    if (rows && rows.length >= 300) ctxs[f.key] = buildContext(rows, f.key);
  }
  for (const key of ['VIX', 'US10Y', 'DXY', 'SPY', 'TLT', 'HYG']) {
    const rows = history.series[key];
    if (rows && rows.length >= 300 && !ctxs[key]) ctxs[key] = buildContext(rows, key);
  }
  if (Object.keys(ctxs).length < 3) {
    return { available: false, error: '可用日线资产不足 3 个', warnings: history.warnings || [] };
  }

  const biases = [];
  for (const f of FOCUS) {
    const x = ctxs[f.key];
    if (!x) continue;
    const i = x.rows.length - 1;
    const b = biasAt(x, i);
    if (!b) continue;
    biases.push({
      symbol: f.key,
      name: f.name,
      cls: f.cls,
      date: x.rows[i].date,
      close: b.levels.close,
      bias: b.band,
      score: b.score,
      state: b.state,
      evidence: b.evidence,
      counter: b.counter,
      invalidation: b.invalidation,
      levels: b.levels,
      confidence: biasHistory(x),
      timeframes: [
        { id: '1D', status: 'ok' },
        { id: '4H', status: 'missing' },
        { id: '1H', status: 'missing' },
      ],
    });
  }
  if (!biases.length) {
    return { available: false, error: '偏置计算失败：日线特征不足', warnings: history.warnings || [] };
  }
  biases.sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
  const biasMap = new Map(biases.map((b) => [b.symbol, b]));

  const regime = buildRegime(ctxs);
  const opps = buildOpportunities(strategy, biasMap, regime);
  const recent = buildRecent(strategy, ctxs);
  const blocked = (strategy.strategies || [])
    .filter((s) => s.status && s.status.key === 'external')
    .map((s) => ({
      id: s.id, name: s.name, category: s.category, status: s.status,
      note: s.params?.note || '外部数据缺失', evidence: s.evidence || null,
    }));

  const ledger = updateLedger(biases, regime, history);
  let windowFrom = null;
  let windowTo = null;
  for (const rows of Object.values(history.series || {})) {
    if (!rows || !rows.length) continue;
    if (!windowFrom || rows[0].date < windowFrom) windowFrom = rows[0].date;
    if (!windowTo || rows[rows.length - 1].date > windowTo) windowTo = rows[rows.length - 1].date;
  }

  const notes = [
    '本页是决策层，不新增策略统计：偏置由日线 EMA20/EMA50、动量、RSI、区间位置与量能规则打分，历史命中率为同一规则样本内回测。',
    `跨资产环境统一按共同可用日 ${regime.asOfCommon} 对齐，避免 BTC 周末与美股休市造成“不同时间直接比较”；各资产偏置仍用各自最后交易日。`,
    '目前只有日线（1D）数据：4H/1H 与盘中触发标记为未接入，不用日线数据伪造多周期共振。',
    '机会必须关联策略库模板；触发=当日日线信号，等待=方向偏置已形成但策略条件未满足，不做主观加戏。',
    'NVDA 自 2019 年起为纳斯达克历史日线；黄金用 GLD 代理 XAU，不是现货 XAUUSD。',
    'BTC 为 UTC 日，ETF/美股为交易所交易日，宏观序列为 FRED 日度值，时间戳不一致处已按日期对齐。',
    '最新一根日线可能尚未收盘，偏置与机会会随收盘变化；所有判断保留当日快照，便于后续复盘。',
    '台账为研究记录，不含滑点、容量与资金管理；不构成投资建议。',
    ...(history.warnings || []),
    ...(biases.some((b) => b.symbol === 'NVDA') ? [] : ['NVDA 历史日线不可用：偏置与机会中暂缺英伟达。']),
  ];

  const payload = {
    available: true,
    updatedAt: now,
    historyFetchedAt: history.fetchedAt,
    window: { from: windowFrom, to: windowTo },
    regime,
    biases,
    opportunities: opps.all.slice(0, 8),
    counts: {
      triggered: opps.triggered.length,
      waiting: opps.waiting.length,
      conflict: opps.triggered.filter((o) => o.conflict).length,
    },
    recent,
    blocked,
    ledger,
    notes,
  };
  payloadCache = { at: now, payload };
  return payload;
}

module.exports = { buildDecisionPayload };
