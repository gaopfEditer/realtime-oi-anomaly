'use strict';

const fs = require('fs');
const path = require('path');
const {
  loadStrategyRegistry,
  liquidityTier,
  biasAlignsWithJudgment,
  buildStrategyRoutes,
  buildJudgmentBlock,
  buildComposite,
} = require('./decision-scoring');

const FEEDBACK_PATH = path.join(__dirname, '..', 'data', 'decision-case-feedback.json');
const FEEDBACK_MAX = 500;

function quadrantLabel(quadrant) {
  const map = {
    oi_up_price_up: '增仓涨价',
    oi_up_price_down: '增仓跌价',
    oi_down_price_up: '减仓涨价',
    oi_down_price_down: '减仓跌价',
    flat: '变化微弱',
  };
  return map[quadrant] || quadrant || '—';
}

function loadFeedbackStore() {
  try {
    const raw = fs.readFileSync(FEEDBACK_PATH, 'utf8');
    const data = JSON.parse(raw);
    return Array.isArray(data.entries) ? data : { entries: [] };
  } catch (_err) {
    return { entries: [] };
  }
}

function saveFeedbackStore(store) {
  const dir = path.dirname(FEEDBACK_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${FEEDBACK_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, FEEDBACK_PATH);
}

function createDecisionHub(deps) {
  const { getAnomalies, getMarket, watchlist, getDataSource } = deps;
  const registry = loadStrategyRegistry();
  const hubDefaults = registry.hubDefaults || {};

  function rowForSymbol(symbol) {
    const market = getMarket();
    if (!market || typeof market.get !== 'function') return null;
    return market.get(symbol) || null;
  }

  function buildCase(symbol, parts) {
    const { anomaly, watchEntry } = parts;
    const row = rowForSymbol(symbol);
    const adv = row ? Number(row.quoteVolume24h) || 0 : 0;
    const oiUsd = row ? Number(row.oiUsdt) || 0 : 0;
    const tier = liquidityTier(adv, oiUsd);
    const ts = anomaly?.ts || watchEntry?.detectedAt || Date.now();
    const id = `oi:${symbol}:${Math.floor(ts / 1000)}`;

    const productionJudgment = watchEntry?.judgment || anomaly?.judgment || null;
    const aligned = watchEntry
      ? biasAlignsWithJudgment(watchEntry.bias, productionJudgment)
      : null;

    const w15 = row?.windows?.['15m'] || {};
    const event = anomaly
      ? {
        oiPct: Number(anomaly.oiDeltaPct) || 0,
        side: anomaly.side,
        quadrant: productionJudgment?.quadrant,
        quadrantLabel: quadrantLabel(productionJudgment?.quadrant),
        price15m: w15.pricePct,
      }
      : watchEntry
        ? {
          oiPct: watchEntry.impulse?.oiPct,
          side: watchEntry.oiSide,
          quadrant: productionJudgment?.quadrant,
          quadrantLabel: quadrantLabel(productionJudgment?.quadrant),
          price15m: watchEntry.metrics?.price15mPct,
        }
        : null;

    const watchSnap = watchEntry
      ? {
        stage: watchEntry.stage,
        score: watchEntry.score,
        grade: watchEntry.grade,
        bias: watchEntry.bias,
        triggerReady: watchEntry.stage === 'armed',
      }
      : null;

    const ctx = {
      tier,
      anomaly: event,
      watchlist: watchSnap,
      judgment: productionJudgment,
      alignedWithWatchlist: aligned,
    };

    const strategyRoutes = buildStrategyRoutes(ctx, registry);
    const judgment = buildJudgmentBlock(productionJudgment, {
      judgmentMode: hubDefaults.judgmentMode || 'dual',
      alignedWithWatchlist: aligned,
    });
    const composite = buildComposite({ ...ctx, alignedWithWatchlist: aligned }, strategyRoutes, registry);

    const sources = [];
    if (anomaly) sources.push('oi_move');
    if (watchEntry) sources.push('watchlist');

    return {
      id,
      symbol,
      name: watchEntry?.name || anomaly?.name || symbol,
      asOf: new Date().toISOString(),
      source: sources,
      liquidity: { tier, adv24h: adv, oiUsd },
      event,
      watchlist: watchSnap,
      judgment,
      strategyRoutes,
      composite,
      agent: { mode: hubDefaults.agentMode || 'deterministic', reportId: null },
      dataSource: typeof getDataSource === 'function' ? getDataSource() : 'unknown',
    };
  }

  function gatherSymbols() {
    const symbols = new Map();
    for (const a of (getAnomalies() || []).filter((x) => x.eventKind === 'oi')) {
      if (!a.symbol) continue;
      const cur = symbols.get(a.symbol) || { anomaly: null, watchEntry: null };
      if (!cur.anomaly || (a.ts || 0) > (cur.anomaly.ts || 0)) cur.anomaly = a;
      symbols.set(a.symbol, cur);
    }
    for (const e of watchlist.list({ stage: 'active', limit: 80 })) {
      const cur = symbols.get(e.symbol) || { anomaly: null, watchEntry: null };
      cur.watchEntry = e;
      symbols.set(e.symbol, cur);
    }
    return symbols;
  }

  function listCases({ q = '', limit = 30 } = {}) {
    const needle = String(q || '').trim().toUpperCase();
    const rows = [];
    for (const [symbol, parts] of gatherSymbols()) {
      if (needle && !symbol.includes(needle) && !(parts.watchEntry?.name || '').toUpperCase().includes(needle)) continue;
      rows.push(buildCase(symbol, parts));
    }
    rows.sort((a, b) => {
      const pri = (c) => (c.composite?.confidence || 0) + (c.watchlist ? 20 : 0) + (c.source.includes('oi_move') ? 5 : 0);
      return pri(b) - pri(a);
    });
    const lim = Math.min(Math.max(Number(limit) || 30, 1), 60);
    return {
      available: true,
      generatedAt: Date.now(),
      hubDefaults,
      riskNote: '综合案例为研究向规则拼装，不构成投资建议。',
      total: rows.length,
      cases: rows.slice(0, lim),
    };
  }

  function getCase(caseId) {
    for (const [symbol, parts] of gatherSymbols()) {
      const c = buildCase(symbol, parts);
      if (c.id === String(caseId || '')) return { available: true, case: c };
    }
    return { available: false, error: '未找到该案例' };
  }

  function appendFeedback(caseId, action, note) {
    const allowed = new Set(['agree', 'watch', 'skip']);
    const act = allowed.has(action) ? action : 'watch';
    const store = loadFeedbackStore();
    const entry = {
      caseId: String(caseId),
      action: act,
      note: String(note || '').slice(0, 500),
      at: new Date().toISOString(),
    };
    store.entries.unshift(entry);
    if (store.entries.length > FEEDBACK_MAX) store.entries.length = FEEDBACK_MAX;
    saveFeedbackStore(store);
    return entry;
  }

  return { listCases, getCase, appendFeedback };
}

module.exports = { createDecisionHub };
