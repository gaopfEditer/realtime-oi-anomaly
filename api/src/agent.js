const fs = require('fs');
const path = require('path');
const { netFetch } = require('./net-fetch');
const { getHistory } = require('./research');
const { buildStrategyPayload, buildContext } = require('./strategies');
const { buildDecisionPayload } = require('./decision');

const PAYLOAD_TTL_MS = 30 * 60 * 1000;
const NEWS_TTL_MS = 30 * 60 * 1000;
const MEMORY_PATH = path.join(__dirname, '..', 'data', 'agent-memory.json');
const SNAP_MAX = 500;
const LOG_MAX = 500;
const OPP_MAX = 800;
const EXP_MAX = 600;
const HISTORY_MAX = 40;
const STOP_ATR = 1.5;
const TARGET_R = 2;
const MAX_BARS = 10;
const DAY_MS = 86400000;

const FOCUS = [
  { key: 'QQQ', name: '纳指100 ETF', cls: '美股指数', core: true },
  { key: 'BTC', name: '比特币', cls: '加密', core: true },
  { key: 'NVDA', name: '英伟达', cls: '龙头股', core: true },
  { key: 'ETH', name: '以太坊', cls: '加密', core: true },
  { key: 'GLD', name: '黄金（GLD 代理 XAU）', cls: '商品 / 避险', core: true },
  { key: 'SPY', name: '标普500 ETF', cls: '美股指数' },
  { key: 'SMH', name: '半导体 ETF', cls: '板块' },
  { key: 'IWM', name: '罗素2000 ETF', cls: '美股指数' },
  { key: 'TLT', name: '长债 ETF', cls: '债券' },
  { key: 'HYG', name: '高收益债 ETF', cls: '信用' },
];

const FEEDS = [
  {
    id: 'yahoo',
    name: 'Yahoo Finance',
    url: 'https://feeds.finance.yahoo.com/rss/2.0/headline?s=QQQ,NVDA,BTC-USD,ETH-USD,GLD,SPY&region=US&lang=en-US',
  },
  { id: 'marketwatch', name: 'MarketWatch', url: 'https://feeds.content.dowjones.io/public/rss/mw_topstories' },
  { id: 'cointelegraph', name: 'Cointelegraph', url: 'https://cointelegraph.com/rss' },
  { id: 'fed', name: '美联储', url: 'https://www.federalreserve.gov/feeds/press_all.xml' },
];

const NEWS_TAGS = [
  { tag: 'BTC', words: [/bitcoin/i, /\bbtc\b/i, /spot bitcoin/i] },
  { tag: 'ETH', words: [/ethereum/i, /\beth\b/i, /\bether\b/i] },
  { tag: 'NVDA', words: [/nvidia/i, /\bnvda\b/i, /ai chip/i, /\bgpu\b/i] },
  { tag: 'QQQ', words: [/nasdaq/i, /\bqqq\b/i, /tech stocks?/i] },
  { tag: 'GLD', words: [/gold/i, /bullion/i, /\bxau\b/i] },
  { tag: 'SPY', words: [/s&p ?500/i, /\bspy\b/i, /wall street/i] },
  {
    tag: 'MACRO',
    words: [/federal reserve/i, /\bfed\b/i, /\bfomc\b/i, /\bcpi\b/i, /inflation/i, /treasury/i,
      /yield/i, /rate (cut|hike)/i, /tariff/i, /jobs report/i, /payrolls/i, /dollar/i],
  },
];

const GRADE_RANK = { A: 4, B: 3, C: 2, D: 1 };
const GRADE_ORDER = ['A', 'B', 'C', 'D'];

const STATE_TEXT = {
  triggered: '触发',
  waiting: '等待',
  conflict: '冲突',
};

let payloadCache = { at: 0, payload: null };
let newsCache = { at: 0, data: null, lastGood: null };
let inFlight = null;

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

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

function dayDiff(a, b) {
  if (!a || !b) return null;
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

function weekKey(date) {
  const d = new Date(`${date}T00:00:00Z`);
  const day = d.getUTCDay();
  const diff = (day + 6) % 7;
  d.setUTCDate(d.getUTCDate() - diff);
  return d.toISOString().slice(0, 10);
}

function isoWeek(date) {
  const d = new Date(`${date}T00:00:00Z`);
  const target = new Date(d.valueOf());
  const dayNr = (d.getUTCDay() + 6) % 7;
  target.setUTCDate(target.getUTCDate() - dayNr + 3);
  const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4));
  const diff = target - firstThursday;
  const week = 1 + Math.round(diff / (7 * DAY_MS));
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function retKAt(x, date, k) {
  if (!x || !date) return null;
  let i = -1;
  for (let j = x.rows.length - 1; j >= 0; j -= 1) {
    if (x.rows[j].date <= date) { i = j; break; }
  }
  if (i - k < 0) return null;
  const a = x.c[i - k];
  if (!(a > 0)) return null;
  return x.c[i] / a - 1;
}

// ---------- news ----------

function decodeEntities(s) {
  return String(s)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCharCode(parseInt(n, 16)));
}

function stripHtml(s) {
  return decodeEntities(String(s || ''))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function xmlValue(block, tag) {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return m ? stripHtml(m[1]) : '';
}

function xmlAttr(block, tag, attr) {
  const m = block.match(new RegExp(`<${tag}[^>]*${attr}=["']([^"']+)["'][^>]*>`, 'i'));
  return m ? decodeEntities(m[1]) : '';
}

function parseFeed(xml, feed) {
  const items = [];
  let blocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
  if (!blocks.length) blocks = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [];
  for (const block of blocks.slice(0, 20)) {
    const title = xmlValue(block, 'title');
    const link = xmlValue(block, 'link') || xmlAttr(block, 'link', 'href');
    if (!title || !link) continue;
    const summary = xmlValue(block, 'description') || xmlValue(block, 'summary');
    const pubRaw = xmlValue(block, 'pubDate') || xmlValue(block, 'published') || xmlValue(block, 'updated');
    const ts = pubRaw ? Date.parse(pubRaw) : NaN;
    let domain = '';
    try { domain = new URL(link).hostname.replace(/^www\./, ''); } catch (_err) { domain = ''; }
    const text = `${title} ${summary}`;
    const tags = NEWS_TAGS.filter((t) => t.words.some((re) => re.test(text))).map((t) => t.tag);
    items.push({
      id: `${feed.id}:${link}`.slice(0, 240),
      title,
      url: link,
      source: feed.name,
      domain,
      summary: summary.slice(0, 220),
      publishedAt: Number.isFinite(ts) ? new Date(ts).toISOString() : null,
      ageH: Number.isFinite(ts) ? round((Date.now() - ts) / 3600000, 1) : null,
      tags: [...new Set(tags)],
      titleKey: title.toLowerCase().replace(/\s+[-–—|]\s+[^-–—|]{2,32}$/, '').replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ').trim().slice(0, 110),
    });
  }
  return items;
}

async function fetchFeed(feed) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 9000);
    try {
      const res = await netFetch(feed.url, {
        signal: ctl.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; EzRadarResearch/1.0)',
          Accept: 'application/rss+xml, application/xml, text/xml, */*',
        },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const xml = await res.text();
      return parseFeed(xml, feed);
    } catch (err) {
      lastErr = err;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 400));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

