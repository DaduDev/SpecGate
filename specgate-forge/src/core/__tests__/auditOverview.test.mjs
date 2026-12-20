import test from 'node:test';
import assert from 'node:assert/strict';

import { computeAuditOverviewSummary } from '../auditOverview.mjs';

test('AO-01: browser-safe computeAuditOverviewSummary never reports success with warnings or incomplete coverage', () => {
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
  assert.equal(clean.requiresNoteForApproval, false);

  const partial = computeAuditOverviewSummary({
    counts: { Satisfied: 1, Drifted: 0, Conflict: 0, 'Unverified Evidence': 1 },
    submittedItemIds: ['REQ-1'],
    remainingItemIds: ['REQ-2'],
    results: [
      { itemId: 'REQ-1', verdict: 'Satisfied', proposedVerdict: 'Satisfied', evidenceValid: true, confirmationRequired: false },
      { itemId: 'REQ-2', verdict: 'Unverified Evidence', proposedVerdict: 'Missing', evidenceValid: false, confirmationRequired: false },
    ],
  });
  assert.equal(partial.appearance, 'warning');
  assert.equal(partial.isComplete, false);
  assert.equal(partial.missing, 1);
  assert.equal(partial.requiresNoteForApproval, true);
});
