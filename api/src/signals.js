'use strict';

/*
 * 清算指标 + OI 异动延续/反转判定（纯函数，不依赖网络）
 * -----------------------------------------------------
 * 设计原则：
 * 1. 清算只统计公开强平（Binance allForceOrders / OKX liquidation-orders），
 *    数据缺失时明确降级，不编造。
 * 2. 判定基于可解释的 OI/价格四象限、趋势、资金费率、强平方向与骤增，
 *    输出“延续 / 反转 / 待确认”三态，并给出理由与风险。
 * 3. 判定是风险提示，不是胜率预测。
 */

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

function round(n, digits = 2) {
  const p = 10 ** digits;
  return Math.round(num(n) * p) / p;
}

function fmtUsd(n, { signed = false } = {}) {
  const v = num(n);
  const abs = Math.abs(v);
  const sign = v < 0 ? '-' : signed && v > 0 ? '+' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

function fmtPct(n, digits = 2) {
  const v = num(n);
  return `${v > 0 ? '+' : ''}${v.toFixed(digits)}%`;
}

function fmtFunding(n) {
  const v = num(n);
  return `${v >= 0 ? '+' : ''}${v.toFixed(4)}%`;
}

function normEvent(e) {
  if (!e) return null;
  const notional = num(e.notional);
  const ts = num(e.ts);
  const sideRaw = String(e.side || '').toLowerCase();
  const side = sideRaw === 'long' || sideRaw === 'short' ? sideRaw : null;
  if (!(notional > 0) || !(ts > 0) || !side) return null;
  return {
    price: num(e.price),
    notional,
    side,
    ts,
    exchange: e.exchange || 'unknown',
  };
}

function eventKey(e) {
  return `${e.exchange}|${e.ts}|${e.side}|${Math.round(e.price * 1e8)}|${Math.round(e.notional)}`;
}

/**
 * 聚合一段时间窗内的强平事件。
 * netUsd = 空头强平 − 多头强平：>0 表示空头被挤爆，产生向上买压。
 */
function summarizeLiquidations(events, opts = {}) {
  const now = num(opts.now, Date.now());
  const windowMs = num(opts.windowMs, 60 * 60 * 1000);
  const recentMs = Math.min(num(opts.recentMs, 5 * 60 * 1000), windowMs);
  const from = now - windowMs;
  const fromRecent = now - recentMs;
  const seen = new Set();

  let longUsd = 0;
  let shortUsd = 0;
  let recentLong = 0;
  let recentShort = 0;
  let count = 0;
  let biggest = null;
  const sources = new Set();

  for (const raw of Array.isArray(events) ? events : []) {
    const e = normEvent(raw);
    if (!e || e.ts < from || e.ts > now + 60000) continue;
    const key = eventKey(e);
    if (seen.has(key)) continue;
    seen.add(key);
    count += 1;
    if (e.exchange) sources.add(e.exchange);
    if (e.side === 'long') {
      longUsd += e.notional;
      if (e.ts >= fromRecent) recentLong += e.notional;
    } else {
      shortUsd += e.notional;
      if (e.ts >= fromRecent) recentShort += e.notional;
    }
    if (!biggest || e.notional > biggest.notional) biggest = { ...e };
  }

  const totalUsd = longUsd + shortUsd;
  const recentTotal = recentLong + recentShort;
  const priorTotal = Math.max(0, totalUsd - recentTotal);
  const priorMin = Math.max(1, (windowMs - recentMs) / 60000);
  const priorPerMin = priorTotal / priorMin;
  const recentPerMin = recentTotal / Math.max(1, recentMs / 60000);
  const burstRatio = priorPerMin > 0
    ? recentPerMin / priorPerMin
    : recentTotal > 0 ? 2 : 0;
  const longShare = totalUsd > 0 ? longUsd / totalUsd : 0;
  const shortShare = totalUsd > 0 ? shortUsd / totalUsd : 0;

  return {
    available: totalUsd > 0,
    windowMin: Math.round(windowMs / 60000),
    recentMin: Math.round(recentMs / 60000),
    longUsd: Math.round(longUsd),
    shortUsd: Math.round(shortUsd),
    totalUsd: Math.round(totalUsd),
    netUsd: Math.round(shortUsd - longUsd),
    longSharePct: round(longShare * 100, 1),
    shortSharePct: round(shortShare * 100, 1),
    imbalancePct: round(((shortUsd - longUsd) / Math.max(totalUsd, 1)) * 100, 1),
    dominantSide: totalUsd <= 0
      ? 'none'
      : longShare >= 0.6 ? 'long' : shortShare >= 0.6 ? 'short' : 'balanced',
    count,
    recent5m: {
      longUsd: Math.round(recentLong),
      shortUsd: Math.round(recentShort),
      totalUsd: Math.round(recentTotal),
      netUsd: Math.round(recentShort - recentLong),
    },
    burstRatio: round(burstRatio, 2),
    biggest: biggest ? { ...biggest, notional: Math.round(biggest.notional) } : null,
    sources: [...sources],
    display: {
      long: fmtUsd(longUsd),
      short: fmtUsd(shortUsd),
      total: fmtUsd(totalUsd),
      net: fmtUsd(shortUsd - longUsd, { signed: true }),
    },
    note: totalUsd > 0
      ? `近${Math.round(windowMs / 60000)}分钟公开强平 ${fmtUsd(totalUsd)}（多爆 ${fmtUsd(longUsd)} / 空爆 ${fmtUsd(shortUsd)}）`
      : '近1小时暂无公开强平数据',
  };
}

const QUADRANT_LABELS = Object.freeze({
  oi_up_price_up: 'OI↑价↑',
  oi_up_price_down: 'OI↑价↓',
  oi_down_price_up: 'OI↓价↑',
  oi_down_price_down: 'OI↓价↓',
  flat: 'OI/价格未分化',
});

function quadrantOf(oiPct, pricePct) {
  const oi = num(oiPct);
  const px = num(pricePct);
  if (Math.abs(oi) < 0.15 || Math.abs(px) < 0.03) return 'flat';
  if (oi > 0) return px > 0 ? 'oi_up_price_up' : 'oi_up_price_down';
  return px > 0 ? 'oi_down_price_up' : 'oi_down_price_down';
}

function trendDir(trend) {
  return trend === 'up' || trend === 'down' ? trend : 'unknown';
}

/**
 * 延续 / 反转判定。
 * 输入：OI 变化、价格变化、趋势、资金费率、VWAP 偏离、OI 保留、强平摘要。
 * 输出：type = continuation | reversal | neutral，direction = up | down | none。
 */
function judgeOiSignal(input = {}) {
  const oiPct = num(input.oiPct);
  const pricePct = num(input.pricePct);
  const priceSinceDetectPct = num(input.priceSinceDetectPct);
  const funding = num(input.funding);
  const vwapDistancePct = num(input.vwapDistancePct);
  const retention = input.oiRetentionPct == null ? null : num(input.oiRetentionPct);
  const trend15 = trendDir(input.trend15);
  const trend1h = trendDir(input.trend1h);
  const liq = input.liquidation || null;
  const liqAvailable = !!(liq && num(liq.totalUsd) > 0);
  const quadrant = input.quadrant || quadrantOf(oiPct, pricePct);

  // 主方向：优先价格，其次 OI；价格波动过小时不强行给方向
  const dir = Math.abs(pricePct) >= 0.03
    ? Math.sign(pricePct)
    : Math.abs(oiPct) >= 0.15 ? Math.sign(oiPct) : 0;

  const reasons = [];
  const risks = [];
  let cont = 0;
  let rev = 0;
  let subtype = '';

  if (quadrant === 'oi_up_price_up') {
    cont += 18;
    reasons.push(`OI ${fmtPct(oiPct)} 与价格 ${fmtPct(pricePct)} 同向，新仓推动上涨`);
  } else if (quadrant === 'oi_up_price_down') {
    cont += 18;
    reasons.push(`OI ${fmtPct(oiPct)} 与价格 ${fmtPct(pricePct)} 逆向，新空进场压制`);
  } else if (quadrant === 'oi_down_price_up') {
    cont += 10;
    subtype = 'short_covering';
    reasons.push(`OI ${fmtPct(oiPct)} 收缩而价格上行，偏向空头回补，延续性强于下跌趋势但弱于增仓上涨`);
  } else if (quadrant === 'oi_down_price_down') {
    cont += 10;
    subtype = 'long_unwind';
    reasons.push(`OI ${fmtPct(oiPct)} 收缩而价格下行，偏向多头减仓/止损，注意跌势末端`);
  } else {
    risks.push('OI 与价格变化均较小，方向证据不足');
  }

  const against = dir > 0 ? 'down' : 'up';
  const trendName = dir > 0 ? 'up' : 'down';
  const tHits = [trend15, trend1h].filter((t) => t === trendName).length;
  const tAgainst = [trend15, trend1h].filter((t) => t === against).length;
  if (dir !== 0) {
    if (tHits === 2) {
      cont += 14;
      reasons.push(`15m/1h 趋势与异动方向一致（${trendName === 'up' ? '偏多' : '偏空'}）`);
    } else if (tHits === 1) {
      cont += 6;
    }
    if (tAgainst === 2) {
      rev += 14;
      risks.push('15m/1h 趋势与异动方向相反，属于逆势运行');
    } else if (tAgainst === 1) {
      rev += 6;
    }
  }

  if (dir > 0) {
    if (funding >= 0.06) {
      rev += 16;
      subtype = subtype || 'long_crowded';
      risks.push(`资金费率 ${fmtFunding(funding)}，多头拥挤，追多易遇反转`);
    } else if (funding <= -0.03) {
      cont += 6;
      reasons.push(`资金费率 ${fmtFunding(funding)}，空头付费，利于继续挤空`);
    }
  } else if (dir < 0) {
    if (funding <= -0.06) {
      rev += 16;
      subtype = subtype || 'short_crowded';
      risks.push(`资金费率 ${fmtFunding(funding)}，空头拥挤，追空易遇反弹`);
    } else if (funding >= 0.03) {
      cont += 6;
      reasons.push(`资金费率 ${fmtFunding(funding)}，多头付费，利于继续下行`);
    }
  }

  if (liqAvailable) {
    const netShare = (num(liq.shortUsd) - num(liq.longUsd)) / Math.max(num(liq.totalUsd), 1);
    const liqPush = clamp(netShare * 26, -26, 26);
    const pushDir = Math.sign(liqPush);
    if (liq.dominantSide === 'long') {
      reasons.push(`近${liq.windowMin}分钟多爆 ${liq.display.long}，强平卖出形成下行压力`);
    } else if (liq.dominantSide === 'short') {
      reasons.push(`近${liq.windowMin}分钟空爆 ${liq.display.short}，强平买入形成上行压力`);
    }
    if (dir !== 0 && pushDir !== 0) {
      if (pushDir === dir) {
        cont += Math.abs(liqPush) * 0.6;
      } else {
        rev += Math.abs(liqPush) * 0.7;
        risks.push('强平方向与价格异动相反，存在被动平仓后的反向拉扯');
      }
    }
    if (num(liq.burstRatio) >= 3 && num(liq.recent5m && liq.recent5m.totalUsd) >= 2e5) {
      const burstDir = Math.sign(num(liq.recent5m.netUsd));
      if (dir !== 0 && burstDir === dir) {
        rev += 30;
        cont = Math.max(0, cont - 6);
        subtype = dir > 0 ? 'short_squeeze' : 'long_capitulation';
        risks.push(`近${liq.recentMin}分钟强平骤增至 ${liq.burstRatio}x，踩踏后容易反抽/衰竭`);
      } else {
        cont += 6;
      }
    }
  } else {
    risks.push('暂无公开强平数据，判定置信度下调');
  }

  if (dir > 0) {
    if (vwapDistancePct > 2) {
      rev += 8;
      risks.push(`现价高于 VWAP ${vwapDistancePct.toFixed(2)}%，追多性价比下降`);
    }
    if (priceSinceDetectPct > 3) {
      rev += 6;
      risks.push(`侦测后已上涨 ${priceSinceDetectPct.toFixed(2)}%，存在回落风险`);
    }
  } else if (dir < 0) {
    if (vwapDistancePct < -2) {
      rev += 8;
      risks.push(`现价低于 VWAP ${vwapDistancePct.toFixed(2)}%，追空性价比下降`);
    }
    if (priceSinceDetectPct < -3) {
      rev += 6;
      risks.push(`侦测后已下跌 ${priceSinceDetectPct.toFixed(2)}%，存在反抽风险`);
    }
  }

  if (retention != null) {
    if (retention >= 70) {
      cont += 8;
      reasons.push(`OI 结构保留 ${retention.toFixed(0)}%，杠杆尚未离场`);
    } else if (retention < 35) {
      rev += 8;
      risks.push(`OI 结构仅保留 ${retention.toFixed(0)}%，异动已回吐，延续性弱`);
    }
  }

  const diff = cont - rev;
  let type = 'neutral';
  if (dir !== 0 && diff >= 14) type = 'continuation';
  else if (dir !== 0 && diff <= -14) type = 'reversal';

  let confidence = Math.round(clamp(38 + Math.abs(diff) * 1.25, 0, 88));
  if (!liqAvailable) confidence = Math.min(confidence, 64);
  if (type === 'neutral') confidence = Math.min(confidence, 56);

  const direction = type === 'neutral'
    ? 'none'
    : type === 'continuation' ? trendName : (dir > 0 ? 'down' : 'up');

  let label = '方向待确认';
  if (type === 'continuation') label = direction === 'up' ? '延续上涨' : '延续下跌';
  else if (type === 'reversal') label = direction === 'up' ? '反转上涨' : '反转下跌';

  if (type === 'continuation' && subtype === 'short_covering') label = '空头回补 · 上行';
  if (type === 'continuation' && subtype === 'long_unwind') label = '多头减仓 · 下行';
  if (type === 'reversal' && subtype === 'long_capitulation') label = '多头踩踏 · 反抽';
  if (type === 'reversal' && subtype === 'short_squeeze') label = '空头踩踏 · 回落';

  const playbook = {
    'continuation-up': '顺势回踩 VWAP/触发位再考虑，不追第一根',
    'continuation-down': '顺势反弹至 VWAP/触发位再考虑，不追第一根',
    'reversal-up': '等价格重新站回 VWAP 或前高，确认后再看',
    'reversal-down': '等价格跌破 VWAP 或前低，确认后再看',
    'neutral': '等待 OI 与价格给出同向证据',
  }[`${type === 'neutral' ? 'neutral' : `${type}-${direction}`}`] || '等待确认';

  return {
    type,
    direction,
    label,
    confidence,
    continuationScore: round(cont, 1),
    reversalScore: round(rev, 1),
    quadrant,
    quadrantLabel: QUADRANT_LABELS[quadrant] || QUADRANT_LABELS.flat,
    subtype: subtype || null,
    dataQuality: liqAvailable ? 'liq+oi' : 'oi-only',
    liquidationSide: liqAvailable ? liq.dominantSide : 'unknown',
    liqAvailable,
    playbook,
    reasons: reasons.slice(0, 6),
    risks: risks.slice(0, 6),
  };
}

module.exports = {
  summarizeLiquidations,
  judgeOiSignal,
  quadrantOf,
  QUADRANT_LABELS,
  fmtUsd,
  fmtPct,
  fmtFunding,
};
