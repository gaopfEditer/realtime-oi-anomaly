'use strict';

const { ProxyAgent } = require('undici');

const PROXY_HOST = process.env.PROXY_HOST || '127.0.0.1';
const PROXY_PORT = process.env.PROXY_PORT || '7890';
const DISABLE = String(process.env.USE_LOCAL_PROXY || '1') === '0';

function resolveProxyUrl() {
  if (DISABLE) {
    return process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.ALL_PROXY || null;
  }
  return (
    process.env.HTTPS_PROXY
    || process.env.HTTP_PROXY
    || process.env.ALL_PROXY
    || `http://${PROXY_HOST}:${PROXY_PORT}`
  );
}

let dispatcher;
let logged;

function getProxyDispatcher() {
  if (dispatcher !== undefined) return dispatcher;
  const url = resolveProxyUrl();
  if (!url) {
    dispatcher = null;
    return dispatcher;
  }
  try {
    dispatcher = new ProxyAgent(url);
    if (!logged) {
      logged = true;
      console.log(`[net] outbound HTTP(S) via proxy ${url}`);
    }
  } catch (err) {
    console.warn('[net] proxy init failed:', err.message);
    dispatcher = null;
  }
  return dispatcher;
}

/**
 * drop-in fetch() with optional proxy dispatcher (Node undici).
 */
async function netFetch(url, init = {}) {
  const d = getProxyDispatcher();
  if (d && init.dispatcher == null) {
    return fetch(url, { ...init, dispatcher: d });
  }
  return fetch(url, init);
}

module.exports = {
  netFetch,
  resolveProxyUrl,
  getProxyDispatcher,
};