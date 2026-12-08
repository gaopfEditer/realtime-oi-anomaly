#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const {
  pct,
  sortRows,
  fmtRes,
  VOL_PATH,
  OI_PATH,
} = require('../frontend/lib/asset-research');

const root = path.join(__dirname, '..', 'frontend', 'public', 'data', 'asset-research');
const volFile = path.join(root, 'vol-2026-12-07-1032.json');
const oiFile = path.join(root, 'oi-anomaly.json');

function sha(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

assert.strictEqual(sha(volFile), '90029e5ab2d8be7d434893c8516bf7b2b22bda8a04e2fb497bc630ec4dc421c8');
assert.strictEqual(sha(oiFile), 'e9a5b0a94f21002742956ee9dc34cbe51fa771a456051083c170937ff1a31a9c');

const vol = JSON.parse(fs.readFileSync(volFile, 'utf8'));
const oi = JSON.parse(fs.readFileSync(oiFile, 'utf8'));

assert.strictEqual(vol.schema, 'task-os-asset-research-vol/v1');
assert.strictEqual(vol.archive_id, '2026-12-07-1032');
assert.strictEqual(vol.caveat, '样本频率不是期望值，不构成可操作交易建议。');
assert.strictEqual(vol.captured_at_hkt, '2026-12-07 10:32:26 HKT');
assert.ok(Array.isArray(vol.session_rows) && vol.session_rows.length > 0);
assert.ok(vol.rev && vol.rev.tables && vol.rev.tables.crypto && vol.rev.tables.majors);
assert.ok(vol.crypto_tf['1h'] && vol.major_tf['1h']);

assert.strictEqual(oi.schema, 'task-os-asset-research-oi/v1');
assert.strictEqual(oi.caveat, 'OI 只说明杠杆在动，单独不给方向。口径草稿不是已验证期望，也不是马上实盘建议。');
assert.strictEqual(oi.anomalies.length, 100);
assert.ok(oi.board_rows.afternoon_1h && oi.board_rows.live_15m && oi.board_rows.live_1h && oi.board_rows.live_4h);
assert.ok(Array.isArray(oi.notes) && oi.notes.length > 0);

assert.strictEqual(pct(12.9), '+12.90%');
assert.strictEqual(pct(-1.5), '-1.50%');
assert.strictEqual(pct(null), '');
assert.strictEqual(fmtRes(['a', 'b']), 'a,b');
assert.strictEqual(fmtRes([]), '—');

const sorted = sortRows(
  [{ ts: 2, symbol: 'B' }, { ts: 1, symbol: 'A' }, { ts: null, symbol: 'C' }],
  'ts',
  'desc',
);
assert.deepStrictEqual(sorted.map((r) => r.symbol), ['B', 'A', 'C']);

assert.strictEqual(VOL_PATH, '/data/asset-research/vol-2026-12-07-1032.json');
assert.strictEqual(OI_PATH, '/data/asset-research/oi-anomaly.json');

console.log('asset-research snapshots and helpers ok');
