'use strict';

const { loadSeries, loadUniverse, readLatest } = require('./opportunity-scan');

const sessions = new Map();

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
  const out = [];
  for (const v of values) {
    prev = prev == null ? v : v * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

function describeMorphology(rows) {
  if (!rows || rows.length < 30) return { label: '样本不足', notes: ['K线不足 30 根'] };
  const closed = rows[rows.length - 1].closed === false ? rows.slice(0, -1) : rows;
  const use = closed.slice(-80);
  const c = use.map((r) => r.c);
  const e20 = ema(c, 20);
  const e50 = ema(c, Math.min(50, c.length - 1));
  const last = use[use.length - 1];
  const prev20 = use.slice(-21, -1);
  const high20 = Math.max(...prev20.map((r) => r.h));
  const low20 = Math.min(...prev20.map((r) => r.l));
  const rng = last.h - last.l;
  const upper = rng > 0 ? (last.h - Math.max(last.o, last.c)) / rng : 0;
  const lower = rng > 0 ? (Math.min(last.o, last.c) - last.l) / rng : 0;
  const recent = use.slice(-10);
  const avgRange = recent.reduce((s, r) => s + (r.h - r.l), 0) / recent.length;
  const base = use.slice(-40, -10);
  const baseRange = base.length ? base.reduce((s, r) => s + (r.h - r.l), 0) / base.length : avgRange;
  const notes = [];
  let label = '区间震荡';
  if (last.c > e20[e20.length - 1] && e20[e20.length - 1] > e50[e50.length - 1]) {
    label = '趋势偏多';
    notes.push('收盘在 EMA20 上方，且 EMA20 高于 EMA50');
  } else if (last.c < e20[e20.length - 1] && e20[e20.length - 1] < e50[e50.length - 1]) {
    label = '趋势偏空';
    notes.push('收盘在 EMA20 下方，且 EMA20 低于 EMA50');
  }
  if (last.c > high20) {
    label = '向上突破';
    notes.push(`收盘突破前 20 根高点 ${num(high20)}`);
  } else if (last.c < low20) {
    label = '向下突破';
    notes.push(`收盘跌破前 20 根低点 ${num(low20)}`);
  }
  if (baseRange > 0 && avgRange < baseRange * 0.7) notes.push('近 10 根振幅收缩，形态偏压缩');
  if (baseRange > 0 && avgRange > baseRange * 1.6) notes.push('近 10 根振幅扩张');
  if (upper >= 0.55) notes.push('最近一根上影偏长');
  if (lower >= 0.55) notes.push('最近一根下影偏长');
  if (last.h > high20 && last.c < high20) notes.push('盘中刺破前高后收回，疑似假突破');
  if (last.l < low20 && last.c > low20) notes.push('盘中刺破前低后收回，疑似假跌破');
  return {
    label,
    close: num(last.c, 6),
    barTime: last.date,
    ema20: num(e20[e20.length - 1], 6),
    ema50: num(e50[e50.length - 1], 6),
    high20: num(high20, 6),
    low20: num(low20, 6),
    notes,
  };
}

function describeVolume(rows) {
  if (!rows || rows.length < 25) return { available: false, note: '成交量样本不足' };
  const closed = rows[rows.length - 1].closed === false ? rows.slice(0, -1) : rows;
  const last = closed[closed.length - 1];
  const window = closed.slice(-21, -1).filter((r) => r.v > 0);
  if (!window.length || !(last.v > 0)) return { available: false, note: '该序列没有可用成交量' };
  const avg = window.reduce((s, r) => s + r.v, 0) / window.length;
  const ratio = avg > 0 ? last.v / avg : null;
  let state = '量能正常';
  if (ratio >= 1.8) state = '放量';
  else if (ratio <= 0.6) state = '缩量';
  const prev = closed[closed.length - 2];
  const priceUp = prev ? last.c >= prev.c : null;
  return {
    available: true,
    lastVolume: num(last.v, 2),
    avgVolume20: num(avg, 2),
    ratio: num(ratio, 3),
    state,
    priceUp,
    note: `${state}，量比 ${num(ratio, 2)}`,
  };
}

function describeOi(card, rows) {
  const oiPct = card && (card.oiDeltaPct ?? card.oiPct);
  const oiAbs = card && (card.oiDeltaAbsDisplay || card.oiDeltaAbs);
  if (oiPct == null && oiAbs == null) {
    return { available: false, note: '当前卡片没有 OI 变化；TradFi 现货侧通常无 OI' };
  }
  const pricePct = card.pricePct;
  let quadrant = 'OI/价格未分化';
  if (oiPct != null && pricePct != null) {
    if (oiPct > 0 && pricePct > 0) quadrant = 'OI↑价↑';
    else if (oiPct > 0 && pricePct < 0) quadrant = 'OI↑价↓';
    else if (oiPct < 0 && pricePct > 0) quadrant = 'OI↓价↑';
    else if (oiPct < 0 && pricePct < 0) quadrant = 'OI↓价↓';
  }
  return {
    available: true,
    oiDeltaPct: num(oiPct, 3),
    oiDeltaAbs: oiAbs ?? null,
    pricePct: num(pricePct, 3),
    quadrant,
    note: `${quadrant}${oiPct != null ? `，OI 变化 ${num(oiPct, 2)}%` : ''}`,
  };
}

function anomaliesOf(volume, morphology, oi, card) {
  const flags = [];
  if (volume.available && volume.ratio >= 2.2) flags.push('成交量异常放大');
  if (volume.available && volume.ratio <= 0.45) flags.push('成交量异常萎缩');
  if (morphology.notes && morphology.notes.some((n) => n.includes('假突破') || n.includes('假跌破'))) flags.push('疑似假突破/假跌破');
  if (morphology.notes && morphology.notes.some((n) => n.includes('振幅扩张')) && volume.ratio >= 1.5) flags.push('放量且波动扩张');
  if (oi.available && Math.abs(oi.oiDeltaPct || 0) >= 3) flags.push('OI 变化偏大');
  if (card && card.eventLabel) flags.push(`卡片事件：${card.eventLabel}`);
  if (card && card.judgment && card.judgment.label) flags.push(`判定：${card.judgment.label}`);
  return flags;
}

function assetKind(symbol, universe) {
  const hit = universe.find((a) => a.symbol === symbol);
  if (hit) return hit;
  const cryptoLike = /^[A-Z0-9]{2,15}$/.test(symbol) && !['QQQ', 'SPY', 'IWM', 'DIA', 'SMH'].includes(symbol);
  return { symbol, name: symbol, group: cryptoLike ? 'crypto' : 'tradfi', kind: cryptoLike ? 'crypto' : 'tradfi' };
}

function tfFor(asset, requested) {
  const allowed = asset.kind === 'crypto' ? ['15m', '1h', '4h', '1d'] : ['1h', '4h', '1d', '1w'];
  if (requested && allowed.includes(requested)) return requested;
  if (requested === '30m' && asset.kind === 'crypto') return '15m';
  if (requested === '3d') return '1d';
  if (requested === '1w' && asset.kind === 'crypto') return '1d';
  if (requested === '15m' && asset.kind !== 'crypto') return '1h';
  return asset.kind === 'crypto' ? '15m' : '1h';
}

async function analyzeOne(symbol, timeframe, card, universe) {
  const asset = assetKind(symbol, universe);
  const tf = tfFor(asset, timeframe);
  try {
    const series = await loadSeries(asset, tf, false);
    const volume = describeVolume(series.rows);
    const morphology = describeMorphology(series.rows);
    const oi = describeOi(card, series.rows);
    const flags = anomaliesOf(volume, morphology, oi, card);
    return {
      symbol,
      name: asset.name,
      kind: asset.kind,
      timeframe: tf,
      source: series.source,
      bars: series.rows.length,
      volume,
      oi,
      morphology,
      anomalies: flags,
      card: card ? {
        eventLabel: card.eventLabel || null,
        lastLine: card.lastLine || null,
        side: card.side || null,
      } : null,
    };
  } catch (err) {
    return {
      symbol,
      timeframe: tf,
      error: String(err.message || err),
      card: card ? { eventLabel: card.eventLabel || null, lastLine: card.lastLine || null } : null,
    };
  }
}

function ruleNarrative(items, question, timeframe) {
  const lines = [];
  lines.push(`卡片分析 ${hkNow()} 香港时间。周期按请求 ${timeframe || '默认'} 映射后计算。`);
  if (question) lines.push(`问题：${question}`);
  for (const item of items) {
    if (item.error) {
      lines.push(`${item.symbol} ${item.timeframe}：数据不足（${item.error}）。`);
      continue;
    }
    const bits = [
      `${item.symbol} ${item.timeframe}`,
      item.morphology && item.morphology.label,
      item.volume && item.volume.note,
      item.oi && item.oi.note,
    ].filter(Boolean);
    if (item.anomalies && item.anomalies.length) bits.push(`异常：${item.anomalies.join('、')}`);
    else bits.push('未见突出异常');
    lines.push(`${bits.join('；')}。`);
  }
  lines.push('以上是规则计算结果，不构成投资建议。');
  return lines.join('\n');
}

async function reviewWithComposer(facts, question, history) {
  if (!process.env.CURSOR_API_KEY) {
    return { available: false, reason: '未配置 CURSOR_API_KEY，已返回规则分析' };
  }
  let Agent;
  try {
    ({ Agent } = await import('@cursor/sdk'));
  } catch (err) {
    return { available: false, reason: `Composer 不可用：${err.message}` };
  }
  const fs = require('fs');
  const path = require('path');
  const dir = path.join(__dirname, '..', 'data', 'composer-review');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'card-facts.json'), JSON.stringify({ question, history: (history || []).slice(-6), facts }, null, 2));
  const prompt = [
    '只阅读 card-facts.json，只输出中文分析，不要修改文件。',
    '针对卡片列表里的币种和周期，说明量能、OI、形态和异常判断。',
    '只能使用文件中的数字和文字，禁止编造行情，禁止下单指令和收益承诺。',
    '先给结论，再按标的列出依据。缺数据就写明缺失。',
  ].join('\n');
  try {
    const result = await Promise.race([
      Agent.prompt(prompt, {
        apiKey: process.env.CURSOR_API_KEY,
        model: { id: 'composer-2.5' },
        local: { cwd: dir },
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('composer timeout')), 120000)),
    ]);
    return {
      available: true,
      model: 'composer-2.5',
      status: result.status,
      text: typeof result.result === 'string' ? result.result : '',
    };
  } catch (err) {
    return { available: false, reason: String(err.message || err) };
  }
}

