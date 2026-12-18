const { ProxyAgent, setGlobalDispatcher } = require('undici');

/**
 * Local dev: route outbound fetch (Binance, TradingView, FRED, RSS…) through Clash etc.
 * Default http://127.0.0.1:7890 when NODE_ENV is not production.
 * Production: no proxy unless HTTP_PROXY / OUTBOUND_PROXY is set.
 */
function installOutboundProxy() {
  const disabled = ['1', 'true', 'yes'].includes(
    String(process.env.DISABLE_OUTBOUND_PROXY || '').toLowerCase(),
  );
  if (disabled) return null;

  const isProd = process.env.NODE_ENV === 'production';
  const fromEnv =
    process.env.OUTBOUND_PROXY ||
    process.env.HTTP_PROXY ||
    process.env.HTTPS_PROXY ||
    null;

  let proxyUrl = fromEnv;
  if (!proxyUrl && !isProd) {
    const port = process.env.LOCAL_PROXY_PORT || '7890';
    proxyUrl = `http://127.0.0.1:${port}`;
  }
  if (!proxyUrl) return null;

  setGlobalDispatcher(new ProxyAgent(proxyUrl));
  return proxyUrl;
}

module.exports = { installOutboundProxy };