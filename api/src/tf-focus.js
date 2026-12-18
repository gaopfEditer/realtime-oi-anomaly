'use strict';

const { loadSeries, loadUniverse } = require('./opportunity-scan');
const { judgeOiSignal } = require('./signals');
const {
  describeMorphology,
  describeVolume,
  describeOi,
  anomaliesOf,
  assetKind,
  tfFor,
} = require('./card-analyst');

const CRYPTO_TFS = ['15m', '1h', '4h', '1d'];
const TRADFI_TFS = ['1h', '4h', '1d', '1w'];
const TF_RANK = { '15m': 1, '1h': 2, '4h': 3, '1d': 4, '1w': 5 };

function biasFromStructure(morphology, volume) {
  const lab = morphology?.label || '区间震荡';
  let score = 0;
  if (lab.includes('偏多') || lab === '向上突破') score += 2;
  else if (lab.includes('偏空') || lab === '向下突破') score -= 2;
  else if (lab === '区间震荡') score = 0;

  if (volume?.available) {
    if (volume.ratio >= 1.25) {
      if (volume.priceUp === true) score += 1;
      else if (volume.priceUp === false) score -= 1;
    }
    if (volume.ratio <= 0.55) score *= 0.85;
  }

  const notes = [...(morphology?.notes || [])].slice(0, 4);
  if (morphology?.notes?.some((n) => n.includes('假突破'))) score -= 1;
  if (morphology?.notes?.some((n) => n.includes('假跌破'))) score += 1;

  let bias = 'neutral';
  if (score >= 2) bias = 'bullish';
  else if (score <= -2) bias = 'bearish';
  const label = bias === 'bullish' ? '偏多' : bias === 'bearish' ? '偏空' : '中性';
  return { bias, label, score, notes };
}

function judgmentFromOi(oi, morphology) {
  if (!oi?.available) return null;
  const lastMorphPct = 0;
  const j = judgeOiSignal({
    oiPct: oi.oiDeltaPct || 0,
    pricePct: oi.pricePct || lastMorphPct,
    trend15: morphology?.label?.includes('偏多') ? 'up' : morphology?.label?.includes('偏空') ? 'down' : 'unknown',
    trend1h: 'unknown',
  });
  return {
    type: j.type,
    label: j.label,
    confidence: j.confidence,
    direction: j.direction,
  };
}

async function analyzeOneTf(symbol, tf, card, universe) {
  const asset = assetKind(symbol, universe);
  const mapped = tfFor(asset, tf);
  try {
    const series = await loadSeries(asset, mapped, false);
    const rows = series.rows || [];
    const volume = describeVolume(rows);
    const morphology = describeMorphology(rows);
    const oi = describeOi(card, rows);
    const structure = biasFromStructure(morphology, volume);
    const anomalies = anomaliesOf(volume, morphology, oi, card);
    const judgment = judgmentFromOi(oi, morphology);
    return {
      tf: mapped,
      bars: rows.length,
      source: series.source,
      morphology: {
        label: morphology.label,
        notes: morphology.notes || [],
      },
      volume: volume.available
        ? { state: volume.state, ratio: volume.ratio, note: volume.note }
        : { available: false, note: volume.note },
      oi: oi.available ? { quadrant: oi.quadrant, note: oi.note } : { available: false, note: oi.note },
      structure,
      judgment,
      anomalies,
    };
  } catch (err) {
    return {
      tf: mapped,
      error: String(err.message || err),
    };
  }
}

function crossTfMarkers(timeframes, anchorTf) {
  const anchor = timeframes.find((t) => t.tf === anchorTf && !t.error);
  if (!anchor?.structure) return [];
  const markers = [];
  const aRank = TF_RANK[anchorTf] || 0;
  for (const t of timeframes) {
    if (t.error || !t.structure || t.tf === anchorTf) continue;
    const r = TF_RANK[t.tf] || 0;
    if (r >= aRank) continue;
    const parent = anchor;
    const child = t;
    if (parent.structure.bias !== 'neutral' && child.structure.bias !== 'neutral'
      && parent.structure.bias !== child.structure.bias) {
      markers.push({
        type: 'reversal_risk',
        symbol: null,
        childTf: child.tf,
        parentTf: parent.tf,
        label: `${child.tf} 逆向`,
        detail: `锚定 ${parent.tf} ${parent.structure.label}，${child.tf} 呈 ${child.structure.label}`,
      });
    } else if (parent.structure.bias !== 'neutral' && child.structure.bias === parent.structure.bias
      && child.volume?.ratio >= 1.2) {
      markers.push({
        type: 'strength_confirm',
        childTf: child.tf,
        parentTf: parent.tf,
        label: `${child.tf} 共振`,
        detail: `${child.tf} 量能配合，方向与 ${parent.tf} 一致`,
      });
    }
    const revNote = (child.morphology?.notes || []).find((n) => n.includes('假突破') || n.includes('假跌破'));
    if (revNote && parent.structure.bias === 'bullish') {
      markers.push({
        type: 'exhaustion_hint',
        childTf: child.tf,
        parentTf: parent.tf,
        label: `${child.tf} 衰竭`,
        detail: revNote,
      });
    }
  }
  return markers;
}