async function loadNews(force) {
  const now = Date.now();
  if (!force && newsCache.data && now - newsCache.at < NEWS_TTL_MS) {
    return { ...newsCache.data, cached: true };
  }
  const sources = [];
  const all = [];
  await Promise.all(FEEDS.map(async (feed) => {
    try {
      const items = await fetchFeed(feed);
      sources.push({ id: feed.id, name: feed.name, ok: true, count: items.length, error: null });
      all.push(...items);
    } catch (err) {
      sources.push({
        id: feed.id, name: feed.name, ok: false, count: 0,
        error: String(err.message || err).slice(0, 120),
      });
    }
  }));

  const okCount = sources.filter((s) => s.ok).length;
  let status = okCount === FEEDS.length ? 'ok' : okCount > 0 ? 'partial' : 'error';
  let items = all;
  if (status === 'error') {
    const good = newsCache.lastGood;
    if (good && now - good.at < 6 * 3600 * 1000) {
      status = 'stale';
      items = good.items;
    } else {
      items = [];
    }
  }

  const byUrl = new Map();
  for (const item of items) {
    if (!byUrl.has(item.url)) byUrl.set(item.url, item);
  }
  const unique = [...byUrl.values()];
  const domainMap = new Map();
  for (const item of unique) {
    if (!domainMap.has(item.titleKey)) domainMap.set(item.titleKey, new Set());
    if (item.domain) domainMap.get(item.titleKey).add(item.domain);
  }
  for (const item of unique) {
    const domains = domainMap.get(item.titleKey) || new Set();
    item.verification = domains.size >= 2 ? 'multi_domain' : 'single';
    item.verificationLabel = domains.size >= 2 ? '多域出现，未独立核验' : '单一来源，未核验';
    item.domainCount = domains.size;
  }
  unique.sort((a, b) => (Date.parse(b.publishedAt || '') || 0) - (Date.parse(a.publishedAt || '') || 0));
  const data = {
    status,
    fetchedAt: now,
    sources,
    items: unique.slice(0, 60),
    note: status === 'error'
      ? '新闻源全部不可用：信息维度不计分，也不会被当作“无新闻”。'
      : status === 'stale'
        ? '新闻源本次不可用，沿用 6 小时内缓存；旧闻不参与 72 小时信息加分。'
        : '公开 RSS 标题与摘要，关键词映射资产；转载不等于独立验证，信息只作低权重证据。',
  };
  newsCache = { at: now, data, lastGood: status === 'ok' || status === 'partial' ? { at: now, items: unique } : newsCache.lastGood };
  return data;
}

function assetNews(asset, news) {
  if (!news || news.status === 'error') {
    return { available: false, status: 'missing', score: null, count: 0, freshCount: 0, items: [] };
  }
  const all = (news.items || []).filter((i) => (i.tags || []).includes(asset));
  const fresh = all.filter((i) => i.ageH != null && i.ageH <= 72);
  let score = 0;
  let best = 0;
  for (const item of fresh) {
    const base = item.verification === 'multi_domain' ? 0.8 : 0.45;
    const rec = item.ageH <= 12 ? 1 : item.ageH <= 24 ? 0.85 : item.ageH <= 48 ? 0.7 : 0.55;
    best = Math.max(best, base * rec);
  }
  score = clamp(best + Math.min(0.15, Math.max(0, fresh.length - 1) * 0.04), 0, 1);
  return {
    available: true,
    status: 'ok',
    score: round(score, 3),
    count: all.length,
    freshCount: fresh.length,
    items: all.slice(0, 3).map((i) => ({
      title: i.title, url: i.url, source: i.source, domain: i.domain,
      publishedAt: i.publishedAt, ageH: i.ageH,
      verification: i.verification, verificationLabel: i.verificationLabel,
    })),
  };
}

// ---------- weekly structure ----------

function buildWeekly(rows) {
  if (!rows || rows.length < 70) return { status: 'thin', note: '周线样本不足 70 根日线' };
  const weeks = [];
  for (const row of rows) {
    const key = weekKey(row.date);
    let w = weeks[weeks.length - 1];
    if (!w || w.key !== key) {
      w = {
        key, start: row.date, end: row.date, close: row.c,
        high: row.h != null ? row.h : row.c, low: row.l != null ? row.l : row.c,
        volume: row.v != null ? row.v : 0,
      };
      weeks.push(w);
    } else {
      w.end = row.date;
      w.close = row.c;
      w.high = Math.max(w.high, row.h != null ? row.h : row.c);
      w.low = Math.min(w.low, row.l != null ? row.l : row.c);
      w.volume += row.v != null ? row.v : 0;
    }
  }
  // 当前周可能未走完，结构判断只用到上一完整周，避免把半天数据当周线
  const completed = weeks.slice(0, -1);
  if (completed.length < 12) return { status: 'thin', note: '完整周线不足 12 根' };
  const closes = completed.map((w) => w.close);
  let ema = closes[0];
  const ema10 = [ema];
  const k = 2 / (10 + 1);
  for (let i = 1; i < closes.length; i += 1) {
    ema = closes[i] * k + ema * (1 - k);
    ema10.push(ema);
  }
  const i = completed.length - 1;
  const last = completed[i];
  const e = ema10[i];
  const slope = e > 0 && i >= 3 ? (e - ema10[i - 3]) / e : null;
  let trend = 'range';
  if (slope != null && last.close > e * 1.001 && slope > 0.0005) trend = 'up';
  else if (slope != null && last.close < e * 0.999 && slope < -0.0005) trend = 'down';
  const current = weeks[weeks.length - 1];
  return {
    status: 'ok',
    trend,
    trendLabel: trend === 'up' ? '周线上行' : trend === 'down' ? '周线下行' : '周线震荡',
    close: round(last.close, 2),
    ema10: round(e, 2),
    slope: round(slope, 4),
    week: last.key,
    weekEnd: last.end,
    currentWeek: {
      key: current.key,
      end: current.end,
      close: round(current.close, 2),
      partial: true,
    },
    evidence: [
      `周线（截至 ${last.end}）收盘 ${num(last.close)}，EMA10W ${num(e)}，3 周斜率 ${pct(slope)}`,
      `当前周 ${current.key}（${current.end}）未计入趋势，避免用未完成周冒充确认`,
    ],
  };
}

// ---------- scoring ----------

function bandTone(bias) {
  return bias && bias.bias ? bias.bias.tone : 'flat';
}

function timeframeScore(opp, bias, weekly) {
  const tone = bandTone(bias);
  if (!weekly || weekly.status !== 'ok') {
    return {
      score: 0.4, status: 'partial',
      evidence: [weekly?.note || '周线结构不可用，只按 1D 判断'],
      conflict: false,
      note: '1D 可用，W1 不可用；未用 4H/1H 冒充',
    };
  }
  if (tone === 'up' && weekly.trend === 'up') {
    return { score: 1, status: 'ok', evidence: ['日线偏多与周线上行一致', weekly.evidence[0]], conflict: false };
  }
  if (tone === 'down' && weekly.trend === 'down') {
    return { score: 1, status: 'ok', evidence: ['日线偏空与周线下行一致', weekly.evidence[0]], conflict: false };
  }
  if (tone === 'flat' || weekly.trend === 'range') {
    return { score: 0.5, status: 'ok', evidence: [`日线 ${bias.bias.label}，${weekly.trendLabel}`, weekly.evidence[0]], conflict: false };
  }
  return {
    score: 0.12, status: 'ok', conflict: true,
    evidence: [`日线 ${bias.bias.label} 与${weekly.trendLabel}方向相反`, weekly.evidence[0]],
  };
}

function confirmationScore(opp, bias, ctx) {
  const i = ctx.rows.length - 1;
  const f = ctx.f[i];
  if (!f) return { score: 0, status: 'missing', evidence: ['日线特征缺失'] };
  const long = opp.direction === 'long';
  let s = 0;
  const evidence = [];
  if (long ? ctx.c[i] > ctx.ema20[i] : ctx.c[i] < ctx.ema20[i]) {
    s += 0.3;
    evidence.push(long ? '收盘位于 EMA20 上方' : '收盘位于 EMA20 下方');
  }
  if (long ? ctx.ema20[i] > ctx.ema50[i] : ctx.ema20[i] < ctx.ema50[i]) {
    s += 0.2;
    evidence.push(long ? 'EMA20 高于 EMA50' : 'EMA20 低于 EMA50');
  }
  if (f.ret5 != null && Math.sign(f.ret5) === (long ? 1 : -1)) {
    s += 0.2;
    evidence.push(`5 日收益 ${pct(f.ret5)}`);
  }
  if (f.ret20 != null && Math.sign(f.ret20) === (long ? 1 : -1)) {
    s += 0.15;
    evidence.push(`20 日收益 ${pct(f.ret20)}`);
  }
  if (f.volRatio != null && f.volRatio >= 1.2) {
    s += 0.1;
    evidence.push(`量比 ${num(f.volRatio)}`);
  } else if (f.volRatio != null && f.volRatio < 0.8) {
    evidence.push(`量比 ${num(f.volRatio)}，量能确认不足`);
  }
  if (f.rsi != null && ((long && f.rsi >= 72) || (!long && f.rsi <= 28))) {
    s -= 0.05;
    evidence.push(`RSI ${num(f.rsi, 1)} 处于反向极值，追单风险上升`);
  }
  if (opp.state === 'triggered') {
    s += 0.05;
    evidence.push('当日策略规则已触发（收盘确认）');
  }
  return { score: round(clamp(s, 0, 1), 3), status: 'ok', evidence: evidence.slice(0, 4) };
}