async function analyzeCards(body = {}) {
  const universe = loadUniverse();
  const cards = Array.isArray(body.cards) ? body.cards : [];
  let symbols = Array.isArray(body.symbols) ? body.symbols.map((s) => String(s).toUpperCase().replace(/USDT$/, '')) : [];
  if (!symbols.length) symbols = cards.map((c) => String(c.symbol || '').toUpperCase()).filter(Boolean);
  symbols = [...new Set(symbols)].slice(0, 12);
  const timeframe = body.timeframe ? String(body.timeframe) : '';
  const cardMap = new Map(cards.map((c) => [String(c.symbol || '').toUpperCase(), c]));
  const items = [];
  for (const symbol of symbols) {
    items.push(await analyzeOne(symbol, timeframe, cardMap.get(symbol), universe));
  }
  const question = String(body.question || '').slice(0, 500);
  const sessionId = String(body.sessionId || 'default').slice(0, 80);
  const prev = sessions.get(sessionId) || [];
  const rules = ruleNarrative(items, question, timeframe);
  let composer = { available: false, reason: '本轮使用规则分析' };
  if (body.composer !== false) {
    composer = await reviewWithComposer(items, question, prev);
  }
  const answer = composer.available && composer.text ? composer.text : rules;
  const turn = { at: new Date().toISOString(), question, answer, symbols, timeframe };
  prev.push(turn);
  sessions.set(sessionId, prev.slice(-12));
  const latest = readLatest();
  return {
    generatedAtHkt: hkNow(),
    timeframe: timeframe || null,
    symbols,
    items,
    answer,
    rules,
    composer,
    history: sessions.get(sessionId),
    opportunityHint: latest ? {
      generatedAtHkt: latest.generatedAtHkt,
      opportunities: (latest.opportunities || []).filter((o) => symbols.includes(o.symbol)).slice(0, 8),
    } : null,
    disclaimer: '量能、OI、形态与异常判断仅供研究，不构成投资建议。',
  };
}

module.exports = {
  analyzeCards,
  describeMorphology,
  describeVolume,
  describeOi,
  anomaliesOf,
  assetKind,
  tfFor,
};
