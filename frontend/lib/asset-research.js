/** Helpers ported from task-os asset-research.js (commit 5f5f49c). */

const VOL_PATH = '/data/asset-research/vol-2026-12-07-1032.json';
const OI_PATH = '/data/asset-research/oi-anomaly.json';

const VOL_VIEWS = [
  { value: 'reversal', label: '反转报告' },
  { value: 'session', label: '最新会话' },
  { value: 'majors', label: '主要资产均值' },
  { value: 'crypto', label: '一二梯队币' },
];

const TIMEFRAMES = [
  { value: '15m', label: '15m' },
  { value: '1h', label: '1h' },
  { value: '4h', label: '4h' },
  { value: '1d', label: '日线' },
];

const VOL_UNIVERSES = [
  { value: 'crypto', label: '一二梯队池' },
  { value: 'majors', label: '主要资产池' },
];

const OI_VIEWS = [
  { value: 'anomalies', label: '异动流（live）' },
  { value: 'boards', label: '热榜板' },
];

const OI_BOARDS = [
  { value: 'afternoon_1h', label: '下午1h热榜' },
  { value: 'live_15m', label: 'live 15m' },
  { value: 'live_1h', label: 'live 1h' },
  { value: 'live_4h', label: 'live 4h' },
];

const OI_KINDS = [
  { value: 'all', label: '全部' },
  { value: 'price', label: 'price' },
  { value: 'oi', label: 'oi' },
  { value: 'resonance', label: 'resonance' },
  { value: 'state', label: 'state' },
];

const ANOMALY_COLUMNS = [
  ['ts', '时间'],
  ['symbol', 'Symbol'],
  ['eventLabel', '事件'],
  ['eventKind', 'Kind'],
  ['side', '方向'],
  ['window', '窗口'],
  ['pricePct', '价格%'],
  ['oiDeltaPct', 'OI%'],
  ['oiDeltaAbsDisplay', 'OI变动'],
  ['lastLine', '摘要'],
];

const BOARD_COLUMNS = [
  ['rank', '#'],
  ['symbol', 'Symbol'],
  ['boardTitle', '板'],
  ['window', '窗口'],
  ['display', '数值'],
  ['auxDisplay', '辅助'],
  ['strength', '强度'],
  ['pct', 'pct'],
  ['resonance', '共振'],
  ['side', '方向'],
];

function num(v) {
  if (v == null || v === '') return '';
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return String(v);
}

function pct(v) {
  if (v == null || v === '' || !Number.isFinite(Number(v))) return '';
  const n = Number(v);
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`;
}

function fmtRes(arr) {
  if (!arr || !arr.length) return '—';
  return arr.join(',');
}

function sortRows(rows, key, dir) {
  const mul = dir === 'asc' ? 1 : -1;
  return rows.slice().sort((a, b) => {
    const av = a[key];
    const bv = b[key];
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * mul;
    const as = String(av);
    const bs = String(bv);
    const an = Number(as.replace(/[+%,]/g, ''));
    const bn = Number(bs.replace(/[+%,]/g, ''));
    if (Number.isFinite(an) && Number.isFinite(bn) && /[%+\-0-9.]/.test(as) && /[%+\-0-9.]/.test(bs)) {
      return (an - bn) * mul;
    }
    return as.localeCompare(bs, 'zh') * mul;
  });
}

function cellText(cell) {
  if (cell && typeof cell === 'object' && cell.text != null) return cell.text;
  return cell == null ? '' : cell;
}

function cellClass(cell, alignEnd) {
  const classes = [];
  if (alignEnd) classes.push('num');
  if (cell && typeof cell === 'object' && cell.tone === 'warn') classes.push('ar-warn');
  const text = String(cellText(cell) ?? '');
  if (text.startsWith('+')) classes.push('up');
  else if (/^-\d/.test(text) || text.startsWith('-$')) classes.push('down');
  return classes.join(' ');
}

module.exports = {
  VOL_PATH,
  OI_PATH,
  VOL_VIEWS,
  TIMEFRAMES,
  VOL_UNIVERSES,
  OI_VIEWS,
  OI_BOARDS,
  OI_KINDS,
  ANOMALY_COLUMNS,
  BOARD_COLUMNS,
  num,
  pct,
  fmtRes,
  sortRows,
  cellText,
  cellClass,
};
