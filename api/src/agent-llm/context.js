'use strict';

const { buildContext } = require('../strategies');
const { normalizeSymbol } = require('./data');

const RELATIONS = {
  BTC: ['ETH', 'QQQ'],
  ETH: ['BTC', 'QQQ'],
  QQQ: ['SPY', 'SMH', 'NVDA'],
  NVDA: ['SMH', 'QQQ'],
  GLD: ['TLT', 'HYG'],
  SPY: ['QQQ', 'IWM'],
  SMH: ['NVDA', 'QQQ'],
  IWM: ['SPY', 'QQQ'],
  TLT: ['GLD', 'HYG'],
  HYG: ['SPY', 'TLT'],
};

function daysBetween(a, b) {
  const ta = Date.parse(`${a}T00:00:00Z`);
  const tb = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return null;
  return Math.round(Math.abs(tb - ta) / 86400000);
}

function extreme(rows, lookback, field, fn) {
  let v = null;
  for (let i = Math.max(0, rows.length - lookback); i < rows.length; i += 1) {
    const x = rows[i][field] != null ? rows[i][field] : rows[i].c;
    if (!(x > 0)) continue;
    v = v == null ? x : fn(v, x);
  }
  return v;
}

function latestContext(rows, symbol) {
  const x = buildContext(rows, symbol);
  let featIdx = rows.length - 1;
  while (featIdx > 0 && !x.f[featIdx]) featIdx -= 1;
  const last = rows.length - 1;
  const f = x.f[featIdx] || null;
  const high20 = extreme(rows, 20, 'h', Math.max);
  const low20 = extreme(rows, 20, 'l', Math.min);
  const high60 = extreme(rows, 60, 'h', Math.max);
  const low60 = extreme(rows, 60, 'l', Math.min);
  const keyLevels = [
    { label: '最新收盘', value: rows[last].c },
    { label: 'EMA20', value: x.ema20[last] },
    { label: 'EMA50', value: x.ema50[last] },
    { label: '20 日高点', value: high20 },
    { label: '20 日低点', value: low20 },
    { label: '60 日高点', value: high60 },
    { label: '60 日低点', value: low60 },
  ].filter((l) => Number.isFinite(Number(l.value)));
  return {
    x,
    f,
    featIdx,
    rows: rows.length,
    last,
    high20,
    low20,
    high60,
    low60,
    keyLevels,
  };
}

function evidenceHash(parts) {
  const s = parts.join('|');
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h.toString(36).slice(0, 6);
}

