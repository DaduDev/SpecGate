import test from 'node:test';
import assert from 'node:assert/strict';

import {
  assembleAuditReport,
  validateAuditBatchSubmission,
} from '../evidenceValidator.mjs';

const SAMPLE_DIFF = `diff --git a/src/auth/tokenService.js b/src/auth/tokenService.js
index 1111111..2222222 100644
--- a/src/auth/tokenService.js
+++ b/src/auth/tokenService.js
@@ -10,3 +10,5 @@
 export function issueAccessToken(subject) {
-  const legacyTtl = 3600;
+  const ttlSeconds = 900;
+  const issuerName = 'specgate-auth';
   return { subject, ttlSeconds, issuerName };
 }
diff --git a/src/billing/webhook.js b/src/billing/webhook.js
index 3333333..4444444 100644
--- a/src/billing/webhook.js
+++ b/src/billing/webhook.js
@@ -1,2 +1,3 @@
 export function handleStripeWebhook(event) {
+  console.log('mutated billing webhook:', event.type);
   return { ok: true };
 }
`;

const SAMPLE_CONTRACT = {
  issueKey: 'KAN-4',
  version: 1,
  items: [
    {
      id: 'REQ-1',
      category: 'requirement',
      title: '15m TTL',
      description: 'Use 900s access token TTL.',
      sourceId: 'KAN-4',
      enabled: true,
    },
    {
      id: 'CON-1',
      category: 'constraint',
      title: 'Audit log format',
      description: 'Emit structured JSON audit log.',
      sourceId: 'KAN-4',
      enabled: true,
    },
    {
      id: 'EDGE-1',
      category: 'edge_case',
      title: 'Missing subject',
      description: 'Reject empty subject claim.',
      sourceId: 'KAN-4',
      enabled: true,
    },
    {
      id: 'OOS-1',
      category: 'out_of_scope',
      title: 'Billing webhooks untouched',
      description: 'Do not modify billing webhook handlers.',
      sourceId: 'KAN-4',
      enabled: true,
    },
  ],
};

test('EV-01: strips leading + marker, normalizes whitespace, ignores fake lineRange, and computes exact L11', () => {
  const rawPayload = JSON.stringify({
    issueKey: 'KAN-4',
    verdicts: [
      {
        itemId: 'REQ-1',
        verdict: 'Satisfied',
        filePath: 'a/src/auth/tokenService.js',
        snippet: '+  const   ttlSeconds = 900;',
        lineRange: 'L999',
        reason: 'Sets 900s TTL.',
      },
    ],
  });

  const res = validateAuditBatchSubmission({
    rawPayload,
    origin: 'rovo',
    contract: SAMPLE_CONTRACT,
    stagedDiff: { diffText: SAMPLE_DIFF },
  });

  assert.equal(res.ok, true);
  assert.equal(res.origin, 'rovo');
  const item = res.validatedItems[0];
  assert.equal(item.verdict, 'Satisfied');
  assert.equal(item.evidenceValid, true);
  assert.equal(item.filePath, 'src/auth/tokenService.js');
  assert.equal(item.lineRange, 'L11');
  assert.equal(item.snippet, 'const ttlSeconds = 900;');
});

test('EV-02, EV-03 & EV-04: downgrades trivial, case-mismatched, missing-file, and deleted/context-line citations', () => {
  const rawPayload = JSON.stringify({
    issueKey: 'KAN-4',
    verdicts: [
      {
        itemId: 'REQ-1',
        verdict: 'Satisfied',
        filePath: 'src/auth/tokenService.js',
        snippet: 'return;', // trivial
      },
      {
        itemId: 'CON-1',
        verdict: 'Satisfied',
        filePath: 'src/auth/tokenService.js',
        snippet: 'const TTLSECONDS = 900;', // case mismatch
      },
      {
        itemId: 'EDGE-1',
        verdict: 'Conflict',
        filePath: 'src/missing/file.js', // hallucinated path
        snippet: 'const ttlSeconds = 900;',
      },
      {
        itemId: 'OOS-1',
        verdict: 'Conflict',
        filePath: 'src/auth/tokenService.js',
        snippet: 'const legacyTtl = 3600;', // deleted (-) line, not added (+)
      },
    ],
  });

  const res = validateAuditBatchSubmission({
    rawPayload,
    origin: 'ide-self-audit',
    contract: SAMPLE_CONTRACT,
    stagedDiff: { diffText: SAMPLE_DIFF },
  });

  assert.equal(res.ok, true);
  assert.equal(res.origin, 'ide-self-audit');
  for (const item of res.validatedItems) {
    assert.equal(item.verdict, 'Unverified Evidence');
    assert.equal(item.evidenceValid, false);
    assert.equal(item.lineRange, null);
    assert.ok(item.validationError);
  }
  assert.match(res.validatedItems[0].validationError, /at least 12 characters/);
  assert.match(res.validatedItems[1].validationError, /Case-sensitive/);
  assert.match(res.validatedItems[2].validationError, /not found in staged diff/);
  assert.match(res.validatedItems[3].validationError, /deleted \(-\) lines/);
});

