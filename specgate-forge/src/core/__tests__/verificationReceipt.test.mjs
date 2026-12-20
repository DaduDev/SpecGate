import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildVerificationReceipt,
  canonicalJsonStringify,
  computeCanonicalSha256,
  fingerprintContract,
  fingerprintStagedDiff,
  RECEIPT_VERSION,
  VALIDATOR_VERSION,
} from '../verificationReceipt.mjs';

test('VR-01: canonical JSON and SHA-256 digests are key-order independent and deterministic', () => {
  const a = { z: 1, a: { d: 4, b: [1, { y: 2, x: 3 }] } };
  const b = { a: { b: [1, { x: 3, y: 2 }], d: 4 }, z: 1 };

  assert.equal(canonicalJsonStringify(a), canonicalJsonStringify(b));
  assert.equal(computeCanonicalSha256(a), computeCanonicalSha256(b));
  assert.match(computeCanonicalSha256(a), /^[0-9a-f]{64}$/);
});

test('VR-02: buildVerificationReceipt fingerprints contract and diff and changes on mutation', () => {
  const contract = {
    issueKey: 'kan-4',
    version: 1,
    sources: [{ sourceId: 'KAN-4', sourceType: 'jira_issue', title: 'Auth Spec', url: null }],
    items: [
      {
        id: 'REQ-1',
        category: 'requirement',
        title: 'TTL',
        description: '900s access token TTL',
        sourceId: 'KAN-4',
        enabled: true,
      },
    ],
  };

  const stagedDiff = {
    issueKey: 'KAN-4',
    source: 'manual_paste',
    stagedAt: '2026-12-19T10:00:00.000Z',
    diffText: 'diff --git a/src/a.js b/src/a.js\n@@ -1 +1 @@\n+const ttlSeconds = 900;\n',
    strippedFiles: ['package-lock.json'],
    truncated: false,
  };

  const auditReport = {
    auditId: 'run-rovo-1',
    issueKey: 'KAN-4',
    origin: 'rovo',
    auditedAt: '2026-12-19T10:01:00.000Z',
    contractVersion: 1,
    counts: { Satisfied: 1, Drifted: 0, Conflict: 0, 'Unverified Evidence': 0 },
  };

  const receipt = buildVerificationReceipt({
    contract,
    stagedDiff,
    auditReport,
    signOff: {
      decision: 'approved',
      signedOffBy: '712020:abc',
      signedOffByDisplayName: 'Reviewer',
      signedOffAt: '2026-12-19T10:02:00.000Z',
      jiraCommentId: '10042',
    },
  });

  assert.equal(receipt.receiptVersion, RECEIPT_VERSION);
  assert.equal(receipt.validatorVersion, VALIDATOR_VERSION);
  assert.equal(receipt.issueKey, 'KAN-4');
  assert.equal(receipt.contractVersion, 1);
  assert.equal(receipt.contractSha256, fingerprintContract(contract));
  assert.equal(receipt.diffSha256, fingerprintStagedDiff(stagedDiff));
  assert.equal(receipt.signOff.jiraCommentId, '10042');
  assert.match(receipt.disclaimer, /not constitute an immutable or tamper-proof ledger/i);

  const mutatedContract = { ...contract, version: 2 };
  const mutatedDiff = { ...stagedDiff, diffText: `${stagedDiff.diffText}+const x = 1;\n` };
  assert.notEqual(fingerprintContract(mutatedContract), receipt.contractSha256);
  assert.notEqual(fingerprintStagedDiff(mutatedDiff), receipt.diffSha256);
  assert.equal(receipt.snapshotMatches, true);
});

test('VR-03: key-order-independent contract/diff hashes and snapshot mismatch guard', () => {
  const contractA = {
    version: 1,
    issueKey: 'KAN-4',
    items: [
      { enabled: true, sourceId: 'KAN-4', description: 'Use 900s TTL', title: 'TTL', category: 'requirement', id: 'REQ-1' },
    ],
    sources: [{ url: null, title: 'Auth', sourceType: 'jira_issue', sourceId: 'KAN-4' }],
  };
  const contractB = {
    issueKey: 'kan-4',
    sources: [{ sourceId: 'KAN-4', sourceType: 'jira_issue', title: 'Auth', url: null }],
    items: [
      { id: 'REQ-1', category: 'requirement', title: 'TTL', description: 'Use 900s TTL', sourceId: 'KAN-4', enabled: true },
    ],
    version: 1,
  };
  assert.equal(fingerprintContract(contractA), fingerprintContract(contractB));

  const diffA = {
    truncated: false,
    strippedFiles: ['yarn.lock', 'package-lock.json'],
    diffText: 'diff --git a/a.js b/a.js\n@@ -1 +1 @@\n+const x = 900;\n',
    stagedAt: 'T1',
    source: 'manual_paste',
    issueKey: 'KAN-4',
  };
  const diffB = {
    issueKey: 'kan-4',
    source: 'manual_paste',
    stagedAt: 'T1',
    diffText: 'diff --git a/a.js b/a.js\n@@ -1 +1 @@\n+const x = 900;\n',
    strippedFiles: ['package-lock.json', 'yarn.lock'],
    truncated: false,
  };
  assert.equal(fingerprintStagedDiff(diffA), fingerprintStagedDiff(diffB));

  // Snapshot mismatch: audit ran on contract v1 & diff T1, caller passes contract v2 & diff T2
  const mismatched = buildVerificationReceipt({
    contract: { ...contractA, version: 2 },
    stagedDiff: { ...diffA, stagedAt: 'T2' },
    auditReport: {
      auditId: 'run-old',
      issueKey: 'KAN-4',
      origin: 'rovo',
      auditedAt: 'T1',
      contractVersion: 1,
      diffStagedAt: 'T1',
      counts: { Satisfied: 1, Drifted: 0, Conflict: 0, 'Unverified Evidence': 0 },
    },
  });
  assert.equal(mismatched.snapshotMatches, false);
  assert.equal(mismatched.contractVersion, 1);
  assert.equal(mismatched.diffStagedAt, 'T1');
  assert.equal(mismatched.contractSha256, null);
  assert.equal(mismatched.diffSha256, null);
});
