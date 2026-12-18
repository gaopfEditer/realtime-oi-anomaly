'use strict';

const fs = require('fs');
const path = require('path');
const { loadUniverse } = require('./opportunity-scan');
const { judgeOiSignal } = require('./signals');
const { analyzeOneTf, crossTfMarkers, CRYPTO_TFS, TRADFI_TFS } = require('./tf-focus');
const {
  loadJudgmentBacktestSummary,
  backtestHintForJudgmentType,
} = require('./judgment-backtest-hints');

const MONITOR_RANK = { core: 0, leader: 1, watch: 2 };

const COLUMN_DEFS = [
  {
    key: 'crypto',
    label: '币圈核心',
    note: '15m / 1h / 4h / 1d · 偏多偏空与形态',
    groups: ['crypto'],
    tfs: CRYPTO_TFS,
    anchor: '1h',
    limit: 24,
  },
  {
    key: 'us',
    label: '美股 · ETF',
    note: '1h / 4h / 1d / 1w · 仅周期结构',
    groups: ['core', 'leaders'],
    tfs: TRADFI_TFS,
    anchor: '1d',
    limit: 28,
  },
  {
    key: 'global',
    label: '宏观 · 全球',
    note: '1h / 4h / 1d / 1w · 仅周期结构',
    groups: ['macro', 'global'],
    tfs: TRADFI_TFS,
    anchor: '1d',
    limit: 20,
  },
];

let boardCache = { key: '', at: 0, ttl: 0, payload: null };
let boardInflight = null;

function intervalMs(raw) {
  const v = String(raw || '15m').toLowerCase();
  if (v === '1h' || v === '60m') return 60 * 60 * 1000;
  return 15 * 60 * 1000;
}

function oiCard(symbol, anomalies) {
  const a = (anomalies || []).find((x) => x.symbol === symbol && x.eventKind === 'oi');
  if (!a) return null;
  return {
    oiDeltaPct: a.oiDeltaPct,
    pricePct: a.pricePct,
    eventLabel: a.eventLabel,
    side: a.side,
    judgment: a.judgment,
  };
}

function compactCell(t) {
  if (t.error) return { error: t.error };
  return {
    bias: t.structure?.bias || 'neutral',
    label: t.structure?.label || '—',
    morphology: t.morphology?.label || '—',
    volume: t.volume?.available ? (t.volume.note || t.volume.state || '—') : (t.volume?.note || '—'),
    judgment: t.judgment?.label || null,
  };
}

function productionJudgment(card, anchorRow) {
  if (card?.judgment) return card.judgment;
  if (anchorRow?.judgment) return anchorRow.judgment;
  if (!card) return null;
  const j = judgeOiSignal({
    oiPct: card.oiDeltaPct || 0,
    pricePct: card.pricePct || 0,
    trend15: anchorRow?.structure?.bias === 'bullish' ? 'up'
      : anchorRow?.structure?.bias === 'bearish' ? 'down' : 'unknown',
    trend1h: 'unknown',
  });
  return {
    type: j.type,
    label: j.label,
    confidence: j.confidence,
    direction: j.direction,
  };
}

function boardAgentVerdict({ anchorTf, timeframes, markers, judgment }) {
  const anchor = timeframes.find((t) => t.tf === anchorTf && !t.error);
  const rev = markers.filter((m) => m.type === 'reversal_risk');
  const res = markers.filter((m) => m.type === 'strength_confirm');
  const exh = markers.filter((m) => m.type === 'exhaustion_hint');

  if (!anchor?.structure) {
    return {
      mode: 'deterministic',
      headline: '结构数据不足',
      detail: '',
      stance: 'unknown',
    };
  }

  const parts = [`锚定 ${anchorTf} ${anchor.structure.label}`];
  let stance = 'structure';
  if (rev.length) {
    parts.push(`小周期逆向×${rev.length}`);
    stance = 'reversal_risk';
  } else if (res.length) {
    parts.push(`共振×${res.length}`);
    stance = 'continuation';
  } else if (exh.length) {
    parts.push('衰竭/假突破提示');
    stance = 'exhaustion';
  }

  if (judgment) {
    parts.push(`判定 ${judgment.label} ${judgment.confidence}%`);
    if (judgment.type === 'continuation' && !rev.length) stance = 'continuation';
    if (judgment.type === 'reversal') stance = 'reversal';
    if (judgment.type === 'continuation' && rev.length) stance = 'divergence';
  }

  const detail = [
    ...markers.map((m) => `${m.label}：${m.detail}`),
    judgment ? `生产 judgeOiSignal：${judgment.label}（${judgment.type}）` : '无活跃 OI 异动卡，仅结构口径',
  ].join('\n');

  let headline = parts.join(' · ');
  if (stance === 'divergence') headline += ' → 结构/判定背离';
  else if (stance === 'reversal_risk') headline += ' → 偏反转观察';
  else if (stance === 'continuation') headline += ' → 偏延续';

  return { mode: 'deterministic', headline, detail, stance };
}

