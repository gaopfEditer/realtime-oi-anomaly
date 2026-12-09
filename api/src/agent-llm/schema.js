'use strict';

const DISCLAIMER = '本报告用于本地研究与技术验证，不是投资建议；confidence 是模型对判断的主观置信度，不是胜率，research_priority 是研究优先级，不是仓位建议。';

const MARKET_DIRECTIONS = ['bullish', 'bearish', 'neutral', 'mixed'];
const BIAS_DIRECTIONS = ['long', 'short', 'neutral'];
const OPP_STATUS = ['confirmed', 'waiting_confirmation', 'no_trade', 'insufficient_data'];
const PRIORITIES = ['A', 'B', 'C', 'D'];
const PRIORITY_RANK = { A: 4, B: 3, C: 2, D: 1 };
const STATUS_MAP = {
  waiting: 'waiting_confirmation',
  waiting_confirmation: 'waiting_confirmation',
  pending: 'waiting_confirmation',
  triggered: 'confirmed',
  confirmed: 'confirmed',
  none: 'no_trade',
  no_opportunity: 'no_trade',
  no_trade: 'no_trade',
  insufficient_data: 'insufficient_data',
  invalid: 'insufficient_data',
};
const DIRECTION_MAP = {
  bullish: 'long',
  long: 'long',
  buy: 'long',
  bearish: 'short',
  short: 'short',
  sell: 'short',
  neutral: 'neutral',
  none: 'neutral',
};
const MARKET_DIR_MAP = {
  bullish: 'bullish',
  bearish: 'bearish',
  neutral: 'neutral',
  mixed: 'mixed',
  long: 'bullish',
  short: 'bearish',
  range: 'neutral',
  divergent: 'mixed',
};

function str(v, max = 800) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
}

function strings(v, max = 8, len = 400) {
  if (!Array.isArray(v)) return [];
  return v.map((x) => str(x, len)).filter(Boolean).slice(0, max);
}

function confidence(v) {
  let n = typeof v === 'number' ? v : parseFloat(String(v == null ? '' : v));
  if (!Number.isFinite(n)) return null;
  if (n > 1 && n <= 100) n /= 100;
  return Math.max(0, Math.min(1, Math.round(n * 1000) / 1000));
}

function extractJson(text) {
  if (text && typeof text === 'object' && !Array.isArray(text)) return text;
  const raw = String(text == null ? '' : text).trim();
  if (!raw) throw new Error('模型返回为空');
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  try {
    return JSON.parse(candidate);
  } catch (_err) {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(candidate.slice(start, end + 1));
    throw new Error('模型输出不是合法 JSON');
  }
}

function normalizeKeyLevels(raw, ctx, issues) {
  const allowed = Array.isArray(ctx.price_structure && ctx.price_structure.key_levels)
    ? ctx.price_structure.key_levels.filter((l) => Number.isFinite(Number(l.value)))
    : [];
  const list = Array.isArray(raw) ? raw.slice(0, 8) : [];
  const out = [];
  for (const item of list) {
    if (item == null) continue;
    if (typeof item === 'string') {
      out.push({ label: str(item, 120), value: null, source: 'text_unverified', verified: false });
      issues.push(`关键价位「${str(item, 60)}」未绑定上下文数值，标记未核验`);
      continue;
    }
    const label = str(item.label || item.name || item.type, 120);
    const value = Number(item.value != null ? item.value : item.level);
    if (!Number.isFinite(value)) {
      if (label) out.push({ label, value: null, source: 'text_unverified', verified: false });
      continue;
    }
    const match = allowed.find((l) => Math.abs(Number(l.value) - value) / Math.max(1e-9, Math.abs(Number(l.value))) <= 0.002);
    if (match) {
      out.push({ label: label || match.label, value, source: `context:${match.label}`, verified: true });
    } else {
      out.push({ label: label || '未命名价位', value, source: 'model_unverified', verified: false });
      issues.push(`关键价位 ${value} 未在上下文中找到同值记录，标记未核验`);
    }
  }
  return out;
}