async function buildTfFocus(symbol, { anchorTf = '15m', card = null } = {}) {
  const sym = String(symbol || '').toUpperCase().replace(/USDT$/, '');
  const universe = loadUniverse();
  const asset = assetKind(sym, universe);
  const tfs = asset.kind === 'crypto' ? CRYPTO_TFS : TRADFI_TFS;
  const anchor = tfFor(asset, anchorTf);

  const timeframes = [];
  for (const tf of tfs) {
    timeframes.push(await analyzeOneTf(sym, tf, card, universe));
  }
  const markers = crossTfMarkers(timeframes, anchor);

  return {
    available: true,
    symbol: sym,
    name: asset.name || sym,
    anchorTf: anchor,
    kind: asset.kind,
    generatedAt: Date.now(),
    riskNote: '多周期结构为规则计算（形态/量能/OI），非涨幅排序；不构成投资建议。',
    timeframes,
    markers,
  };
}

function ruleAgentNarrative(payload, question) {
  const lines = [];
  lines.push(`【${payload.symbol}】锚定周期 ${payload.anchorTf}`);
  if (question) lines.push(`问题：${question}`);
  for (const t of payload.timeframes) {
    if (t.error) {
      lines.push(`${t.tf}：数据不足（${t.error}）`);
      continue;
    }
    const bits = [
      `${t.tf} ${t.structure.label}`,
      t.morphology.label,
      t.volume?.note,
      t.oi?.note,
      t.judgment ? `判定${t.judgment.label}` : null,
    ].filter(Boolean);
    lines.push(bits.join(' · '));
  }
  if (payload.markers?.length) {
    lines.push(`跨周期标记：${payload.markers.map((m) => m.label).join('、')}`);
    for (const m of payload.markers) lines.push(`  - ${m.detail}`);
  } else {
    lines.push('跨周期：未见明显逆向或共振增强标记。');
  }
  lines.push('以上为确定性规则，可结合延续/反转判定做人工确认。');
  return lines.join('\n');
}

async function analyzeTfFocusAgent(body = {}) {
  const symbol = String(body.symbol || '').toUpperCase().replace(/USDT$/, '');
  if (!symbol) return { available: false, error: '缺少 symbol' };
  const anchorTf = body.anchorTf ? String(body.anchorTf) : '15m';
  const card = body.card || null;
  const payload = await buildTfFocus(symbol, { anchorTf, card });
  const question = String(body.question || '').slice(0, 500);
  const answer = ruleAgentNarrative(payload, question);
  return {
    available: true,
    ...payload,
    question,
    answer,
    agentMode: 'deterministic',
    disclaimer: '跨周期辅助为研究口径，不构成投资建议。',
  };
}

function listFocusSymbols(deps) {
  const { getAnomalies, watchlist } = deps;
  const seen = new Map();
  for (const e of watchlist.list({ stage: 'active', limit: 40 })) {
    seen.set(e.symbol, { symbol: e.symbol, name: e.name, sources: ['watchlist'], stage: e.stage });
  }
  for (const a of (getAnomalies() || []).filter((x) => x.eventKind === 'oi').slice(0, 24)) {
    const cur = seen.get(a.symbol) || { symbol: a.symbol, name: a.name, sources: [] };
    if (!cur.sources.includes('oi_move')) cur.sources.push('oi_move');
    seen.set(a.symbol, cur);
  }
  return {
    available: true,
    generatedAt: Date.now(),
    note: '列表来自活跃观察池 + 近期 OI 异动；点选标的拉取各周期结构（非涨幅）。',
    symbols: [...seen.values()],
  };
}

module.exports = {
  buildTfFocus,
  analyzeTfFocusAgent,
  listFocusSymbols,
  analyzeOneTf,
  biasFromStructure,
  crossTfMarkers,
  CRYPTO_TFS,
  TRADFI_TFS,
};