async function summarizeSymbol(symbol, meta, tfs, anchorTf, card, universe) {
  const timeframes = [];
  const cells = {};
  for (const tf of tfs) {
    const row = await analyzeOneTf(symbol, tf, card, universe);
    timeframes.push(row);
    cells[row.tf] = compactCell(row);
  }
  const markers = crossTfMarkers(timeframes, anchorTf).map((m) => ({
    type: m.type,
    label: m.label,
    detail: m.detail,
  }));
  const anchorRow = timeframes.find((t) => t.tf === anchorTf && !t.error);
  const judgment = productionJudgment(card, anchorRow);
  const agent = boardAgentVerdict({ anchorTf, timeframes, markers, judgment });
  const backtest = backtestHintForJudgmentType(judgment?.type || null);
  return {
    symbol,
    name: meta.name || symbol,
    monitor: meta.monitor || '',
    group: meta.group,
    cells,
    markers,
    judgment: judgment || null,
    agent,
    backtest,
  };
}

async function mapPool(items, worker, concurrency = 2) {
  const out = new Array(items.length);
  let idx = 0;
  async function run() {
    while (idx < items.length) {
      const i = idx;
      idx += 1;
      out[i] = await worker(items[i], i);
    }
  }
  const n = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: n }, () => run()));
  return out;
}

async function buildOpportunityBoard({ interval = '15m', force = false, getAnomalies = () => [] } = {}) {
  const ttl = intervalMs(interval);
  const key = String(interval);
  const now = Date.now();
  if (!force && boardCache.payload && boardCache.key === key && now - boardCache.at < boardCache.ttl) {
    return { ...boardCache.payload, cached: true };
  }
  if (boardInflight && boardInflight.key === key && !force) {
    return boardInflight.promise;
  }

  const promise = (async () => {
    const universe = loadUniverse();
    const anomalies = getAnomalies() || [];
    const cfgAssets = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', 'config', 'assets.json'), 'utf8'),
    );
    const assetMeta = new Map((cfgAssets.assets || []).map((a) => [a.symbol, a]));

    const columns = [];
    for (const def of COLUMN_DEFS) {
      let syms = universe.filter((a) => def.groups.includes(a.group));
      if (def.key === 'crypto') {
        syms.sort(
          (a, b) => (MONITOR_RANK[assetMeta.get(a.symbol)?.monitor] ?? 9)
            - (MONITOR_RANK[assetMeta.get(b.symbol)?.monitor] ?? 9)
            || a.symbol.localeCompare(b.symbol),
        );
      } else {
        syms.sort((a, b) => a.symbol.localeCompare(b.symbol));
      }
      syms = syms.slice(0, def.limit);

      const rows = await mapPool(syms, async (asset) => {
        const meta = assetMeta.get(asset.symbol) || asset;
        const card = oiCard(asset.symbol, anomalies);
        try {
          return await summarizeSymbol(
            asset.symbol,
            meta,
            def.tfs,
            def.anchor,
            card,
            universe,
          );
        } catch (err) {
          return {
            symbol: asset.symbol,
            name: meta.name || asset.symbol,
            monitor: meta.monitor || '',
            group: meta.group,
            cells: {},
            markers: [],
            error: String(err.message || err),
          };
        }
      }, 2);

      columns.push({
        key: def.key,
        label: def.label,
        note: def.note,
        anchorTf: def.anchor,
        tfs: def.tfs,
        rows,
      });
    }

    const btSummary = loadJudgmentBacktestSummary();
    const payload = {
      available: true,
      generatedAt: Date.now(),
      interval,
      refreshMs: ttl,
      riskNote: '各格为规则计算的偏多/偏空与形态/量能，不是涨跌幅；不构成投资建议。',
      agentMode: 'deterministic',
      agentNote: '看板 Agent 为规则合成，默认不调用 LLM；深度叙事用 POST /api/v1/tf-focus/agent。',
      judgmentBacktest: btSummary.available
        ? {
          period: btSummary.period,
          dataQuality: btSummary.dataQuality,
          caveat: btSummary.caveat,
        }
        : { available: false, note: btSummary.note },
      columns,
    };
    boardCache = { key, at: Date.now(), ttl, payload };
    return payload;
  })();

  boardInflight = { key, promise };
  try {
    return await promise;
  } finally {
    if (boardInflight?.promise === promise) boardInflight = null;
  }
}

module.exports = {
  buildOpportunityBoard,
  COLUMN_DEFS,
};
