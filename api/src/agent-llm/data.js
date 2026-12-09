'use strict';

const fs = require('fs');
const path = require('path');
const { getHistory } = require('../research');
const { buildStrategyPayload } = require('../strategies');
const { buildDecisionPayload } = require('../decision');
const { buildAgentPayload } = require('../agent');

const ASSETS_PATH = path.join(__dirname, '..', '..', 'config', 'assets.json');
const AGENT_SYMBOLS = ['BTC', 'ETH', 'QQQ', 'NVDA', 'GLD', 'SPY', 'SMH', 'IWM', 'TLT', 'HYG'];

function loadAssetConfig() {
  try {
    return JSON.parse(fs.readFileSync(ASSETS_PATH, 'utf8'));
  } catch (_err) {
    return { assets: [] };
  }
}

function normalizeSymbol(value) {
  let s = String(value || '').trim().toUpperCase();
  if (!s) return '';
  if (s === 'XAUUSD' || s === 'XAU' || s === 'GOLD') return 'GLD';
  if (s === 'BTCUSDT') return 'BTC';
  if (s === 'ETHUSDT') return 'ETH';
  if (s.endsWith('USDT') && AGENT_SYMBOLS.includes(s.slice(0, -4))) return s.slice(0, -4);
  return s;
}

function createAgentData() {
  const assetCfg = loadAssetConfig();
  const profiles = new Map((assetCfg.assets || []).map((a) => [a.symbol, a]));
  const cache = {};
  return {
    symbols: AGENT_SYMBOLS.slice(),
    normalizeSymbol,
    isSupported(symbol) {
      return AGENT_SYMBOLS.includes(normalizeSymbol(symbol));
    },
    profile(symbol) {
      return profiles.get(normalizeSymbol(symbol)) || null;
    },
    async agent(force = false) {
      if (!cache.agent || force) cache.agent = await buildAgentPayload(false);
      return cache.agent;
    },
    async decision() {
      if (!cache.decision) cache.decision = await buildDecisionPayload(false);
      return cache.decision;
    },
    async strategies() {
      if (!cache.strategies) cache.strategies = await buildStrategyPayload(false);
      return cache.strategies;
    },
    async history() {
      if (!cache.history) cache.history = await getHistory(false);
      return cache.history;
    },
    async rows(symbol) {
      const h = await this.history();
      const s = normalizeSymbol(symbol);
      return (h.series && h.series[s]) || [];
    },
    reset() {
      delete cache.agent;
      delete cache.decision;
      delete cache.strategies;
      delete cache.history;
    },
  };
}

module.exports = {
  AGENT_SYMBOLS,
  createAgentData,
  normalizeSymbol,
};