function normalizeMarketView(raw) {
  const x = raw && typeof raw === 'object' ? raw : {};
  const direction = MARKET_DIR_MAP[String(x.direction || '').toLowerCase()] || 'neutral';
  return {
    direction: MARKET_DIRECTIONS.includes(direction) ? direction : 'neutral',
    confidence: confidence(x.confidence),
    evidence: strings(x.evidence || x.supporting_evidence, 8),
    risks: strings(x.risks || x.contradicting_evidence, 8),
    watch_conditions: strings(x.watch_conditions, 6),
    invalidations: strings(x.invalidations || x.invalidation, 6),
  };
}

function normalizeAssetBias(raw, ctx, issues) {
  const x = raw && typeof raw === 'object' ? raw : {};
  const dir = DIRECTION_MAP[String(x.direction || '').toLowerCase()] || 'neutral';
  const tfRaw = x.timeframe_bias && typeof x.timeframe_bias === 'object' ? x.timeframe_bias : {};
  const timeframe_bias = {};
  for (const tf of ['1D', 'W1', '4H', '1H', '15m']) {
    const v = tfRaw[tf];
    if (v == null) {
      timeframe_bias[tf] = ctx.timeframes && ctx.timeframes[tf] && ctx.timeframes[tf].status === 'missing' ? 'unavailable' : 'unknown';
    } else {
      timeframe_bias[tf] = MARKET_DIR_MAP[String(v).toLowerCase()] || 'unknown';
    }
  }
  return {
    asset: ctx.asset,
    direction: BIAS_DIRECTIONS.includes(dir) ? dir : 'neutral',
    timeframe_bias,
    structure: str(x.structure, 120) || null,
    confidence: confidence(x.confidence),
    reasons: strings(x.reasons, 8),
    risks: strings(x.risks, 8),
    key_levels: normalizeKeyLevels(x.key_levels, ctx, issues),
    invalidation: strings(x.invalidation || x.invalidations, 8),
  };
}