function strategyScore(opp) {
  const stats = opp.stats || {};
  const trades = Number(stats.trades) || 0;
  if (!trades) {
    return { score: 0.12, status: 'missing', evidence: ['该资产没有可用的策略级回测样本'] };
  }
  let s = 0.05;
  if (trades >= 30) s += 0.35;
  else if (trades >= 10) s += 0.2;
  const exp = stats.expR != null ? Number(stats.expR) : null;
  if (exp != null) s += clamp(0.35 + exp / 2.5, 0.05, 0.75);
  else s += 0.05;
  const test = stats.testExpR != null ? Number(stats.testExpR) : null;
  if (test != null) s += clamp(0.15 + test / 2, 0, 0.3);
  const key = opp.status && opp.status.key;
  if (key === 'ok') s += 0.1;
  else if (key === 'decay') s -= 0.1;
  else if (key === 'weak') s -= 0.2;
  else if (key === 'thin') s -= 0.15;
  const evidence = [
    `资产级 ${trades} 笔，期望 ${stats.expR == null ? '—' : `${num(stats.expR)}R`}，样本外 ${stats.testExpR == null ? '—' : `${num(stats.testExpR)}R`}`,
  ];
  if (trades < 30) evidence.push(`样本 ${trades} 笔 < 30，评级封顶 B`);
  if (exp != null && exp <= 0) evidence.push('资产期望 ≤ 0，不允许进入 A/B 高位');
  if (key) evidence.push(`策略状态：${opp.status.label || key}`);
  return { score: round(clamp(s, 0, 1), 3), status: 'ok', evidence };
}

function regimeScore(opp, bias, strategy, regime) {
  let s = 0.35;
  const evidence = [];
  const active = (bias && bias.state && bias.state.active) || [];
  const stateKey = bias && bias.state ? bias.state.key : null;
  const regimes = (strategy && strategy.regimes) || [];
  if (regimes.length) {
    if (regimes.includes(stateKey) || active.some((a) => regimes.includes(a))) {
      s = 0.75;
      evidence.push(`策略适配状态命中：${bias.state.label || stateKey}`);
    } else {
      s = 0.25;
      evidence.push(`当前状态 ${bias?.state?.label || stateKey || '未知'} 不在策略适配列表`);
    }
  } else {
    s = 0.6;
    evidence.push('策略不限制市场状态');
  }
  const long = opp.direction === 'long';
  const riskAsset = ['QQQ', 'SPY', 'IWM', 'SMH', 'HYG', 'BTC', 'ETH', 'NVDA'].includes(opp.symbol);
  const hedgeAsset = ['GLD', 'TLT'].includes(opp.symbol);
  let support = false;
  let oppose = false;
  if (regime.key === 'risk_on') {
    if (riskAsset) { support = long; oppose = !long; }
    else if (hedgeAsset) { support = !long; oppose = long; }
  } else if (regime.key === 'risk_off') {
    if (riskAsset) { support = !long; oppose = long; }
    else if (hedgeAsset) { support = long; oppose = !long; }
  }
  if (support) {
    s += 0.25;
    evidence.push(`市场环境 ${regime.label} 与${riskAsset ? '风险资产' : hedgeAsset ? '避险资产' : '该资产'}方向一致`);
  } else if (oppose) {
    s -= 0.2;
    evidence.push(`市场环境 ${regime.label} 与${riskAsset ? '风险资产' : hedgeAsset ? '避险资产' : '该资产'}方向相反`);
  } else {
    evidence.push(`市场环境 ${regime.label} 不直接支持方向`);
  }
  if (regime.key === 'compression' || regime.key === 'divergence') {
    s -= 0.05;
    evidence.push('环境本身存在分化/压缩，方向可靠性下降');
  }
  return { score: round(clamp(s, 0, 1), 3), status: 'ok', evidence, oppose };
}

function evidenceSources(opp, regime, newsInfo, trades) {
  const sources = [{
    key: 'price_ohlcv',
    label: '日线价格结构',
    note: '1D 偏置与 W1 均由同一 OHLCV 派生，只计一份独立证据',
  }];
  if (trades >= 5) sources.push({ key: 'strategy_backtest', label: '策略资产级回测', note: '独立于单资产价格的规则样本' });
  if (regime.key !== 'neutral') sources.push({ key: 'macro_regime', label: '跨资产环境', note: '其他资产的日线派生，不是同一标的价格' });
  if (newsInfo.available && newsInfo.freshCount > 0) sources.push({ key: 'news', label: '公开新闻标题', note: '未核验，低权重' });
  return sources;
}

function gradeFromScore(score) {
  if (score >= 0.74) return 'A';
  if (score >= 0.6) return 'B';
  if (score >= 0.44) return 'C';
  return 'D';
}

