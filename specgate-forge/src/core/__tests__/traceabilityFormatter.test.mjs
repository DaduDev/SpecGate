import test from 'node:test';
import assert from 'node:assert/strict';

import {
  detectStaleState,
  formatAuditOriginLabel,
  formatJiraTraceabilityComment,
} from '../traceabilityFormatter.mjs';

test('TF-01: formats Jira REST v3 ADF comment and text summary with decision, origin, counts, and note', () => {
  const formatted = formatJiraTraceabilityComment({
    issueKey: 'kan-4',
    signOff: {
      decision: 'approved',
      note: 'Verified against staged PR diff.',
      signedOffBy: '712020:494db325-5992-4da1-a40d-6b921f7255e4',
      signedOffByDisplayName: 'Shaik Dadapeer',
      signedOffAt: '2026-12-18T15:00:00.000Z',
    },
    contract: {
      version: 2,
      sources: [{ sourceId: 'KAN-4', title: 'KAN-4: Token validation' }],
    },
    stagedDiff: {
      source: 'mcp_ide',
      stagedAt: '2026-12-18T14:55:00.000Z',
      storedBytes: 1420,
      originalBytes: 3200,
      truncated: false,
    },
    auditReport: {
      auditId: 'run-42',
      origin: 'ide-self-audit',
      auditedAt: '2026-12-18T14:58:00.000Z',
      counts: {
        Satisfied: 2,
        Drifted: 1,
        Conflict: 0,
        'Unverified Evidence': 0,
      },
      results: [
        {
          itemId: 'REQ-1',
          displayStatus: 'Satisfied',
          filePath: 'src/auth/tokenService.js',
          lineRange: 'L3',
          reason: 'Sets 900s TTL.',
        },
        {
          itemId: 'CON-1',
          displayStatus: 'Drifted (absence, human to confirm)',
          filePath: '',
          lineRange: null,
          reason: 'Audit log omitted.',
        },
      ],
    },
  });

  assert.equal(formatted.adf.version, 1);
  assert.equal(formatted.adf.type, 'doc');
  assert.ok(Array.isArray(formatted.adf.content));
  assert.equal(formatted.adf.content[0].type, 'heading');

  assert.match(formatted.text, /APPROVED \(KAN-4\)/);
  assert.match(formatted.text, /Shaik Dadapeer/);
  assert.match(formatted.text, /ide-self-audit/);
  assert.match(formatted.text, /Spec Contract: v2/);
  assert.match(formatted.text, /Satisfied: 2 \| Drifted: 1 \| Conflict: 0 \| Unverified Evidence: 0/);
  assert.match(formatted.text, /Verified against staged PR diff/);
  assert.match(formatted.text, /src\/auth\/tokenService\.js:L3/);
  assert.match(formatAuditOriginLabel('rovo'), /origin: rovo/);
});

test('TF-02: detects stale audit and stale sign-off when contractVersion or diffStagedAt changes', () => {
  const fresh = detectStaleState({
    contract: { version: 1 },
    stagedDiff: { stagedAt: 'T1' },
    auditReport: { auditId: 'run-1', contractVersion: 1, diffStagedAt: 'T1' },
    signOff: { auditId: 'run-1', contractVersion: 1, diffStagedAt: 'T1' },
  });
  assert.equal(fresh.auditStale, false);
  assert.equal(fresh.signOffStale, false);

  const afterNewDiff = detectStaleState({
    contract: { version: 1 },
    stagedDiff: { stagedAt: 'T2' },
    auditReport: { auditId: 'run-1', contractVersion: 1, diffStagedAt: 'T1' },
    signOff: { auditId: 'run-1', contractVersion: 1, diffStagedAt: 'T1' },
  });
  assert.equal(afterNewDiff.auditStale, true);
  assert.equal(afterNewDiff.signOffStale, true);
  assert.equal(afterNewDiff.auditReasons.length, 1);

  const afterContractEdit = detectStaleState({
    contract: { version: 2 },
    stagedDiff: { stagedAt: 'T1' },
    auditReport: { auditId: 'run-1', contractVersion: 1, diffStagedAt: 'T1' },
    signOff: { auditId: 'run-1', contractVersion: 1, diffStagedAt: 'T1' },
  });
  assert.equal(afterContractEdit.auditStale, true);
  assert.equal(afterContractEdit.signOffStale, true);
});