function normalizeOpportunities(raw, ctx, issues) {
  const knownStrategies = new Set((ctx.strategy_signals || []).map((s) => String(s.id || '').toLowerCase()));
  const list = Array.isArray(raw) ? raw.slice(0, 3) : [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const direction = DIRECTION_MAP[String(item.direction || '').toLowerCase()] || 'neutral';
    const status = STATUS_MAP[String(item.status || '').toLowerCase()] || 'insufficient_data';
    const priorityRaw = str(item.research_priority || item.priority, 2).toUpperCase();
    const research_priority = PRIORITIES.includes(priorityRaw) ? priorityRaw : 'C';
    const strategyIds = (Array.isArray(item.strategy_ids) ? item.strategy_ids : [])
      .map((s) => String(s || '').toLowerCase())
      .filter((s) => {
        if (!s) return false;
        if (knownStrategies.has(s)) return true;
        issues.push(`机会引用了上下文未出现的策略 ${s}，已移除`);
        return false;
      })
      .slice(0, 5);
    const confirmations = (Array.isArray(item.confirmations) ? item.confirmations : [])
      .slice(0, 8)
      .map((c) => {
        if (typeof c === 'string') return { type: 'condition', condition: str(c, 400), status: 'pending', rule_id: null };
        if (!c || typeof c !== 'object') return null;
        return {
          type: str(c.type, 60) || 'condition',
          condition: str(c.condition, 400),
          status: str(c.status, 40) || 'pending',
          rule_id: c.rule_id == null ? null : str(c.rule_id, 80),
        };
      })
      .filter((c) => c && c.condition);
    const evidenceIds = (Array.isArray(item.evidence_ids) ? item.evidence_ids : [])
      .map((s) => String(s || ''))
      .filter((id) => {
        if (!id) return false;
        if (ctx.evidence_index && Object.prototype.hasOwnProperty.call(ctx.evidence_index, id)) return true;
        issues.push(`证据引用 ${id} 不在上下文中，已移除`);
        return false;
      })
      .slice(0, 12);
    out.push({
      asset: ctx.asset,
      direction,
      strategy_ids: strategyIds,
      status,
      research_priority,
      reasons: strings(item.reasons, 8),
      confirmations,
      entry_conditions: strings(item.entry_conditions, 8),
      stop_condition: strings(item.stop_condition, 8),
      invalidation: strings(item.invalidation || item.invalidations, 8),
      evidence_ids: evidenceIds,
      expires_at: item.expires_at == null ? null : str(item.expires_at, 60),
    });
  }
  if (out.length > 1) {
    const seen = new Set();
    return out.filter((o) => {
      const k = `${o.direction}|${o.status}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }
  return out;
}

function validateReport(raw, ctx) {
  const issues = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, issues: ['输出不是 JSON 对象'], report: null };
  }
  const summary = str(raw.summary, 4000);
  if (!summary) issues.push('summary 为空');
  if (!raw.asset_bias || typeof raw.asset_bias !== 'object') issues.push('缺少 asset_bias');
  if (!Array.isArray(raw.opportunities)) issues.push('缺少 opportunities 数组');
  const report = {
    version: 1,
    asset: ctx.asset,
    summary,
    market_view: normalizeMarketView(raw.market_view),
    asset_bias: normalizeAssetBias(raw.asset_bias, ctx, issues),
    opportunities: normalizeOpportunities(raw.opportunities, ctx, issues),
    data_gaps: strings(raw.data_gaps, 12),
    research_notes: strings(raw.research_notes, 12),
    disclaimer: DISCLAIMER,
  };
  if (!report.market_view.confidence && report.market_view.confidence !== 0) {
    issues.push('market_view.confidence 缺失或非法');
  }
  if (report.asset_bias.confidence == null) issues.push('asset_bias.confidence 缺失或非法');
  if (!report.asset_bias.reasons.length) issues.push('asset_bias.reasons 为空');
  if (!report.opportunities.length) {
    report.research_notes.push('模型未输出机会；若无规则触发，保持无机会是允许的。');
  }
  const fatal = !summary || !raw.asset_bias || !Array.isArray(raw.opportunities);
  return { ok: !fatal, issues, report };
}

function capPriority(priority, cap) {
  const p = PRIORITY_RANK[priority] || 0;
  const c = PRIORITY_RANK[cap] || 0;
  if (!c) return { priority: priority || 'C', cap: null, capped: false };
  if (p && p <= c) return { priority, cap, capped: false };
  return { priority: cap, cap, capped: true };
}

function applyPriorityCaps(report, ctx) {
  const baseline = ctx.deterministic_priority || null;
  const out = JSON.parse(JSON.stringify(report));
  const caps = [];
  for (const opp of out.opportunities) {
    let cap = baseline && baseline.grade ? baseline.grade : 'C';
    const reasons = [];
    if (baseline && baseline.grade) reasons.push(`确定性基线评级 ${baseline.grade}`);
    else reasons.push('没有规则级机会，AI 单独提出的机会封顶 C');
    if (!opp.strategy_ids.length) {
      cap = PRIORITY_RANK.C < PRIORITY_RANK[cap] ? 'C' : cap;
      reasons.push('没有引用上下文中的策略');
    }
    if (opp.evidence_ids.length < 2) {
      if (PRIORITY_RANK.B < PRIORITY_RANK[cap]) cap = 'B';
      reasons.push('独立证据少于 2 项');
    }
    if (ctx.data_quality && ctx.data_quality.stale) {
      if (PRIORITY_RANK.B < PRIORITY_RANK[cap]) cap = 'B';
      reasons.push('行情快照过期');
    }
    const before = opp.research_priority;
    const applied = capPriority(before, cap);
    opp.research_priority = applied.priority;
    opp.priority_cap = applied.cap;
    opp.priority_capped = applied.capped;
    if (applied.capped) opp.reasons.push(`研究优先级由 ${before} 封顶为 ${applied.priority}：${reasons.join('；')}`);
    caps.push({ direction: opp.direction, before, after: applied.priority, cap: applied.cap, capped: applied.capped, reasons });
  }
  return { report: out, caps };
}

module.exports = {
  DISCLAIMER,
  extractJson,
  validateReport,
  applyPriorityCaps,
  confidence,
  strings,
  str,
};