function gradeOpportunities({ opportunities, biasMap, ctxs, weeklyMap, regime, strategyMap, strategyPayload, news, newsStatus }) {
  const out = [];
  for (const opp of opportunities || []) {
    const bias = biasMap.get(opp.symbol);
    const ctx = ctxs[opp.symbol];
    if (!bias || !ctx) continue;
    const strategy = strategyMap.get(opp.strategyId) || null;
    const weekly = weeklyMap[opp.symbol] || null;
    const newsInfo = assetNews(opp.symbol, news);
    const stats = opp.stats || {};
    const trades = Number(stats.trades) || 0;
    const localWeak = Boolean(opp.weak) || (stats.expR != null && Number(stats.expR) <= 0);
    const sig = strategyScore(opp);
    const tf = timeframeScore(opp, bias, weekly);
    const conf = confirmationScore(opp, bias, ctx);
    const reg = regimeScore(opp, bias, strategy, regime);
    const infoStatus = newsInfo.available ? 'ok' : 'missing';
    const dims = [
      { key: 'strategy', label: '策略质量', weight: 25, score: sig.score, status: sig.status, evidence: sig.evidence },
      { key: 'timeframe', label: '周期一致（1D + W1）', weight: 20, score: tf.score, status: tf.status, evidence: tf.evidence },
      { key: 'confirmation', label: '量价确认', weight: 20, score: conf.score, status: conf.status, evidence: conf.evidence },
      { key: 'regime', label: '环境匹配', weight: 20, score: reg.score, status: reg.status, evidence: reg.evidence },
      {
        key: 'info', label: '信息支持', weight: 15,
        score: newsInfo.available ? newsInfo.score : null,
        status: infoStatus,
        evidence: newsInfo.available
          ? (newsInfo.freshCount ? newsInfo.items.map((i) => `「${i.title}」（${i.source}，${i.ageH == null ? '时间未知' : `${num(i.ageH, 0)}h`}）`) : ['72 小时内没有与该资产直接相关的新闻标题'])
          : ['新闻源不可用：该项不参与归一，不按 0 分处理'],
      },
    ];
    const usable = dims.filter((d) => d.status !== 'missing' && d.score != null);
    const weightSum = usable.reduce((s, d) => s + d.weight, 0);
    let raw = weightSum ? usable.reduce((s, d) => s + d.score * d.weight, 0) / weightSum : 0;
    const caps = [];
    const cap = (g, reason) => caps.push({ grade: g, reason });
    const latestDates = Object.values(regime.asOf || {});
    const latestGlobal = latestDates.sort().pop();
    const staleDays = dayDiff(bias.date, latestGlobal);
    if (opp.conflict) {
      raw -= 0.2;
      cap('C', '策略方向与资产偏置冲突，只能记录，不能评 A/B');
    }
    if (localWeak) {
      raw -= 0.15;
      cap('C', '资产级期望 ≤ 0，评级封顶 C');
    }
    if (tf.conflict) {
      raw -= 0.1;
      cap('B', '日线与周线方向相反，封顶 B');
    }
    if (reg.oppose) cap('B', '资产方向与市场环境相反，封顶 B');
    if (trades > 0 && trades < 30) cap('B', `资产样本 ${trades} 笔 < 30，不允许评 A`);
    if (staleDays != null && staleDays > 5) {
      raw -= 0.05;
      cap('B', `最新日线落后共同日 ${staleDays} 天，封顶 B`);
    }
    const sources = evidenceSources(opp, regime, newsInfo, trades);
    if (sources.length < 2) {
      cap('B', '独立证据来源 < 2，不允许评 A');
      if (trades < 30) cap('C', '独立证据不足且样本 < 30，封顶 C');
    }
    const statusKey = opp.status && opp.status.key;
    if (statusKey === 'thin') cap('C', '策略样本不足，封顶 C');
    else if (statusKey === 'weak') cap('C', '策略样本外无优势，封顶 C');
    else if (statusKey === 'decay') cap('B', '策略近期衰减，封顶 B');
    raw = round(clamp(raw, 0, 1), 3);
    let grade = gradeFromScore(raw);
    for (const c of caps) {
      if (GRADE_RANK[c.grade] < GRADE_RANK[grade]) grade = c.grade;
    }
    const whyNotA = [];
    for (const c of caps) whyNotA.push(c.reason);
    if (GRADE_RANK[grade] < GRADE_RANK.A && raw < 0.74) whyNotA.push(`综合分 ${num(raw * 100, 0)} 低于 A 级阈值 74`);
    if (!whyNotA.length) whyNotA.push('满足 A 级工程门槛：综合分 ≥74、样本 ≥30、独立证据 ≥2、无硬性冲突');
    const signalDate = opp.date || bias.date;
    out.push({
      ...opp,
      lifeKey: `${opp.strategyId}|${opp.symbol}|${opp.direction}`,
      stateText: STATE_TEXT[opp.state] || opp.state,
      signalDate,
      baseDate: bias.date,
      baseClose: opp.levels?.close ?? bias.close,
      grade,
      gradeLabel: `${grade} 级`,
      priority: raw,
      dims,
      weightsUsed: usable.reduce((acc, d) => { acc[d.key] = round(d.weight / (weightSum || 1) * 100, 1); return acc; }, {}),
      dimsNote: usable.length < dims.length
        ? `信息源不可用：已按可用维度重新归一（合计 100%），缺失项没有当作 0 分。`
        : '五维权重 25/20/20/20/15；时间框架只用真实的 1D + 由日线聚合的 W1，4H/1H 未接入。',
      evidenceSources: sources,
      independence: sources.length,
      caps,
      whyNotA,
      news: newsInfo,
      weekly,
      tradeSamples: trades,
      staleDays,
      gradeNote: '工程打分与硬性封顶，不是模型置信度，也不是胜率预测；阈值未校准。',
    });
  }
  out.sort((a, b) => (GRADE_RANK[b.grade] - GRADE_RANK[a.grade]) || (b.priority - a.priority));
  return out;
}

// ---------- changes ----------

function buildChanges(prev, current, graded) {
  if (!prev) {
    return [{ level: 'P3', kind: 'first', text: '首次生成 Agent 快照：暂无历史变化可对比，后续按共同交易日比较。' }];
  }
  const changes = [];
  if (prev.regime?.key !== current.regime.key) {
    changes.push({
      level: 'P0', kind: 'regime',
      text: `市场环境 ${prev.regime?.label || '未知'} → ${current.regime.label}（评分 ${current.regime.score}）`,
    });
  }
  const core = new Set(FOCUS.filter((f) => f.core).map((f) => f.key));
  const prevBias = prev.biases || {};
  for (const b of current.biases) {
    const old = prevBias[b.symbol];
    if (!old || old.b === b.bias.key) continue;
    const signFlip = Math.sign(old.sc) !== Math.sign(b.score) && old.b !== 'neutral' && b.bias.key !== 'neutral';
    const strong = Math.abs(old.sc) >= 3.5 || Math.abs(b.score) >= 3.5;
    if (!signFlip && Math.abs(old.sc) < 1.5 && Math.abs(b.score) < 1.5) continue;
    const level = signFlip && strong ? (core.has(b.symbol) ? 'P0' : 'P1') : 'P2';
    changes.push({
      level, kind: 'bias',
      text: `${b.name} 偏置 ${old.b} → ${b.bias.key}（评分 ${old.sc} → ${b.score}）`,
    });
  }

  const prevOpps = prev.opps || {};
  const curOpps = {};
  for (const o of graded) {
    curOpps[o.lifeKey] = { state: o.state, grade: o.grade, score: o.priority, id: o.id, symbol: o.symbol, name: o.name };
  }
  for (const [key, cur] of Object.entries(curOpps)) {
    const old = prevOpps[key];
    if (!old) {
      changes.push({
        level: cur.grade === 'A' || cur.grade === 'B' ? 'P1' : 'P3',
        kind: 'new',
        text: `新增机会 ${cur.symbol} ${cur.state}，评级 ${cur.grade}（优先分 ${num(cur.score * 100, 0)}）`,
      });
      continue;
    }
    if (old.state !== cur.state) {
      changes.push({
        level: cur.state === 'triggered' ? 'P2' : 'P3', kind: 'state',
        text: `${cur.symbol} 机会状态 ${old.state} → ${cur.state}`,
      });
    }
    if (old.grade !== cur.grade) {
      const up = GRADE_RANK[cur.grade] > GRADE_RANK[old.grade];
      changes.push({
        level: up ? 'P2' : 'P3', kind: 'grade',
        text: `${cur.symbol} 机会评级 ${old.grade} → ${cur.grade}`,
      });
    }
  }
  for (const [key, old] of Object.entries(prevOpps)) {
    if (curOpps[key]) continue;
    if (old.state === 'triggered' || old.state === 'waiting') {
      changes.push({
        level: 'P2', kind: 'gone',
        text: `${old.symbol || key} 机会已不在当前列表（条件失效或已收盘）`,
      });
    }
  }
  changes.sort((a, b) => a.level.localeCompare(b.level));
  return changes.slice(0, 12);
}

// ---------- memory ----------

function loadMemory() {
  try {
    const raw = JSON.parse(fs.readFileSync(MEMORY_PATH, 'utf8'));
    return {
      version: 1,
      updatedAt: raw.updatedAt || null,
      snapshots: Array.isArray(raw.snapshots) ? raw.snapshots : [],
      opportunities: Array.isArray(raw.opportunities) ? raw.opportunities : [],
      researchLog: Array.isArray(raw.researchLog) ? raw.researchLog : [],
      experiments: Array.isArray(raw.experiments) ? raw.experiments : [],
    };
  } catch (_err) {
    return { version: 1, updatedAt: null, snapshots: [], opportunities: [], researchLog: [], experiments: [] };
  }
}