async function buildContextPacket(data, inputSymbol, options = {}) {
  const symbol = normalizeSymbol(inputSymbol);
  const agent = await data.agent();
  const strategyPayload = await data.strategies();
  const rows = await data.rows(symbol);
  const asset = (agent.assets || []).find((a) => a.symbol === symbol) || null;
  const profile = data.profile(symbol);
  const regime = (agent.market && agent.market.regime) || {};
  const asOf = (asset && asset.date) || regime.asOfCommon || agent.asOf || null;
  const structure = rows.length >= 60 ? latestContext(rows, symbol) : null;

  const strategyDefs = new Map((strategyPayload.strategies || []).map((s) => [s.id, s]));
  const hits = (asset && asset.strategyHits) || [];
  const recent = (strategyPayload.recentSignals || []).filter((s) => s.symbol === symbol);
  const linkedIds = new Set([...hits.map((h) => h.id), ...recent.map((s) => s.strategyId)]);
  if (asset && asset.opportunity && asset.opportunity.strategyId) linkedIds.add(asset.opportunity.strategyId);
  const strategySignals = [...linkedIds].slice(0, 8).map((id) => {
    const def = strategyDefs.get(id) || null;
    const hit = hits.find((h) => h.id === id) || {};
    const rec = recent.find((s) => s.strategyId === id) || null;
    const perf = def && Array.isArray(def.byAsset) ? def.byAsset.find((p) => p.symbol === symbol) : null;
    return {
      id,
      name: def ? def.name : (hit.name || id),
      category: def ? def.category : null,
      status: hit.statusLabel || (def && def.status && def.status.label) || null,
      triggered: Boolean(hit.triggered || (rec && rec.daysAgo <= 1)),
      last_signal: rec ? { date: rec.date, direction: rec.direction, close: rec.close, days_ago: rec.daysAgo } : null,
      entry: def ? def.entry : [],
      exit: def ? def.exit : [],
      performance: perf || (hit.trades != null ? {
        trades: hit.trades, win: null, expR: hit.expR, testExpR: hit.testExpR,
      } : null),
    };
  });

  const allPerf = (strategyPayload.strategies || [])
    .map((s) => {
      const p = (s.byAsset || []).find((a) => a.symbol === symbol);
      return p ? { strategy_id: s.id, strategy_name: s.name, category: s.category, ...p } : null;
    })
    .filter(Boolean)
    .sort((a, b) => (b.trades || 0) - (a.trades || 0))
    .slice(0, 6);

  const related = (options.include_related_assets === false ? [] : RELATIONS[symbol] || [])
    .map((rel) => {
      const a = (agent.assets || []).find((x) => x.symbol === rel);
      if (!a) return null;
      return {
        symbol: rel,
        name: a.name,
        date: a.date,
        close: a.close,
        bias: a.bias,
        score: a.score,
        weekly_trend: a.weekly ? a.weekly.trendLabel : null,
        cross: a.cross || [],
        opportunity_grade: a.opportunity ? a.opportunity.grade : null,
      };
    })
    .filter(Boolean);

  const newsStatus = (agent.news && agent.news.status) || 'error';
  let events = [];
  if (options.include_events !== false) {
    const source = (asset && asset.news && asset.news.items) || [];
    events = source.slice(0, 8).map((i) => ({
      id: i.id,
      title: i.title,
      url: i.url,
      source: i.source,
      domain: i.domain,
      published_at: i.publishedAt,
      age_h: i.ageH,
      tags: i.tags || [],
      verification: i.verification,
      verification_label: i.verificationLabel,
      summary: i.summary ? String(i.summary).slice(0, 180) : '',
    }));
  }

  const baseline = (agent.opportunities || []).find((o) => o.symbol === symbol)
    || (asset && asset.opportunity)
    || null;
  const deterministicPriority = baseline ? {
    grade: baseline.grade || null,
    priority: baseline.priority != null ? baseline.priority : null,
    direction: baseline.direction || null,
    strategy_id: baseline.strategyId || null,
    state: baseline.state || null,
    score: baseline.score != null ? baseline.score : null,
    stats: baseline.stats || null,
    invalidation: baseline.invalidation || [],
  } : null;

  const stale = asOf ? (() => {
    const d = daysBetween(asOf, new Date().toISOString().slice(0, 10));
    return d != null && d > 5;
  })() : true;
  const warnings = [];
  if (!asset) warnings.push('资产不在决策层覆盖范围内');
  if (!rows.length) warnings.push('缺少日线历史');
  if (newsStatus !== 'ok') warnings.push(`新闻源状态 ${newsStatus}，信息维度不可用`);
  if (regime.aligned === false) warnings.push('跨资产快照存在日期差异，环境按共同可用日对齐');
  if (baseline && baseline.stats && Number(baseline.stats.trades) < 30) warnings.push('资产级策略样本少于 30');
  if (!baseline) warnings.push('当日没有规则级机会基线');
  if (stale) warnings.push('行情快照超过 5 日未更新');
  const missingFields = ['4H', '1H', '15m'];
  const dataQuality = {
    score: Math.max(0.2, Math.min(1,
      0.72
      - (newsStatus !== 'ok' ? 0.08 : 0)
      - (regime.aligned === false ? 0.04 : 0)
      - (stale ? 0.25 : 0)
      - (!rows.length ? 0.3 : 0))),
    missing_fields: missingFields,
    stale,
    news_status: newsStatus,
    aligned: regime.aligned !== false,
    as_of: asOf,
    warnings,
  };

  const evidenceIndex = {};
  if (regime.key) evidenceIndex.regime = `${regime.label} ${regime.score}；${(regime.evidence || []).slice(0, 3).join('；')}`;
  if (asset) evidenceIndex.daily = asset.daily && asset.daily.evidence ? asset.daily.evidence : null;
  if (asset && asset.weekly) evidenceIndex.weekly = (asset.weekly.evidence || [])[0] || null;
  if (asset) evidenceIndex.bias = `${asset.bias.label} ${asset.score}；${(asset.evidence || []).slice(0, 3).join('；')}`;
  if (structure && structure.f) {
    evidenceIndex.features = `收盘 ${structure.f.close}，RSI ${structure.f.rsi}，ATR 分位 ${structure.f.atrPctile}，量比 ${structure.f.volRatio}`;
  }
  if (asset && asset.cross && asset.cross.length) evidenceIndex.cross = asset.cross.join('；');
  for (const s of strategySignals) {
    evidenceIndex[`strategy:${s.id}`] = `${s.id.toUpperCase()} ${s.name}；${s.status || '状态未知'}；样本 ${s.performance ? s.performance.trades : '未知'}`;
  }
  for (const p of allPerf) {
    evidenceIndex[`perf:${p.strategy_id}`] = `${p.strategy_id.toUpperCase()} ${symbol} 样本 ${p.trades}，期望 ${p.expR}，样本外 ${p.testExpR}`;
  }
  for (const e of events) evidenceIndex[`news:${e.id}`] = `${e.title}（${e.source}，${e.verification_label}）`;
  if (deterministicPriority) evidenceIndex.baseline = `确定性基线 ${deterministicPriority.grade || '无评级'}，方向 ${deterministicPriority.direction || '无'}`;
  for (const k of Object.keys(evidenceIndex)) {
    if (!evidenceIndex[k]) delete evidenceIndex[k];
  }

  const indicators = structure && structure.f ? {
    date: rows[structure.last].date,
    close: structure.f.close,
    ret1: structure.f.ret1,
    ret5: structure.f.ret5,
    ret20: structure.f.ret20,
    rsi14: structure.f.rsi,
    atrPct: structure.f.atrPct,
    atrPctile: structure.f.atrPctile,
    rangePos20: structure.f.rangePos20,
    rangePos60: structure.f.rangePos60,
    volRatio: structure.f.volRatio,
    ma20DistPct: structure.f.ma20Dist,
    ma20DistATR: structure.f.ma20DistATR,
    streakUp: structure.f.streakUp,
    streakDown: structure.f.streakDown,
    ema20: structure.x.ema20[structure.last],
    ema50: structure.x.ema50[structure.last],
  } : null;

  const priceStructure = structure ? {
    high20: structure.high20,
    low20: structure.low20,
    high60: structure.high60,
    low60: structure.low60,
    rangePos20: structure.f ? structure.f.rangePos20 : null,
    rangePos60: structure.f ? structure.f.rangePos60 : null,
    maxHigh20Prev: structure.f ? structure.f.maxHigh20Prev : null,
    key_levels: structure.keyLevels,
  } : null;

  const context = {
    context_id: `ctx_${String(asOf || 'nodate').replace(/-/g, '')}_${symbol}_${evidenceHash([symbol, asOf || '', agent.updatedAt || ''])}`,
    asset: symbol,
    snapshot_time: agent.updatedAt || new Date().toISOString(),
    data_version: 'daily_v1',
    analysis_options: {
      timeframes: options.timeframes || ['1D', '4H', '1H', '15m'],
      include_events: options.include_events !== false,
      include_related_assets: options.include_related_assets !== false,
    },
    asset_profile: profile || { symbol, name: asset ? asset.name : symbol, cls: asset ? asset.cls : null },
    market_regime: {
      key: regime.key || null,
      label: regime.label || '未知',
      score: regime.score != null ? regime.score : null,
      tone: regime.tone || 'flat',
      evidence: regime.evidence || [],
      counter: regime.counter || [],
      invalidations: regime.invalidations || [],
      dimensions: (regime.dimensions || []).map((d) => ({ label: d.label, verdict: d.verdict, evidence: d.evidence })),
      as_of_common: regime.asOfCommon || null,
      aligned: regime.aligned !== false,
    },
    timeframes: {
      '1D': asset ? {
        status: 'ok',
        date: asset.date,
        close: asset.close,
        bias: asset.bias,
        score: asset.score,
        state: asset.state,
        evidence: asset.evidence || [],
        counter: asset.counter || [],
        invalidation: asset.invalidation || null,
      } : { status: 'missing', reason: '资产不在决策层覆盖范围' },
      W1: asset && asset.weekly && asset.weekly.status === 'ok' ? {
        status: 'ok',
        trend: asset.weekly.trend,
        trend_label: asset.weekly.trendLabel,
        close: asset.weekly.close,
        ema10w: asset.weekly.ema10,
        slope: asset.weekly.slope,
        week_end: asset.weekly.weekEnd,
        evidence: asset.weekly.evidence || [],
      } : { status: 'missing', reason: asset && asset.weekly ? asset.weekly.note : '缺少周线样本' },
      '4H': { status: 'missing', reason: '当前只有日线历史，未接入 4H' },
      '1H': { status: 'missing', reason: '当前只有日线历史，未接入 1H' },
      '15m': { status: 'missing', reason: '当前只有日线历史，未接入 15m' },
    },
    indicators,
    price_structure: priceStructure,
    strategy_signals: strategySignals,
    historical_performance: allPerf,
    related_assets: related,
    recent_events: events,
    evidence_index: evidenceIndex,
    deterministic_priority: deterministicPriority,
    data_quality: dataQuality,
    boundaries: [
      '所有数字来自 EzRadar 内部数据或工具；模型不得补写价格、指标、新闻或胜率。',
      '1D 与 W1 来自同一份 OHLCV，只算一份独立证据。',
      '新闻标题未经核验；多域转载不算独立证据。',
      '4H/1H/15m 未接入，缺失就是缺失，不能当作 0 或中性。',
      'research_priority 是研究优先级，不是仓位建议。',
    ],
  };
  return context;
}

module.exports = {
  buildContextPacket,
  RELATIONS,
};