test('EV-05, EV-06 & EV-07: handles absence Drifted, invalid-citation Drifted, and out_of_scope Satisfied vs Conflict', () => {
  const res = validateAuditBatchSubmission({
    rawPayload: '```json\n' +
      JSON.stringify({
        issueKey: 'KAN-4',
        verdicts: [
          {
            itemId: 'CON-1',
            verdict: 'Drifted',
            reason: 'Structured JSON audit logging is omitted.',
          },
          {
            itemId: 'EDGE-1',
            verdict: 'Drifted',
            filePath: 'src/nonexistent.js',
            snippet: 'some nonexistent code line',
          },
          {
            itemId: 'OOS-1',
            verdict: 'Satisfied',
            reason: 'No billing webhook files modified.',
          },
        ],
      }) +
      '\n```',
    origin: 'rovo',
    contract: SAMPLE_CONTRACT,
    stagedDiff: { diffText: SAMPLE_DIFF },
  });

  assert.equal(res.ok, true);
  const [driftedAbsence, driftedInvalid, oosSatisfied] = res.validatedItems;

  assert.equal(driftedAbsence.verdict, 'Drifted');
  assert.equal(driftedAbsence.evidenceValid, true);
  assert.equal(driftedAbsence.confirmationRequired, true);
  assert.equal(driftedAbsence.displayStatus, 'Drifted (absence, human to confirm)');
  assert.equal(driftedAbsence.lineRange, null);

  assert.equal(driftedInvalid.verdict, 'Unverified Evidence');
  assert.equal(driftedInvalid.evidenceValid, false);

  assert.equal(oosSatisfied.verdict, 'Satisfied');
  assert.equal(oosSatisfied.confirmationRequired, true);
  assert.equal(oosSatisfied.displayStatus, 'Satisfied (no changes detected, human to confirm)');

  // Out-of-scope violation (Conflict) with valid added-line citation in src/billing/webhook.js
  const oosConflictRes = validateAuditBatchSubmission({
    rawPayload: JSON.stringify({
      issueKey: 'KAN-4',
      verdicts: [
        {
          itemId: 'OOS-1',
          verdict: 'Conflict',
          filePath: 'src/billing/webhook.js',
          snippet: "console.log('mutated billing webhook:', event.type);",
          reason: 'Modified excluded billing webhook.',
        },
      ],
    }),
    origin: 'rovo',
    contract: SAMPLE_CONTRACT,
    stagedDiff: { diffText: SAMPLE_DIFF },
  });
  assert.equal(oosConflictRes.ok, true);
  assert.equal(oosConflictRes.validatedItems[0].verdict, 'Conflict');
  assert.equal(oosConflictRes.validatedItems[0].lineRange, 'L2');
});

test('EV-08, EV-09 & EV-10: assembles multi-batch report with missing-coverage Unverified Evidence, preserves omitted-file Unverified Evidence, and enforces origin', () => {
  const report = assembleAuditReport({
    auditId: 'run-1',
    issueKey: 'kan-4',
    origin: 'sample',
    auditedAt: '2026-12-18T00:00:00.000Z',
    contractVersion: 1,
    diffStagedAt: '2026-12-18T00:00:00.000Z',
    summary: 'Partial multi-batch run',
    contractItems: SAMPLE_CONTRACT.items,
    submissionsByItemId: {
      'REQ-1': {
        itemId: 'REQ-1',
        verdict: 'Satisfied',
        filePath: 'src/auth/tokenService.js',
        snippet: "const issuerName = 'specgate-auth';",
        reason: 'Sets issuerName.',
      },
      'CON-1': {
        itemId: 'CON-1',
        verdict: 'Unverified Evidence',
        reason: 'Target file was in omittedFiles.',
      },
      // EDGE-1 intentionally missing
      'OOS-1': {
        itemId: 'OOS-1',
        verdict: 'Satisfied',
        reason: 'Untouched.',
      },
    },
    stagedDiff: { diffText: SAMPLE_DIFF },
  });

  assert.equal(report.origin, 'sample');
  assert.deepEqual(report.submittedItemIds, ['REQ-1', 'CON-1', 'OOS-1']);
  assert.deepEqual(report.remainingItemIds, ['EDGE-1']);
  assert.equal(report.results.length, 4);

  const req1 = report.results.find((r) => r.itemId === 'REQ-1');
  const con1 = report.results.find((r) => r.itemId === 'CON-1');
  const edge1 = report.results.find((r) => r.itemId === 'EDGE-1');
  assert.equal(req1.lineRange, 'L12');
  assert.equal(con1.verdict, 'Unverified Evidence');
  assert.equal(con1.evidenceValid, false);
  assert.equal(edge1.proposedVerdict, 'Missing');
  assert.equal(edge1.verdict, 'Unverified Evidence');

  assert.deepEqual(report.counts, {
    Satisfied: 2,
    Drifted: 0,
    Conflict: 0,
    'Unverified Evidence': 2,
  });

  // Unknown itemId emits structured retryHint
  const unknownItemRes = validateAuditBatchSubmission({
    rawPayload: JSON.stringify({
      issueKey: 'KAN-4',
      verdicts: [{ itemId: 'REQ-999', verdict: 'Drifted' }],
    }),
    origin: 'rovo',
    contract: SAMPLE_CONTRACT,
    stagedDiff: { diffText: SAMPLE_DIFF },
    remainingItemIds: ['REQ-1', 'EDGE-1'],
  });
  assert.equal(unknownItemRes.ok, false);
  assert.equal(unknownItemRes.error.code, 'SCHEMA_VALIDATION_ERROR');
  assert.ok(unknownItemRes.error.retryHint.includes('REQ-1, EDGE-1'));
});