function saveMemory(mem) {
  try {
    fs.mkdirSync(path.dirname(MEMORY_PATH), { recursive: true });
    const tmp = `${MEMORY_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(mem));
    fs.renameSync(tmp, MEMORY_PATH);
  } catch (_err) { /* best effort */ }
}

function previousSnapshot(mem, date) {
  const older = mem.snapshots.filter((s) => s.d < date).sort((a, b) => (a.d < b.d ? 1 : -1));
  return older[0] || null;
}

function upsertSnapshot(mem, snap) {
  const i = mem.snapshots.findIndex((s) => s.d === snap.d);
  if (i >= 0) {
    snap.builds = (mem.snapshots[i].builds || 1) + 1;
    mem.snapshots[i] = snap;
  } else {
    snap.builds = 1;
    mem.snapshots.push(snap);
  }
  mem.snapshots.sort((a, b) => (a.d < b.d ? -1 : 1));
  if (mem.snapshots.length > SNAP_MAX) mem.snapshots = mem.snapshots.slice(-SNAP_MAX);
}

function upsertResearchLog(mem, entry) {
  const i = mem.researchLog.findIndex((e) => e.d === entry.d);
  if (i >= 0) {
    entry.builds = (mem.researchLog[i].builds || 1) + 1;
    mem.researchLog[i] = entry;
  } else {
    entry.builds = 1;
    mem.researchLog.push(entry);
  }
  mem.researchLog.sort((a, b) => (a.d < b.d ? -1 : 1));
  if (mem.researchLog.length > LOG_MAX) mem.researchLog = mem.researchLog.slice(-LOG_MAX);
}

function findTracked(mem, lifeKey, date) {
  const candidates = mem.opportunities
    .filter((r) => r.lifeKey === lifeKey)
    .sort((a, b) => (a.lastSeen < b.lastSeen ? 1 : -1));
  const last = candidates[0];
  if (last && dayDiff(last.lastSeen, date) != null && Math.abs(dayDiff(last.lastSeen, date)) <= 7) return last;
  return null;
}

function updateOpportunityLog(mem, graded, date) {
  for (const o of graded) {
    const rec = findTracked(mem, o.lifeKey, date);
    if (!rec) {
      const fresh = {
        trackId: `${o.lifeKey}@${date}`,
        lifeKey: o.lifeKey,
        oppId: o.id,
        symbol: o.symbol,
        name: o.name,
        direction: o.direction,
        strategyId: o.strategyId,
        firstSeen: date,
        lastSeen: date,
        state: o.state,
        grade: o.grade,
        entryGrade: o.grade,
        priority: o.priority,
        baseDate: o.baseDate || o.signalDate,
        baseClose: o.baseClose ?? o.levels?.close ?? null,
        history: [{ d: date, state: o.state, grade: o.grade, score: o.priority }],
      };
      mem.opportunities.push(fresh);
    } else {
      rec.lastSeen = date;
      rec.oppId = o.id;
      rec.state = o.state;
      rec.grade = o.grade;
      rec.priority = o.priority;
      const last = rec.history[rec.history.length - 1];
      if (!last || last.d !== date || last.state !== o.state || last.grade !== o.grade) {
        rec.history.push({ d: date, state: o.state, grade: o.grade, score: o.priority });
        if (rec.history.length > HISTORY_MAX) rec.history = rec.history.slice(-HISTORY_MAX);
      }
    }
    const row = rec || mem.opportunities[mem.opportunities.length - 1];
    if (o.state === 'triggered' && !o.conflict && !row.tradeEval) {
      const stopDist = o.levels && o.levels.stop != null && o.levels.close != null
        ? Math.abs(o.levels.close - o.levels.stop) : null;
      row.tradeEval = {
        type: 'trade', status: 'pending', signalDate: o.signalDate,
        stopDist, outcome: null, r: null, asOf: null, bars: 0,
      };
      row.tradeGrade = o.grade;
    }
    if (o.state !== 'triggered' && !row.dirEval) {
      row.dirEval = {
        type: 'direction', status: 'pending', baseDate: o.baseDate || o.signalDate,
        baseClose: o.baseClose ?? o.levels?.close ?? null, hit: null, fwd: null, asOf: null,
      };
    }
  }
}

function evaluateTracked(mem, history) {
  for (const rec of mem.opportunities) {
    const rows = history.series?.[rec.symbol];
    if (!rows || !rows.length) continue;
    if (rec.tradeEval && rec.tradeEval.status !== 'done') {
      const ev = rec.tradeEval;
      const sigDate = ev.signalDate || rec.baseDate;
      const i = rows.findIndex((r) => r.date === sigDate);
      if (i >= 0 && i + 1 < rows.length && ev.stopDist > 0) {
        const entryRow = rows[i + 1];
        const entry = entryRow.o != null ? entryRow.o : entryRow.c;
        const long = rec.direction === 'long';
        const stop = long ? entry - ev.stopDist : entry + ev.stopDist;
        const target = long ? entry + TARGET_R * ev.stopDist : entry - TARGET_R * ev.stopDist;
        ev.entry = round(entry, 2);
        ev.stop = round(stop, 2);
        ev.target = round(target, 2);
        let done = false;
        for (let j = i + 1; j <= Math.min(i + MAX_BARS, rows.length - 1); j += 1) {
          const hitStop = long ? rows[j].l <= stop : rows[j].h >= stop;
          if (hitStop) {
            ev.status = 'done'; ev.outcome = 'stopped'; ev.r = -1; ev.asOf = rows[j].date; ev.bars = j - i;
            done = true;
            break;
          }
          const hitTarget = long ? rows[j].h >= target : rows[j].l <= target;
          if (hitTarget) {
            ev.status = 'done'; ev.outcome = 'target'; ev.r = TARGET_R; ev.asOf = rows[j].date; ev.bars = j - i;
            done = true;
            break;
          }
        }
        if (!done) {
          const last = rows[rows.length - 1];
          ev.r = round(((last.c - entry) / ev.stopDist) * (long ? 1 : -1), 2);
          ev.asOf = last.date;
          ev.bars = rows.length - 1 - i;
          if (rows.length - 1 - i >= MAX_BARS) {
            ev.status = 'done'; ev.outcome = 'expired';
          } else {
            ev.status = 'open';
          }
        }
      }
    }
    if (rec.dirEval && rec.dirEval.status !== 'done' && rec.dirEval.baseClose > 0) {
      const ev = rec.dirEval;
      const i = rows.findIndex((r) => r.date === ev.baseDate);
      if (i >= 0 && i + 5 < rows.length) {
        const fwd = rows[i + 5].c / ev.baseClose - 1;
        ev.status = 'done';
        ev.fwd = round(fwd, 4);
        ev.hit = rec.direction === 'long' ? fwd > 0 : fwd < 0;
        ev.asOf = rows[i + 5].date;
      }
    }
  }
}

function opportunityStats(mem) {
  const byGrade = [];
  for (const grade of GRADE_ORDER) {
    const tracked = mem.opportunities.filter((r) => (r.entryGrade || r.grade) === grade);
    const tradeGroup = mem.opportunities.filter((r) => r.tradeGrade === grade);
    const dirGroup = mem.opportunities.filter((r) => (r.entryGrade || r.grade) === grade);
    if (!tracked.length && !tradeGroup.length) continue;
    const trades = tradeGroup.filter((r) => r.tradeEval && (r.tradeEval.status === 'done' || r.tradeEval.status === 'open'));
    const done = trades.filter((r) => r.tradeEval.status === 'done');
    const dirs = dirGroup.filter((r) => r.dirEval && r.dirEval.status === 'done');
    byGrade.push({
      grade,
      tracked: tracked.length,
      tradeSamples: trades.length,
      tradeDone: done.length,
      target: done.filter((r) => r.tradeEval.outcome === 'target').length,
      stopped: done.filter((r) => r.tradeEval.outcome === 'stopped').length,
      expired: done.filter((r) => r.tradeEval.outcome === 'expired').length,
      avgR: trades.length ? round(trades.reduce((s, r) => s + (r.tradeEval.r || 0), 0) / trades.length, 2) : null,
      directionSamples: dirs.length,
      directionHits: dirs.filter((r) => r.dirEval.hit).length,
      directionHitRate: dirs.length ? round(dirs.filter((r) => r.dirEval.hit).length / dirs.length, 3) : null,
    });
  }
  return {
    tracked: mem.opportunities.length,
    byGrade,
    note: '只统计 Agent 自己记录过的机会：触发机会按次日开盘、1.5 ATR 止损、2R 目标、最长 10 根日线；等待机会只验证 5 日方向，不是交易结果。样本随时间累积，不能外推为胜率。',
  };
}

// ---------- experiments ----------

function detectExperiments({ regime, biases, graded, news, ctxs, date }) {
  const out = [];
  const wk = isoWeek(date);
  const hasOpp = new Set(graded.map((o) => o.symbol));
  const inputs = regime.inputs || {};
  const push = (dedupKey, symbol, hypothesis, facts) => {
    out.push({ dedupKey, symbol, hypothesis, facts: facts.filter(Boolean) });
  };
  if (inputs.btcQqqCorr30 != null && Math.abs(inputs.btcQqqCorr30) < 0.25
    && Math.sign(inputs.btc5 || 0) !== Math.sign(inputs.qqq5 || 0)
    && Math.abs(inputs.btc5 || 0) > 0.01 && Math.abs(inputs.qqq5 || 0) > 0.01) {
    push(`corr:${wk}`, 'BTC', 'BTC 与美股联动是否失效：检验跨市场模板是否需要相关性 regime 过滤', [
      `BTC 5 日 ${pct(inputs.btc5)}，QQQ 5 日 ${pct(inputs.qqq5)}`,
      `BTC/QQQ 30 日收益相关 ${num(inputs.btcQqqCorr30)}（共同日 ${regime.asOfCommon}）`,
    ]);
  }
  if ((inputs.gld5 || 0) > 0.01 && (inputs.dxy5 || 0) > 0.005 && (inputs.us10yBp || 0) > 5) {
    push(`gold-macro:${wk}`, 'GLD', '黄金与美元、利率同向：检验避险交易是否被事件/央行买盘主导', [
      `GLD 5 日 ${pct(inputs.gld5)}，DXY 5 日 ${pct(inputs.dxy5)}，US10Y 5 日 +${num(inputs.us10yBp, 0)}bp`,
    ]);
  }
  if (inputs.smh5 != null && inputs.qqq5 != null && Math.abs(inputs.smh5 - inputs.qqq5) > 0.015) {
    push(`sector:${wk}`, 'SMH', '半导体相对强弱极值：检验板块轮动模板的相对强弱阈值', [
      `SMH 5 日 ${pct(inputs.smh5)}，相对 QQQ ${pct(inputs.smh5 - inputs.qqq5)}`,
    ]);
  }
  if (inputs.qqqAtrPctile != null && inputs.qqqAtrPctile <= 0.25 && !hasOpp.has('QQQ')) {
    push(`compression:${wk}`, 'QQQ', 'QQQ 波动压缩但策略库无对应触发：检验压缩突破模板的阈值是否过严', [
      `QQQ ATR 分位 ${num(inputs.qqqAtrPctile * 100, 0)}%，当前无 QQQ 机会`,
    ]);
  }
  for (const b of biases) {
    const x = ctxs[b.symbol];
    if (!x) continue;
    const f = x.f[x.rows.length - 1];
    if (f && f.volRatio != null && f.volRatio >= 2 && !hasOpp.has(b.symbol)) {
      push(`volume:${b.symbol}:${wk}`, b.symbol, '放量但策略库未触发：检验量价模板是否漏掉事件驱动放量', [
        `量比 ${num(f.volRatio)}，5 日 ${pct(f.ret5)}，当前无该资产机会`,
      ]);
    }
    if (Math.abs(b.score) >= 3.5 && !hasOpp.has(b.symbol)) {
      push(`extreme:${b.symbol}:${wk}`, b.symbol, '偏置达到极端但策略条件未满足：检验是否需要单资产专用的确认规则', [
        `偏置 ${b.bias.label}（${b.score}），但策略库没有触发`,
      ]);
    }
  }
  for (const item of (news.items || [])) {
    if (!item.publishedAt || item.ageH == null || item.ageH > 48 || item.verification !== 'multi_domain') continue;
    const direct = (item.tags || []).filter((t) => ['BTC', 'ETH', 'NVDA', 'QQQ', 'GLD', 'SPY'].includes(t));
    for (const sym of direct) {
      if (hasOpp.has(sym)) continue;
      push(`news:${sym}:${wk}`, sym, '多域新闻出现但策略库无信号：检验信息事件是否应进入过滤器（先核实来源）', [
        `「${item.title}」（${item.domainCount} 个域名，未核验）`,
      ]);
    }
  }
  return out.slice(0, 8);
}

function updateExperiments(mem, candidates, date) {
  const seen = new Set(mem.experiments.map((e) => e.dedupKey));
  let added = 0;
  for (const c of candidates) {
    if (seen.has(c.dedupKey)) continue;
    mem.experiments.push({
      id: `exp-${c.dedupKey}`,
      d: date,
      at: Date.now(),
      dedupKey: c.dedupKey,
      symbol: c.symbol,
      hypothesis: c.hypothesis,
      facts: c.facts,
      status: 'queued',
      note: '只进入研究队列，尚未回测；不产生任何信号或评级加分。',
    });
    seen.add(c.dedupKey);
    added += 1;
  }
  mem.experiments.sort((a, b) => (a.d < b.d ? -1 : 1));
  if (mem.experiments.length > EXP_MAX) mem.experiments = mem.experiments.slice(-EXP_MAX);
  return added;
}

// ---------- market brief ----------

function buildBrief({ regime, biases, graded, news, changes, gaps, date }) {
  const topBias = biases[0] || null;
  const top = graded[0] || null;
  const aList = graded.filter((o) => o.grade === 'A');
  const bList = graded.filter((o) => o.grade === 'B');
  const headline = [
    regime.label,
    topBias ? `${topBias.name} ${topBias.bias.label}` : '资产偏置缺失',
    aList.length ? `${aList.length} 个 A 级机会` : bList.length ? `${bList.length} 个 B 级机会` : '暂无 A/B 级机会',
  ].join('｜');
  const highlights = [
    `环境：${regime.label}（${regime.score}），${(regime.evidence || []).slice(0, 2).join('；')}`,
    topBias
      ? `最强偏置：${topBias.name} ${topBias.bias.label}（${topBias.score}）；反向证据：${(topBias.counter || [])[0] || '暂无明显反向证据'}`
      : '资产偏置：不可用',
    top
      ? `最高机会：${top.symbol} ${top.direction === 'long' ? '多' : '空'}，${top.grade} 级，优先分 ${num(top.priority * 100, 0)}，${top.independence} 个独立证据来源`
      : '机会：当前没有可评级机会',
    news.status === 'ok' || news.status === 'partial'
      ? `信息：抓取 ${news.items.length} 条，${news.items.filter((i) => i.ageH != null && i.ageH <= 72).length} 条在 72 小时内；全部未核验，只作低权重证据`
      : '信息：新闻源不可用，信息维度不参与打分（没有当作 0 分）',
  ];
  const risks = [];
  for (const c of regime.counter || []) risks.push(c);
  if (top && top.grade !== 'A' && top.whyNotA.length) risks.push(`${top.symbol} 未评 A：${top.whyNotA[0]}`);
  if (!risks.length) risks.push('暂未发现显著反向证据；不等于没有风险。');
  const watch = graded
    .filter((o) => o.grade === 'A' || o.grade === 'B')
    .slice(0, 4)
    .map((o) => ({
      symbol: o.symbol,
      direction: o.direction,
      grade: o.grade,
      text: o.state === 'triggered'
        ? `触发：次日开盘执行，止损 ${num(o.levels?.stop)}，目标 ${num(o.levels?.target)}；失效 ${(o.invalidation || [])[0] || '见策略条款'}`
        : `等待：${(o.waiting || [])[1] || (o.waiting || [])[0] || '策略入场条件未满足'}；失效 ${(o.invalidation || [])[0] || '见策略条款'}`,
    }));
  return {
    date,
    headline,
    summary: `${regime.label}。${topBias ? `${topBias.name} 为当前最强偏置（${topBias.bias.label} ${topBias.score}）。` : ''}${aList.length || bList.length ? '优先关注 A/B 级机会的确认条件，而不是无差别盯盘。' : '当前没有 A/B 级机会，等待条件改善比主动找单更重要。'}`,
    highlights,
    risks: risks.slice(0, 4),
    watch,
    dataGaps: gaps.slice(0, 8),
    changeCount: changes.filter((c) => c.level !== 'P3').length,
  };
}

// ---------- payload ----------

function buildGaps({ regime, news, graded, packets, strategyPayload }) {
  const gaps = [];
  gaps.push('4H/1H 与盘中触发尚未接入：本层只用 1D 与日线聚合的 W1，不伪造多周期共振。');
  gaps.push('新闻为公开 RSS 标题/摘要的关键词映射，未做语义核实；多域出现也可能只是通讯社转载。');
  if (news.status === 'error') gaps.push('新闻源本次全部不可用：信息维度按缺失处理，不按 0 分处理。');
  if (!regime.aligned) gaps.push(`跨资产环境统一到共同日 ${regime.asOfCommon}；各资产最新日线不同，单独偏置仍用各自最后交易日。`);
  const stale = packets.filter((p) => p.dataQuality.staleDays != null && p.dataQuality.staleDays > 5);
  if (stale.length) gaps.push(`${stale.map((p) => p.symbol).join(' / ')} 最新日线落后共同日超过 5 天，相关评级封顶 B。`);
  const partial = packets.filter((p) => p.dataQuality.partialBar);
  if (partial.length) gaps.push(`${partial.map((p) => p.symbol).join(' / ')} 的最新日线可能是未收盘 K 线，收盘后会变化。`);
  if ((strategyPayload.strategies || []).some((s) => s.status && s.status.key === 'external')) {
    gaps.push('S06（OI/清算）仍缺日线历史，只引用既有 5m 外部证据，不参与本层评级加分。');
  }
  gaps.push('黄金用 GLD 代理 XAU，不是现货 XAUUSD；NVDA 为纳斯达克个股日线。');
  const thin = graded.filter((o) => o.tradeSamples > 0 && o.tradeSamples < 30);
  if (thin.length) gaps.push(`${thin.map((o) => `${o.symbol}/${o.strategyId.toUpperCase()}`).join('、')} 的资产级样本 <30，不允许评 A。`);
  if (!packets.some((p) => p.symbol === 'NVDA')) gaps.push('NVDA 日线不可用：首批闭环中缺少英伟达。');
  return [...new Set(gaps)];
}

function buildCrossMarket(regime, ctxs) {
  const inputs = regime.inputs || {};
  const facts = [];
  const d = regime.asOfCommon;
  const pair = (sym, base) => {
    const a = ctxs[sym];
    const b = ctxs[base];
    if (!a || !b) return null;
    const ad = a.rows[a.rows.length - 1].date;
    const bd = b.rows[b.rows.length - 1].date;
    if (ad !== bd) return `${sym} 与 ${base} 最新日期不同（${ad} / ${bd}），未计算相对强弱`;
    const ra = retKAt(a, d, 5);
    const rb = retKAt(b, d, 5);
    if (ra == null || rb == null) return null;
    return `${sym} 相对 ${base} 5 日 ${pct(ra - rb)}`;
  };
  if (inputs.btcQqqCorr30 != null) {
    facts.push(`BTC/QQQ 30 日收益相关 ${num(inputs.btcQqqCorr30)}（按日期对齐）`);
  }
  const btcQqq = pair('BTC', 'QQQ');
  if (btcQqq) facts.push(btcQqq);
  const smh = pair('SMH', 'QQQ');
  if (smh) facts.push(smh);
  const iwm = pair('IWM', 'SPY');
  if (iwm) facts.push(iwm);
  const nvda = pair('NVDA', 'QQQ');
  if (nvda) facts.push(nvda);
  if (inputs.dxy5 != null) facts.push(`美元指数 5 日 ${pct(inputs.dxy5)}`);
  if (inputs.us10yBp != null) facts.push(`US10Y 5 日 ${inputs.us10yBp > 0 ? '+' : ''}${num(inputs.us10yBp, 0)}bp`);
  if (inputs.gld5 != null) facts.push(`黄金（GLD）5 日 ${pct(inputs.gld5)}`);
  return {
    asOf: d,
    aligned: Boolean(regime.aligned),
    corr30: inputs.btcQqqCorr30,
    facts: facts.slice(0, 7),
  };
}

function buildPackets({ biases, ctxs, weeklyMap, strategyPayload, graded, news, regime, today }) {
  const oppBySymbol = new Map();
  for (const o of graded) {
    if (!oppBySymbol.has(o.symbol)) oppBySymbol.set(o.symbol, o);
  }
  const latestGlobal = Object.values(regime.asOf || {}).sort().pop();
  const packets = [];
  for (const f of FOCUS) {
    const b = biases.find((x) => x.symbol === f.key);
    const x = ctxs[f.key];
    if (!b || !x) continue;
    const newsInfo = assetNews(f.key, news);
    const weekly = weeklyMap[f.key] || null;
    const hits = [];
    for (const s of strategyPayload.strategies || []) {
      if (!(s.assets || []).includes(f.key)) continue;
      const own = (s.byAsset || []).find((a) => a.symbol === f.key);
      const current = (s.current || []).find((c) => c.symbol === f.key);
      if (!own && !current) continue;
      hits.push({
        id: s.id,
        name: s.name,
        status: s.status?.key || null,
        statusLabel: s.status?.label || null,
        trades: own?.trades ?? current?.trades ?? 0,
        expR: own?.expR ?? current?.expR ?? null,
        testExpR: own?.testExpR ?? current?.testExpR ?? null,
        direction: current?.direction || null,
        triggered: Boolean(current),
      });
    }
    hits.sort((a, b2) => Number(b2.triggered) - Number(a.triggered) || (b2.expR ?? -9) - (a.expR ?? -9));
    const fLast = x.f[x.rows.length - 1];
    const staleDays = dayDiff(b.date, latestGlobal);
    const partialBar = b.date === today;
    const dqNotes = [];
    let dq = 1;
    if (!weekly || weekly.status !== 'ok') { dq -= 0.2; dqNotes.push('周线结构不足'); }
    if (staleDays != null && staleDays > 5) { dq -= 0.25; dqNotes.push(`日线落后 ${staleDays} 天`); }
    if (partialBar) { dq -= 0.1; dqNotes.push('最新日线可能未收盘'); }
    if (!newsInfo.available) { dqNotes.push('新闻源不可用，信息维度未计分'); }
    if (!hits.length) { dq -= 0.1; dqNotes.push('没有可用的资产级策略样本'); }
    const linked = oppBySymbol.get(f.key) || null;
    packets.push({
      symbol: f.key,
      name: f.name,
      cls: f.cls,
      core: Boolean(f.core),
      date: b.date,
      close: b.close,
      bias: b.bias,
      score: b.score,
      state: b.state,
      confidence: b.confidence,
      evidence: b.evidence,
      counter: b.counter,
      invalidation: b.invalidation,
      levels: b.levels,
      daily: {
        status: 'ok',
        evidence: `${b.bias.label} ${b.score}；${(b.evidence || []).slice(0, 2).join('；')}`,
      },
      weekly,
      cross: (() => {
        const ad = x.rows[x.rows.length - 1].date;
        const ref = ['QQQ', 'SPY'].map((k) => ctxs[k]).filter(Boolean).find((c) => c.rows[c.rows.length - 1].date === ad);
        if (!ref) return ['与基准最新日期不同，未计算相对强弱'];
        const r = retKAt(x, ad, 5);
        const rr = retKAt(ref, ad, 5);
        if (r == null || rr == null) return ['5 日收益不足，未计算相对强弱'];
        return [`相对 ${ref.symbol} 5 日 ${pct(r - rr)}（同日期）`];
      })(),
      strategyHits: hits.slice(0, 3),
      opportunity: linked ? {
        id: linked.id, state: linked.state, grade: linked.grade,
        priority: linked.priority, direction: linked.direction,
      } : null,
      news: {
        status: newsInfo.status,
        count: newsInfo.count,
        freshCount: newsInfo.freshCount,
        items: newsInfo.items,
      },
      dataQuality: {
        score: round(clamp(dq, 0, 1), 2),
        staleDays,
        partialBar,
        timeframes: {
          '1D': 'ok',
          'W1': weekly?.status === 'ok' ? 'derived' : 'partial',
          '4H': 'missing',
          '1H': 'missing',
        },
        notes: dqNotes,
        ret1: fLast ? round(fLast.ret1, 4) : null,
        ret5: fLast ? round(fLast.ret5, 4) : null,
        ret20: fLast ? round(fLast.ret20, 4) : null,
        volRatio: fLast ? round(fLast.volRatio, 2) : null,
        rsi: fLast ? round(fLast.rsi, 1) : null,
      },
      evidenceSources: [
        { key: 'price_ohlcv', label: '日线价格结构' },
        ...(hits.length ? [{ key: 'strategy_backtest', label: '策略资产级回测' }] : []),
        ...(newsInfo.available && newsInfo.freshCount ? [{ key: 'news', label: '新闻标题' }] : []),
      ],
    });
  }
  packets.sort((a, b) => (Number(b.core) - Number(a.core)) || (Math.abs(b.score) - Math.abs(a.score)));
  return packets;
}

async function buildAgentPayload(force) {
  if (!force && payloadCache.payload && Date.now() - payloadCache.at < PAYLOAD_TTL_MS) {
    return payloadCache.payload;
  }
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const now = Date.now();
    const history = await getHistory(false);
    const decision = await buildDecisionPayload(false);
    if (!decision.available) {
      return { available: false, error: decision.error || '决策数据不可用', warnings: history.warnings || [] };
    }
    const strategyPayload = await buildStrategyPayload(false);
    if (!strategyPayload.available) {
      return { available: false, error: strategyPayload.error || '策略库不可用', warnings: history.warnings || [] };
    }
    const news = await loadNews(force);
    const ctxs = {};
    for (const f of FOCUS) {
      const rows = history.series?.[f.key];
      if (rows && rows.length >= 300) ctxs[f.key] = buildContext(rows, f.key);
    }
    for (const key of ['VIX', 'US10Y', 'DXY']) {
      const rows = history.series?.[key];
      if (rows && rows.length >= 300) ctxs[key] = buildContext(rows, key);
    }
    const weeklyMap = {};
    for (const f of FOCUS) {
      const rows = history.series?.[f.key];
      if (rows) weeklyMap[f.key] = buildWeekly(rows);
    }
    const biasMap = new Map(decision.biases.map((b) => [b.symbol, b]));
    const strategyMap = new Map((strategyPayload.strategies || []).map((s) => [s.id, s]));
    const graded = gradeOpportunities({
      opportunities: decision.opportunities,
      biasMap,
      ctxs,
      weeklyMap,
      regime: decision.regime,
      strategyMap,
      strategyPayload,
      news,
      newsStatus: news.status,
    });

    const mem = loadMemory();
    const asOfDate = decision.regime.asOfCommon || decision.biases[0]?.date || todayUtc();
    const prev = previousSnapshot(mem, asOfDate);
    const changes = buildChanges(prev, decision, graded);
    const today = todayUtc();
    const packets = buildPackets({
      biases: decision.biases, ctxs, weeklyMap, strategyPayload, graded, news, regime: decision.regime, today,
    });
    const gaps = buildGaps({ regime: decision.regime, news, graded, packets, strategyPayload });
    const crossMarket = buildCrossMarket(decision.regime, ctxs);
    const brief = buildBrief({ regime: decision.regime, biases: decision.biases, graded, news, changes, gaps, date: asOfDate });

    evaluateTracked(mem, history);
    updateOpportunityLog(mem, graded, asOfDate);
    const expCandidates = detectExperiments({ regime: decision.regime, biases: decision.biases, graded, news, ctxs, date: asOfDate });
    const expAdded = updateExperiments(mem, expCandidates, asOfDate);
    upsertResearchLog(mem, {
      d: asOfDate,
      at: now,
      regime: { key: decision.regime.key, label: decision.regime.label, score: decision.regime.score },
      headline: brief.headline,
      highlights: brief.highlights.slice(0, 4),
      changes: changes.slice(0, 6).map((c) => `${c.level} ${c.text}`),
      gaps: gaps.slice(0, 5),
      topGrade: graded[0]?.grade || null,
      news: { status: news.status, count: news.items.length },
    });
    upsertSnapshot(mem, {
      d: asOfDate,
      at: now,
      regime: { key: decision.regime.key, label: decision.regime.label, score: decision.regime.score },
      biases: Object.fromEntries(decision.biases.map((b) => [b.symbol, { b: b.bias.key, sc: b.score, c: b.close }])),
      opps: Object.fromEntries(graded.map((o) => [o.lifeKey, { state: o.state, grade: o.grade, score: o.priority, id: o.id, symbol: o.symbol }])),
    });
    mem.updatedAt = now;
    if (mem.opportunities.length > OPP_MAX) {
      mem.opportunities.sort((a, b) => (a.lastSeen < b.lastSeen ? -1 : 1));
      mem.opportunities = mem.opportunities.slice(-OPP_MAX);
    }
    saveMemory(mem);

    for (const o of graded) {
      const rec = findTracked(mem, o.lifeKey, asOfDate);
      if (rec) {
        o.trackedSince = rec.firstSeen;
        o.trackId = rec.trackId;
        o.evaluation = {
          trade: rec.tradeEval || null,
          direction: rec.dirEval || null,
        };
      }
    }

    const stats = opportunityStats(mem);
    const byGrade = { A: 0, B: 0, C: 0, D: 0 };
    for (const o of graded) byGrade[o.grade] += 1;
    const newsRelevant = news.items.filter((i) => (i.tags || []).some((t) => t !== 'MACRO') && i.ageH != null && i.ageH <= 72).length;
    const payload = {
      available: true,
      updatedAt: now,
      historyFetchedAt: history.fetchedAt,
      asOf: asOfDate,
      window: decision.window,
      agent: {
        mode: 'deterministic',
        model: null,
        role: 'research_orchestrator',
        disclaimer: '未配置语言模型：本层由规则做事实编排、交叉验证、评级与记忆，不生成未经验证的新闻解读，也不编造胜率/参数/历史规律。',
        boundaries: [
          '不计算指标：偏置、策略统计与回测来自决策层/策略库。',
          '不决定入场：触发与等待条件沿用策略库规则。',
          '不把同源数据重复计为独立证据：1D 与 W1 只算一份价格证据。',
          '缺失数据不当作 0：信息源不可用时按可用维度重新归一。',
        ],
      },
      market: {
        regime: decision.regime,
        crossMarket,
        brief,
        gaps,
      },
      assets: packets,
      opportunities: graded.slice(0, 10),
      changes,
      news: {
        status: news.status,
        fetchedAt: news.fetchedAt,
        cached: Boolean(news.cached),
        sources: news.sources,
        items: (news.items || []).slice(0, 24),
        stats: {
          total: news.items.length,
          fresh: news.items.filter((i) => i.ageH != null && i.ageH <= 72).length,
          relevant: newsRelevant,
          multiDomain: news.items.filter((i) => i.verification === 'multi_domain').length,
        },
        note: news.note,
      },
      memory: {
        snapshots: mem.snapshots.length,
        latestSnapshot: mem.snapshots[mem.snapshots.length - 1]?.d || null,
        researchLogs: mem.researchLog.length,
        recentLog: mem.researchLog.slice(-3).reverse(),
        opportunityStats: stats,
        experiments: {
          total: mem.experiments.length,
          queued: mem.experiments.filter((e) => e.status === 'queued').length,
          added: expAdded,
          recent: mem.experiments.slice(-8).reverse(),
        },
        note: '研究记忆按共同交易日写入磁盘（api/data/agent-memory.json）：快照、机会跟踪、研究日志与待回测假设。所有命中率都是样本内累计，样本少时不稳定。',
      },
      counts: {
        ...byGrade,
        graded: graded.length,
        changes: changes.length,
        p0: changes.filter((c) => c.level === 'P0').length,
        p1: changes.filter((c) => c.level === 'P1').length,
      },
      notes: [
        'Agent 层不新增行情或指标：所有数字来自现有日线历史、决策层偏置与策略库资产级统计。',
        '评级由 5 维工程打分（25/20/20/20/15）与硬性封顶共同决定；A 级要求样本 ≥30、独立证据 ≥2、无方向冲突。',
        '1D 与 W1 都来自同一份日线，独立性只算一份；W1 用上一完整周，未完成周不参与趋势。',
        '4H/1H 未接入，因此“周期一致”只代表 1D + W1，不冒充多周期共振。',
        '新闻来自公开 RSS，只做标题/摘要关键词映射与来源计数；未核验，信息权重仅 15%。',
        '跨资产环境统一到共同可用日；日期不一致的资产相对强弱不计算。',
        'P0–P3 是页面内的变化等级，尚未接入外部推送通道；只记录有意义的状态变化。',
        '研究队列中的假设尚未回测，不产生信号、不参与评级加分。',
        ...(history.warnings || []),
      ],
    };
    payloadCache = { at: now, payload };
    return payload;
  })();
  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}

module.exports = {
  buildAgentPayload,
  buildWeekly,
  gradeFromScore,
  assetNews,
  parseFeed,
  xmlValue,
};
