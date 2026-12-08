'use strict';

const MAJOR_SYMBOLS = new Set(['BTC', 'ETH', 'BNB']);

const OI_STRONG_PCT = 2.0;
const OI_STRONG_DELTA = 3e5; // $300K
const OI_DOLLAR_ONLY = 2e6; // $2M + ≥0.8%
const OI_SMALLCAP_PCT = 4.0;
const OI_SMALLCAP_DELTA = 2e5; // $200K
const OI_SKIP_PCT = 1.2; // skip micro-% unless huge $
const OI_SKIP_DELTA_OVERRIDE = 3e6;
/** 5m OI |变化%| 严格大于 5% 即视为异动，不再要求额外美元规模 */
const OI_PCT_SUFFICIENT = 5.0;

function qualifiesOiAnomaly(absPct, absDelta, symbol = '') {
  if (!(absDelta > 0) || !Number.isFinite(absPct)) return false;
  // Microscopic % is never an 异动 even with huge $ (BTC 0.08% noise)
  if (absPct < 0.5) return false;
  if (absPct > OI_PCT_SUFFICIENT) return true;
  if (absPct < OI_SKIP_PCT && absDelta < OI_SKIP_DELTA_OVERRIDE) return false;
  if (absPct >= OI_STRONG_PCT && absDelta >= OI_STRONG_DELTA) return true;
  if (absDelta >= OI_DOLLAR_ONLY && absPct >= 0.8 && MAJOR_SYMBOLS.has(symbol)) return true;
  if (absDelta >= OI_DOLLAR_ONLY && absPct >= 0.8) return true;
  if (absPct >= OI_SMALLCAP_PCT && absDelta >= OI_SMALLCAP_DELTA) return true;
  if (absDelta >= OI_SKIP_DELTA_OVERRIDE && MAJOR_SYMBOLS.has(symbol)) return true;
  return false;
}

/** Post-qualify glitch guards used in scanForAnomalies (unchanged). */
function passesOiGlitchGuards(absPct, absDelta, oiUsdt = 0) {
  if (absPct > 25) return false;
  if (absPct > 18 && oiUsdt < 5e8) return false;
  if (absDelta > oiUsdt * 0.35 && absPct > 15) return false;
  return true;
}

function qualifiesOiAnomalyLegacy(absPct, absDelta, symbol = '') {
  if (!(absDelta > 0) || !Number.isFinite(absPct)) return false;
  if (absPct < 0.5) return false;
  if (absPct < OI_SKIP_PCT && absDelta < OI_SKIP_DELTA_OVERRIDE) return false;
  if (absPct >= OI_STRONG_PCT && absDelta >= OI_STRONG_DELTA) return true;
  if (absDelta >= OI_DOLLAR_ONLY && absPct >= 0.8 && MAJOR_SYMBOLS.has(symbol)) return true;
  if (absDelta >= OI_DOLLAR_ONLY && absPct >= 0.8) return true;
  if (absPct >= OI_SMALLCAP_PCT && absDelta >= OI_SMALLCAP_DELTA) return true;
  if (absDelta >= OI_SKIP_DELTA_OVERRIDE && MAJOR_SYMBOLS.has(symbol)) return true;
  return false;
}

module.exports = {
  qualifiesOiAnomaly,
  qualifiesOiAnomalyLegacy,
  passesOiGlitchGuards,
  OI_PCT_SUFFICIENT,
};