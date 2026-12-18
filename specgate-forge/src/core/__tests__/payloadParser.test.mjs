import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildRetryHint,
  parseAuditBatchPayload,
  stripMarkdownFences,
} from '../payloadParser.mjs';

test('PP-01: strips markdown code fences (```json and ```) cleanly before parsing', () => {
  const fenced = '```json\n{\n  "issueKey": "kan-4",\n  "verdicts": [\n    { "itemId": "REQ-1", "verdict": "Satisfied", "filePath": "src/a.js", "snippet": "const ttl = 900;", "reason": "Matches TTL" }\n  ]\n}\n```';
  const stripped = stripMarkdownFences(fenced);
  assert.equal(stripped.startsWith('{'), true);

  const parsed = parseAuditBatchPayload(fenced);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.batch.issueKey, 'KAN-4');
  assert.equal(parsed.batch.verdicts.length, 1);
  assert.equal(parsed.batch.verdicts[0].itemId, 'REQ-1');

  const proseWrapped = 'Here is the audit batch:\n```\n{"issueKey":"KAN-4","verdicts":[{"itemId":"REQ-1","verdict":"Drifted"}]}\n```';
  const parsedProse = parseAuditBatchPayload(proseWrapped);
  assert.equal(parsedProse.ok, true);
  assert.equal(parsedProse.batch.verdicts[0].verdict, 'Drifted');
});

test('PP-02: returns structured INVALID_JSON and actionable retryHint on malformed/truncated JSON', () => {
  const truncatedJson = '```json\n{"issueKey":"KAN-4","verdicts":[{"itemId":"REQ-1","verdict":"Satisfied"';
  const res = parseAuditBatchPayload(truncatedJson, {
    remainingItemIds: ['REQ-1', 'EDGE-1', 'OOS-1'],
  });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'INVALID_JSON');
  assert.ok(res.error.retryHint.includes('1-3 items'));
  assert.ok(res.error.retryHint.includes('REQ-1, EDGE-1, OOS-1'));
  assert.equal(res.error.details[0].path, '$');
});

test('PP-03: validates verdict enum, required fields, issueKey mismatch, and drops client lineRange', () => {
  const invalidVerdict = JSON.stringify({
    issueKey: 'KAN-4',
    verdicts: [
      { itemId: 'REQ-1', verdict: 'Approved' },
      { itemId: '', verdict: 'Satisfied' },
    ],
  });
  const res = parseAuditBatchPayload(invalidVerdict, {
    expectedIssueKey: 'KAN-4',
    remainingItemIds: ['REQ-1'],
  });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'SCHEMA_VALIDATION_ERROR');
  assert.ok(res.error.details.some((d) => d.path === 'verdicts[0].verdict'));
  assert.ok(res.error.details.some((d) => d.path === 'verdicts[1].itemId'));
  assert.ok(res.error.retryHint.includes('REQ-1'));

  const mismatch = parseAuditBatchPayload(
    JSON.stringify({
      issueKey: 'KAN-99',
      verdicts: [{ itemId: 'REQ-1', verdict: 'Drifted', lineRange: 'L999' }],
    }),
    { expectedIssueKey: 'KAN-4' }
  );
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.error.code, 'SCHEMA_VALIDATION_ERROR');

  const withLineRange = parseAuditBatchPayload(
    JSON.stringify({
      issueKey: 'KAN-4',
      verdicts: [
        {
          itemId: 'REQ-1',
          verdict: 'Satisfied',
          filePath: 'src/auth/token.js',
          snippet: 'const ttlSeconds = 900;',
          lineRange: 'L999',
        },
      ],
    })
  );
  assert.equal(withLineRange.ok, true);
  assert.equal('lineRange' in withLineRange.batch.verdicts[0], false);
  assert.ok(buildRetryHint({ remainingItemIds: ['CON-1'] }).includes('CON-1'));
});
