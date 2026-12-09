'use strict';

const { computeFeatures } = require('../research');
const { buildContextPacket } = require('./context');
const { normalizeSymbol } = require('./data');

function parseNumber(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function forwardStat(rows, i, horizon) {
  if (i + horizon >= rows.length) return null;
  const entry = rows[i + 1].o != null ? rows[i + 1].o : rows[i + 1].c;
  if (!(entry > 0)) return null;
  const exit = rows[i + horizon].c;
  let mfe = null;
  let mae = null;
  for (let j = i + 1; j <= i + horizon; j += 1) {
    if (rows[j].h != null) mfe = mfe == null ? rows[j].h / entry - 1 : Math.max(mfe, rows[j].h / entry - 1);
    if (rows[j].l != null) mae = mae == null ? rows[j].l / entry - 1 : Math.min(mae, rows[j].l / entry - 1);
  }
  return { fwd: exit / entry - 1, mfe, mae };
}

function featureVector(f) {
  if (!f) return null;
  return {
    ret5: f.ret5 == null ? null : f.ret5 / 0.05,
    ret20: f.ret20 == null ? null : f.ret20 / 0.1,
    rangePos20: f.rangePos20,
    rsi: f.rsi == null ? null : f.rsi / 100,
    atrPctile: f.atrPctile,
    volRatio: f.volRatio == null ? null : clamp((f.volRatio - 1) / 0.5, -2, 2),
    ma20DistATR: f.ma20DistATR == null ? null : f.ma20DistATR / 2,
  };
}

function vectorDistance(a, b) {
  if (!a || !b) return null;
  let sum = 0;
  let n = 0;
  for (const k of Object.keys(a)) {
    if (a[k] == null || b[k] == null) continue;
    sum += (a[k] - b[k]) ** 2;
    n += 1;
  }
  return n >= 4 ? Math.sqrt(sum / n) : null;
}

function historicalAnalogs(rows, horizon) {
  if (rows.length < 260) {
    return { available: false, reason: `日线样本 ${rows.length} 根 <260，无法做相似状态统计` };
  }
  const feats = computeFeatures(rows);
  const last = rows.length - 1;
  let currentIdx = last;
  while (currentIdx > 0 && !feats[currentIdx]) currentIdx -= 1;
  const current = featureVector(feats[currentIdx]);
  if (!current) return { available: false, reason: '当前特征不足' };
  const matches = [];
  const cutoff = rows.length - Math.max(15, horizon + 5);
  for (let i = 60; i < cutoff; i += 1) {
    const dist = vectorDistance(current, featureVector(feats[i]));
    if (dist == null) continue;
    const fw = forwardStat(rows, i, horizon);
    if (!fw) continue;
    matches.push({
      date: rows[i].date,
      distance: Math.round(dist * 10000) / 10000,
      forward_return: Math.round(fw.fwd * 10000) / 10000,
      mfe: fw.mfe == null ? null : Math.round(fw.mfe * 10000) / 10000,
      mae: fw.mae == null ? null : Math.round(fw.mae * 10000) / 10000,
    });
  }
  matches.sort((a, b) => a.distance - b.distance);
  const top = matches.slice(0, 20);
  if (top.length < 10) return { available: false, reason: `可用相似样本 ${top.length} <10` };
  const rets = top.map((m) => m.forward_return);
  const wins = rets.filter((v) => v > 0).length;
  const mfes = top.map((m) => m.mfe).filter((v) => v != null);
  const maes = top.map((m) => m.mae).filter((v) => v != null);
  return {
    available: true,
    as_of: rows[last].date,
    horizon_days: horizon,
    samples: top.length,
    win_rate: Math.round((wins / top.length) * 1000) / 1000,
    avg_forward_return: Math.round((rets.reduce((a, b) => a + b, 0) / rets.length) * 10000) / 10000,
    median_forward_return: Math.round(median(rets) * 10000) / 10000,
    avg_mfe: mfes.length ? Math.round((mfes.reduce((a, b) => a + b, 0) / mfes.length) * 10000) / 10000 : null,
    avg_mae: maes.length ? Math.round((maes.reduce((a, b) => a + b, 0) / maes.length) * 10000) / 10000 : null,
    nearest: top.slice(0, 8),
    note: '相似状态后的历史表现是描述性统计，不是预测；样本重叠与阶段偏差仍存在。',
  };
}

function fnTool(name, description, properties, required, execute) {
  return {
    definition: {
      type: 'function',
      function: {
        name,
        description,
        parameters: {
          type: 'object',
          properties,
          required,
          additionalProperties: false,
        },
      },
    },
    execute,
  };
}

function createToolset(data, initialContext, options = {}) {
  const contexts = new Map();
  if (initialContext) contexts.set(initialContext.asset, initialContext);
  async function ctxFor(symbol) {
    const s = normalizeSymbol(symbol || (initialContext && initialContext.asset));
    if (!data.isSupported(s)) throw new Error(`不支持的资产：${symbol}`);
    if (!contexts.has(s)) contexts.set(s, await buildContextPacket(data, s, options));
    return contexts.get(s);
  }

  const tools = [
    fnTool(
      'get_asset_profile',
      '读取资产属性、分组、监控级别、覆盖周期。只返回系统内已有资料。',
      { asset_id: { type: 'string', description: '资产代码，如 QQQ / BTC / XAUUSD' } },
      ['asset_id'],
      async ({ asset_id }) => {
        const s = normalizeSymbol(asset_id);
        if (!data.isSupported(s)) return { available: false, reason: `资产 ${asset_id} 不在覆盖范围` };
        const ctx = await ctxFor(s);
        return {
          available: true,
          asset: s,
          profile: ctx.asset_profile,
          timeframes: Object.fromEntries(Object.entries(ctx.timeframes).map(([k, v]) => [k, v.status])),
          supported_assets: data.symbols,
          note: '4H/1H/15m 未接入，不能假设可用。',
        };
      },
    ),
    fnTool(
      'get_market_snapshot',
      '读取资产的多周期快照：1D 偏置、W1 周线结构，以及缺失周期。所有数字来自内部数据。',
      {
        asset_id: { type: 'string', description: '资产代码' },
        timeframes: { type: 'array', items: { type: 'string' }, description: '请求的周期，例如 ["1D","4H"]' },
      },
      ['asset_id'],
      async ({ asset_id, timeframes }) => {
        const ctx = await ctxFor(asset_id);
        const wanted = Array.isArray(timeframes) && timeframes.length ? timeframes : ['1D', 'W1'];
        const tf = {};
        for (const k of wanted) tf[k] = ctx.timeframes[k] || { status: 'missing', reason: '未知周期' };
        return {
          available: true,
          asset: ctx.asset,
          as_of: ctx.data_quality.as_of,
          timeframes: tf,
          market_regime: ctx.market_regime,
          data_quality: ctx.data_quality,
        };
      },
    ),
    fnTool(
      'get_indicator_snapshot',
      '读取最新日线指标：收益、RSI14、ATR 分位、区间位置、量比、均线距离等。',
      { asset_id: { type: 'string', description: '资产代码' } },
      ['asset_id'],
      async ({ asset_id }) => {
        const ctx = await ctxFor(asset_id);
        return {
          available: Boolean(ctx.indicators),
          asset: ctx.asset,
          indicators: ctx.indicators,
          price_structure: ctx.price_structure,
          reason: ctx.indicators ? null : '日线特征不足',
        };
      },
    ),
    fnTool(
      'get_price_structure',
      '读取前高前低、EMA、ATR 与 20/60 日区间位置。',
      { asset_id: { type: 'string', description: '资产代码' } },
      ['asset_id'],
      async ({ asset_id }) => {
        const ctx = await ctxFor(asset_id);
        return {
          available: Boolean(ctx.price_structure),
          asset: ctx.asset,
          structure: ctx.price_structure,
          reason: ctx.price_structure ? null : '日线样本不足 60 根',
        };
      },
    ),
    fnTool(
      'scan_asset_strategies',
      '查询该资产当前关联策略、近期信号、状态与资产级表现。',
      { asset_id: { type: 'string', description: '资产代码' } },
      ['asset_id'],
      async ({ asset_id }) => {
        const ctx = await ctxFor(asset_id);
        return {
          available: true,
          asset: ctx.asset,
          signals: ctx.strategy_signals,
          historical_performance: ctx.historical_performance,
          note: ctx.strategy_signals.length ? '触发状态来自策略库日线扫描。' : '没有资产级策略样本或当日信号。',
        };
      },
    ),
    fnTool(
      'get_strategy_definition',
      '读取策略模板的入场、退出、失效规则与参数。',
      { strategy_id: { type: 'string', description: '策略 ID，如 s01' } },
      ['strategy_id'],
      async ({ strategy_id }) => {
        const payload = await data.strategies();
        const id = String(strategy_id || '').toLowerCase();
        const s = (payload.strategies || []).find((x) => x.id === id);
        if (!s) return { available: false, reason: `未找到策略 ${strategy_id}` };
        return {
          available: true,
          id: s.id,
          name: s.name,
          category: s.category,
          desc: s.desc,
          direction: s.direction,
          timeframes: s.timeframes,
          entry: s.entry,
          exit: s.exit,
          invalidation: s.invalidation,
          params: s.params,
          status: s.status,
          by_asset: (s.byAsset || []).slice(0, 12),
        };
      },
    ),
    fnTool(
      'get_strategy_performance',
      '读取资产级或模板级回测表现：交易数、胜率、期望 R、样本外、近 90 日。',
      {
        asset_id: { type: 'string', description: '资产代码；可选' },
        strategy_id: { type: 'string', description: '策略 ID；可选' },
      },
      [],
      async ({ asset_id, strategy_id }) => {
        const payload = await data.strategies();
        const s = strategy_id ? (payload.strategies || []).find((x) => x.id === String(strategy_id).toLowerCase()) : null;
        const symbol = asset_id ? normalizeSymbol(asset_id) : null;
        if (s) {
          const rows = symbol ? (s.byAsset || []).filter((a) => a.symbol === symbol) : (s.byAsset || []);
          return {
            available: rows.length > 0,
            strategy: { id: s.id, name: s.name, status: s.status, stats: s.stats },
            asset_rows: rows,
            reason: rows.length ? null : '该策略没有对应资产的样本',
          };
        }
        if (symbol) {
          const rows = (payload.strategies || []).map((x) => {
            const p = (x.byAsset || []).find((a) => a.symbol === symbol);
            return p ? { strategy_id: x.id, strategy_name: x.name, category: x.category, ...p } : null;
          }).filter(Boolean);
          return {
            available: rows.length > 0,
            asset: symbol,
            rows,
            reason: rows.length ? null : '该资产没有策略样本',
          };
        }
        return { available: false, reason: '至少提供 asset_id 或 strategy_id' };
      },
    ),
    fnTool(
      'get_historical_analogs',
      '查找历史相似日线状态，并统计其后 5 日表现。描述性统计，不是预测。',
      {
        asset_id: { type: 'string', description: '资产代码' },
        horizon: { type: 'number', description: '前视日数，默认 5，范围 2-20' },
      },
      ['asset_id'],
      async ({ asset_id, horizon }) => {
        const rows = await data.rows(asset_id);
        const h = clamp(Math.round(parseNumber(horizon, 5)), 2, 20);
        return { asset: normalizeSymbol(asset_id), ...historicalAnalogs(rows, h) };
      },
    ),
    fnTool(
      'search_market_events',
      '搜索该资产近 72 小时公开新闻标题。新闻未核验，只作低权重线索。',
      {
        asset_id: { type: 'string', description: '资产代码' },
        hours: { type: 'number', description: '时间范围，默认 72 小时' },
      },
      ['asset_id'],
      async ({ asset_id, hours }) => {
        const ctx = await ctxFor(asset_id);
        const h = clamp(parseNumber(hours, 72), 1, 168);
        const items = (ctx.recent_events || []).filter((e) => e.age_h == null || e.age_h <= h);
        return {
          available: items.length > 0,
          asset: ctx.asset,
          status: ctx.data_quality.news_status,
          items,
          count: items.length,
          note: items.length
            ? '标题与摘要未核验；转载不等于独立验证，不能当作事实确认。'
            : '没有匹配新闻；这不等于没有事件，只表示公开 RSS 中没有检索到。',
        };
      },
    ),
    fnTool(
      'get_event_details',
      '读取一条新闻事件的摘要、来源、时间与验证标签。',
      { event_id: { type: 'string', description: '事件 ID 或 URL' } },
      ['event_id'],
      async ({ event_id }) => {
        const agent = await data.agent();
        const id = String(event_id || '');
        const all = (agent.news && agent.news.items) || [];
        const item = all.find((i) => i.id === id || i.url === id || i.id.endsWith(id));
        if (!item) return { available: false, reason: '上下文中没有该事件' };
        return {
          available: true,
          id: item.id,
          title: item.title,
          url: item.url,
          source: item.source,
          domain: item.domain,
          published_at: item.publishedAt,
          age_h: item.ageH,
          summary: item.summary,
          tags: item.tags,
          verification: item.verification,
          verification_label: item.verificationLabel,
          note: '公开 RSS 摘要，未经独立核验。',
        };
      },
    ),
    fnTool(
      'get_active_opportunities',
      '读取当前规则级机会和 Agent 跟踪状态。',
      { asset_id: { type: 'string', description: '资产代码；可选' } },
      [],
      async ({ asset_id }) => {
        const agent = await data.agent();
        const symbol = asset_id ? normalizeSymbol(asset_id) : null;
        const rows = (agent.opportunities || [])
          .filter((o) => !symbol || o.symbol === symbol)
          .slice(0, 8)
          .map((o) => ({
            id: o.id,
            asset: o.symbol,
            direction: o.direction,
            state: o.state,
            grade: o.grade,
            priority: o.priority,
            strategy_id: o.strategyId,
            score: o.score,
            conflict: o.conflict,
            stats: o.stats,
            waiting: o.waiting,
            invalidation: o.invalidation,
          }));
        return { available: rows.length > 0, asset: symbol, opportunities: rows };
      },
    ),
    fnTool(
      'search_external_opinions',
      '外部研究观点（Grok / KOL）。当前未配置外部研究提供方时返回不可用。',
      {
        asset_id: { type: 'string', description: '资产代码' },
        topic: { type: 'string', description: '研究主题' },
      },
      ['asset_id'],
      async () => ({
        available: false,
        reason: '未配置可程序化调用的外部研究提供方（如 Grok API）。系统不会伪造外部观点。',
      }),
    ),
  ];

  const byName = new Map(tools.map((t) => [t.definition.function.name, t]));
  return {
    definitions: tools.map((t) => t.definition),
    names: tools.map((t) => t.definition.function.name),
    async execute(name, args) {
      const t = byName.get(name);
      if (!t) return { error: `未知工具 ${name}` };
      try {
        return await t.execute(args || {});
      } catch (err) {
        return { error: String(err.message || err) };
      }
    },
    contextFor: ctxFor,
  };
}

module.exports = {
  createToolset,
  historicalAnalogs,
};
