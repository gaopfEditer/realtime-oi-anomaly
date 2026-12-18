'use strict';

const path = require('path');
const fs = require('fs');

const REGISTRY_PATH = path.join(__dirname, '..', 'config', 'strategy-registry.json');

function num(v, fb = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fb;
}

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

function loadStrategyRegistry() {
  try {
    const raw = fs.readFileSync(REGISTRY_PATH, 'utf8');
    return JSON.parse(raw);
  } catch (_err) {
    return { strategies: [], liquidityTiers: {}, hubDefaults: {} };
  }
}

function liquidityTier(adv24hUsd, oiUsd) {
  const adv = num(adv24hUsd);
  const oi = num(oiUsd);
  if (adv >= 5e8 && oi >= 1e8) return 'T1';
  if (adv >= 1e8 && oi >= 3e7) return 'T2';
  if (adv >= 2e7 && oi >= 5e6) return 'T3';
  return 'T4';
}

function biasAlignsWithJudgment(bias, judgment) {
  if (!judgment || judgment.type === 'neutral') return null;
  const b = String(bias || 'neutral').toLowerCase();
  const dir = judgment.direction;
  if (b === 'long' && dir === 'up') return true;
  if (b === 'short' && dir === 'down') return true;
  if (b === 'neutral') return null;
  if (dir === 'none') return null;
  return false;
}

function pickStrategyById(registry, id) {
  return (registry.strategies || []).find((s) => s.id === id) || null;
}

function buildStrategyRoutes(ctx, registry = loadStrategyRegistry()) {
  const tier = ctx.tier || 'T4';
  const routes = [];
  const vol = pickStrategyById(registry, 'watchlist_volume');
  const s1 = pickStrategyById(registry, 'event_S1');

  if (vol && ctx.watchlist) {
    routes.push({
      id: vol.id,
      fit: 'primary',
      action: vol.action,
      label: vol.label,
      evidence: vol.evidence,
      stats: vol.stats || null,
      constraints: [vol.latency],
    });
  } else if (vol && ctx.anomaly) {
    routes.push({
      id: vol.id,
      fit: 'secondary',
      action: 'observe_after_impulse',
      label: vol.label,
      evidence: vol.evidence,
      stats: vol.stats || null,
      constraints: ['未进观察池时仅作事件后结构参考'],
    });
  }

  if (s1 && ctx.anomaly && (tier === 'T2' || tier === 'T3')) {
    routes.push({
      id: s1.id,
      fit: 'conditional',
      action: s1.action,
      label: s1.label,
      evidence: s1.evidence,
      stats: s1.stats || null,
      constraints: s1.constraints || [],
      eventSide: ctx.anomaly.side === 'up' ? 'surge' : 'dump',
    });
  } else if (s1 && ctx.anomaly && tier === 'T1') {
    routes.push({
      id: s1.id,
      fit: 'blocked',
      action: 'skip_t1',
      label: s1.label,
      evidence: 'liquidityTiers.T1',
      stats: null,
      constraints: ['T1 禁用事件脉冲主逻辑'],
    });
  } else if (s1 && ctx.anomaly && tier === 'T4') {
    routes.push({
      id: s1.id,
      fit: 'blocked',
      action: 'skip_t4',
      label: s1.label,
      evidence: 'liquidityTiers.T4',
      stats: null,
      constraints: ['流动性不足'],
    });
  }

  const jDef = pickStrategyById(registry, 'judgment_overlay');
  if (ctx.judgment && jDef) {
    routes.push({
      id: jDef.id,
      fit: 'context',
      action: jDef.action,
      label: jDef.label,
      evidence: jDef.evidence,
      stats: jDef.stats || null,
      constraints: [],
    });
  }

  return routes;
}

function buildJudgmentBlock(production, options = {}) {
  const mode = options.judgmentMode || 'dual';
  const block = {
    production: production
      ? {
        type: production.type,
        label: production.label,
        direction: production.direction,
        confidence: production.confidence,
        quadrant: production.quadrant,
      }
      : null,
    alignedWithWatchlist: options.alignedWithWatchlist,
  };
  if (mode === 'dual') {
    block.backtestNote =
      '生产 judgeOiSignal 与 backtest-results/judgment 事件回测口径可能不一致；见 GET /api/v1/backtest/judgment';
    block.backtestRef = 'backtest-results/judgment/judgment-strategy.json';
  }
  return block;
}

function buildComposite(ctx, routes, registry = loadStrategyRegistry()) {
  const tier = ctx.tier || 'T4';
  const risks = [];
  const checklist = [];
  let verdict = 'observe';
  let confidence = 50;

  if (tier === 'T4') {
    verdict = 'skip';
    confidence = 35;
    risks.push('T4 流动性：事件脉冲与重仓均不推荐');
  } else if (ctx.watchlist) {
    confidence = clamp(Math.round(num(ctx.watchlist.score) * 0.85 + 15), 30, 92);
    if (ctx.watchlist.stage === 'armed' || ctx.watchlist.stage === 'triggered') verdict = 'engage';
    else verdict = 'observe';
    checklist.push('等 armed + 量能 0.9–1.5x');
    checklist.push('不把 5m 轮询当事件 S1 实盘');
  } else if (ctx.anomaly) {
    confidence = clamp(45 + Math.min(Math.abs(num(ctx.anomaly.oiPct)), 8) * 3, 40, 78);
    verdict = tier === 'T2' || tier === 'T3' ? 'observe' : 'skip';
    checklist.push('异动为线索，可跟观察池结构');
  }

  if (ctx.judgment && ctx.alignedWithWatchlist === false) {
    risks.push('延续/反转判定与观察池偏向不一致');
    confidence = clamp(confidence - 12, 25, 90);
  }

  const hasEvent = routes.some((r) => r.id === 'event_S1' && r.fit === 'conditional');
  if (hasEvent) risks.push('事件 S1 需低延迟；当前为轮询架构');

  const headlineParts = [tier];
  if (ctx.anomaly) {
    headlineParts.push(`OI ${num(ctx.anomaly.oiPct) > 0 ? '增' : '减'} · ${ctx.anomaly.quadrantLabel || '象限见详情'}`);
  }
  if (ctx.watchlist) {
    headlineParts.push(`观察池 ${ctx.watchlist.stage} · ${ctx.watchlist.grade} ${ctx.watchlist.score}分`);
  } else headlineParts.push('未进观察池');
  if (hasEvent) headlineParts.push('S1 仅条件副路由');

  const defaults = registry.hubDefaults || {};
  return {
    verdict,
    confidence,
    headline: headlineParts.join(' · '),
    risks,
    checklist,
    config: {
      philosophy: defaults.philosophy || 'parallel',
      judgmentMode: defaults.judgmentMode || 'dual',
      agentMode: defaults.agentMode || 'deterministic',
    },
  };
}

module.exports = {
  loadStrategyRegistry,
  liquidityTier,
  biasAlignsWithJudgment,
  buildStrategyRoutes,
  buildJudgmentBlock,
  buildComposite,
};
