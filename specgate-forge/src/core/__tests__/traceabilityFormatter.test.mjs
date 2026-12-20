import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeAuditOverviewSummary,
  detectStaleState,
  formatAuditOriginLabel,
  formatJiraTraceabilityComment,
  validateSignOffSubmission,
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

test('TF-03: computeAuditOverviewSummary never shows success when warnings, confirmations, missing items, or stale state exist', () => {
  const clean = computeAuditOverviewSummary({
    counts: { Satisfied: 2, Drifted: 0, Conflict: 0, 'Unverified Evidence': 0 },
    submittedItemIds: ['REQ-1', 'REQ-2'],
    remainingItemIds: [],
    results: [
      { itemId: 'REQ-1', verdict: 'Satisfied', proposedVerdict: 'Satisfied', evidenceValid: true, confirmationRequired: false },
      { itemId: 'REQ-2', verdict: 'Satisfied', proposedVerdict: 'Satisfied', evidenceValid: true, confirmationRequired: false },
    ],
  });
  assert.equal(clean.appearance, 'success');
  assert.equal(clean.hasBlockersOrWarnings, false);

  const confirmOnly = computeAuditOverviewSummary({
    counts: { Satisfied: 2, Drifted: 0, Conflict: 0, 'Unverified Evidence': 0 },
    submittedItemIds: ['REQ-1', 'OOS-1'],
    remainingItemIds: [],
    results: [
      { itemId: 'REQ-1', verdict: 'Satisfied', proposedVerdict: 'Satisfied', evidenceValid: true, confirmationRequired: false },
      { itemId: 'OOS-1', verdict: 'Satisfied', proposedVerdict: 'Satisfied', evidenceValid: true, confirmationRequired: true },
    ],
  });
  assert.notEqual(confirmOnly.appearance, 'success');
  assert.equal(confirmOnly.confirmationRequired, 1);

  const withConflict = computeAuditOverviewSummary({
    counts: { Satisfied: 1, Drifted: 0, Conflict: 1, 'Unverified Evidence': 0 },
    submittedItemIds: ['REQ-1', 'EDGE-1'],
    remainingItemIds: [],
    results: [
      { itemId: 'REQ-1', verdict: 'Satisfied', proposedVerdict: 'Satisfied', evidenceValid: true, confirmationRequired: false },
      { itemId: 'EDGE-1', verdict: 'Conflict', proposedVerdict: 'Conflict', evidenceValid: true, confirmationRequired: false },
    ],
  });
  assert.equal(withConflict.appearance, 'error');
  assert.equal(withConflict.requiresNoteForApproval, true);

  const stale = computeAuditOverviewSummary(
    {
      counts: { Satisfied: 1, Drifted: 0, Conflict: 0, 'Unverified Evidence': 0 },
      submittedItemIds: ['REQ-1'],
      remainingItemIds: [],
      results: [{ itemId: 'REQ-1', verdict: 'Satisfied', proposedVerdict: 'Satisfied', evidenceValid: true }],
    },
    { auditStale: true }
  );
  assert.equal(stale.appearance, 'warning');
  assert.equal(stale.isStale, true);
});

test('TF-04: validateSignOffSubmission enforces AC28 note on conflicts/unverified approval and rejects stale audits', () => {
  const conflictReport = {
    auditId: 'run-1',
    submittedItemIds: ['REQ-1', 'EDGE-1'],
    remainingItemIds: [],
    counts: { Satisfied: 1, Drifted: 0, Conflict: 1, 'Unverified Evidence': 0 },
    results: [
      { itemId: 'REQ-1', verdict: 'Satisfied', proposedVerdict: 'Satisfied', evidenceValid: true },
      { itemId: 'EDGE-1', verdict: 'Conflict', proposedVerdict: 'Conflict', evidenceValid: true },
    ],
  };

  // Approving with unresolved Conflict and blank note -> rejected (AC28)
  const missingNote = validateSignOffSubmission({
    decision: 'approved',
    note: '   ',
    auditReport: conflictReport,
    staleStatus: { auditStale: false },
  });
  assert.equal(missingNote.ok, false);
  assert.equal(missingNote.error.code, 'SCHEMA_VALIDATION_ERROR');

  // Approving with note -> allowed and records unresolved warning snapshot
  const withNote = validateSignOffSubmission({
    decision: 'approved',
    note: 'Accepted with follow-up ticket KAN-99.',
    auditReport: conflictReport,
    staleStatus: { auditStale: false },
  });
  assert.equal(withNote.ok, true);
  assert.deepEqual(withNote.unresolvedWarningsAtSignOff, {
    conflicts: 1,
    drifted: 0,
    unverified: 0,
    confirmationRequired: 0,
  });

  // Changes requested allows empty note
  const changesReq = validateSignOffSubmission({
    decision: 'changes_requested',
    note: '',
    auditReport: conflictReport,
    staleStatus: { auditStale: false },
  });
  assert.equal(changesReq.ok, true);

  // Unverified evidence also requires note on approval
  const unverifiedReport = {
    auditId: 'run-2',
    submittedItemIds: ['REQ-1'],
    remainingItemIds: ['REQ-2'],
    counts: { Satisfied: 1, Drifted: 0, Conflict: 0, 'Unverified Evidence': 1 },
    results: [
      { itemId: 'REQ-1', verdict: 'Satisfied', proposedVerdict: 'Satisfied', evidenceValid: true },
      { itemId: 'REQ-2', verdict: 'Unverified Evidence', proposedVerdict: 'Missing', evidenceValid: false },
    ],
  };
  const missingUnverifiedNote = validateSignOffSubmission({
    decision: 'approved',
    note: '',
    auditReport: unverifiedReport,
    staleStatus: { auditStale: false },
  });
  assert.equal(missingUnverifiedNote.ok, false);
  assert.equal(missingUnverifiedNote.error.code, 'SCHEMA_VALIDATION_ERROR');

  // Stale audit rejected outright (AC23)
  const staleRes = validateSignOffSubmission({
    decision: 'approved',
    note: 'Has note but audit is stale.',
    auditReport: conflictReport,
    staleStatus: { auditStale: true, auditReasons: ['Spec Contract updated from v1 to v2.'] },
  });
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.error.code, 'STALE_AUDIT');
});
