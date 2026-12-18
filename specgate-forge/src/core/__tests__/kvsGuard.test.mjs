import test from 'node:test';
import assert from 'node:assert/strict';

import {
  KVS_HARD_LIMIT_BYTES,
  KVS_SAFE_PAYLOAD_BYTES,
  assertKvsWriteSafe,
  isValidIssueKey,
  kvsKeys,
  normalizeIssueKey,
  sanitizeKvsKey,
  validateKvsKey,
  validateKvsPayloadSize,
} from '../kvsGuard.mjs';

test('KV-01: validates canonical KVS keys and rejects invalid key characters (/)', () => {
  const valid = validateKvsKey(kvsKeys.auditItem('kan-4', 'run_123', 'REQ-1'));
  assert.equal(valid.ok, true);
  assert.equal(valid.key, 'audit:KAN-4:run_123:REQ-1');

  const slashKey = validateKvsKey('audit/KAN-4/REQ-1');
  assert.equal(slashKey.ok, false);
  assert.equal(slashKey.error.code, 'INVALID_KVS_KEY');

  const whitespaceKey = validateKvsKey('   ');
  assert.equal(whitespaceKey.ok, false);
  assert.equal(whitespaceKey.error.code, 'INVALID_KVS_KEY');

  const tooLongKey = validateKvsKey(`contract:${'A'.repeat(500)}`);
  assert.equal(tooLongKey.ok, false);
  assert.equal(tooLongKey.error.code, 'INVALID_KVS_KEY');
});

test('KV-02: sanitizes unsafe characters into Forge-valid KVS keys', () => {
  const sanitized = sanitizeKvsKey('src/auth/tokenService.js?v=1');
  assert.equal(validateKvsKey(sanitized).ok, true);
  assert.equal(sanitized.includes('/'), false);

  assert.equal(normalizeIssueKey(' kan-1 '), 'KAN-1');
  assert.equal(isValidIssueKey('kan-1'), true);
  assert.equal(isValidIssueKey('KAN'), false);
});

test('KV-03: enforces UTF-8 byte budget (<= 180 KiB pass, > 200 KiB hard reject)', () => {
  // Multi-byte UTF-8 char: 'é' is 2 bytes, '🚀' is 4 bytes.
  // 45,000 rockets = 180,000 UTF-8 bytes (< 184,320 safe target)
  const under180 = { text: '🚀'.repeat(45000) };
  const passRes = validateKvsPayloadSize(under180);
  assert.equal(passRes.ok, true);
  assert.equal(passRes.withinSafeTarget, true);
  assert.ok(passRes.bytes <= KVS_SAFE_PAYLOAD_BYTES);
  assert.ok(passRes.bytes > 170000);

  // Between 180 KiB and 200 KiB: warns by default, fails under strictSafeTarget
  const between180And200 = { text: 'é'.repeat(95000) }; // ~190,011 bytes
  const warnRes = validateKvsPayloadSize(between180And200);
  assert.equal(warnRes.ok, true);
  assert.equal(warnRes.withinSafeTarget, false);
  assert.ok(warnRes.warning);

  const strictRes = validateKvsPayloadSize(between180And200, { strictSafeTarget: true });
  assert.equal(strictRes.ok, false);
  assert.equal(strictRes.error.code, 'KVS_SAFE_BUDGET_EXCEEDED');

  // > 200 KiB (204,800 bytes): hard reject before any KVS write
  const over200 = { text: '🚀'.repeat(52000) }; // ~208,011 bytes
  const rejectRes = assertKvsWriteSafe('diff:KAN-4', over200);
  assert.equal(rejectRes.ok, false);
  assert.equal(rejectRes.error.code, 'KVS_PAYLOAD_TOO_LARGE');
  assert.ok(Buffer.byteLength(JSON.stringify(over200), 'utf8') > KVS_HARD_LIMIT_BYTES);
});

test('KV-04: rejects payloads exceeding max object depth (31)', () => {
  let deep = { leaf: true };
  for (let i = 0; i < 35; i += 1) {
    deep = { nested: deep };
  }
  const res = assertKvsWriteSafe('contract:KAN-4', deep);
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'KVS_MAX_DEPTH_EXCEEDED');
});
