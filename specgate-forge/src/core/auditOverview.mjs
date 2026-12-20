/**
 * Browser-safe Pure Audit Overview Summary Calculator.
 * Zero @forge/* imports and zero Node.js built-ins (no Buffer, no node:*).
 * Safe to import from both Node domain code and Forge UI Kit (render: native) components.
 */

/**
 * Computes unresolved warning counts and overall audit overview appearance.
 * Never returns 'success' when unresolved conflicts, drift, unverified findings,
 * missing items, stale status, or required human confirmations exist.
 * @param {any} auditReport
 * @param {{ auditStale?: boolean } | null} [staleStatus]
 */
export function computeAuditOverviewSummary(auditReport, staleStatus = null) {
  const counts = auditReport?.counts || {};
  const results = Array.isArray(auditReport?.results) ? auditReport.results : [];
  const remainingCount = Array.isArray(auditReport?.remainingItemIds)
    ? auditReport.remainingItemIds.length
    : 0;
  const submittedCount = Array.isArray(auditReport?.submittedItemIds)
    ? auditReport.submittedItemIds.length
    : 0;
  const totalCount = results.length;

  const satisfied = Number(counts.Satisfied ?? 0);
  const drifted = Number(counts.Drifted ?? 0);
  const conflicts = Number(counts.Conflict ?? 0);
  const unverified = Number(counts['Unverified Evidence'] ?? 0);
  const confirmationRequired = results.filter((r) => r?.confirmationRequired === true).length;
  const downgraded = results.filter(
    (r) =>
      r?.evidenceValid === false &&
      r?.proposedVerdict !== 'Missing' &&
      r?.proposedVerdict !== 'Unverified Evidence'
  ).length;
  const missing = results.filter((r) => r?.proposedVerdict === 'Missing').length;
  const isStale = Boolean(staleStatus?.auditStale);
  const isComplete = totalCount > 0 && remainingCount === 0;
  const hasBlockersOrWarnings =
    isStale ||
    conflicts > 0 ||
    drifted > 0 ||
    unverified > 0 ||
    confirmationRequired > 0 ||
    remainingCount > 0;

  let appearance = 'success';
  let statusLabel = 'All Verified';

  if (isStale) {
    appearance = 'warning';
    statusLabel = 'Stale Audit';
  } else if (conflicts > 0) {
    appearance = 'error';
    statusLabel = 'Conflicts Found';
  } else if (unverified > 0 || missing > 0) {
    appearance = 'warning';
    statusLabel = remainingCount > 0 ? 'Incomplete Coverage' : 'Unverified Evidence';
  } else if (drifted > 0) {
    appearance = 'warning';
    statusLabel = 'Drift Detected';
  } else if (confirmationRequired > 0) {
    appearance = 'information';
    statusLabel = 'Human Confirmation Required';
  } else if (totalCount === 0) {
    appearance = 'information';
    statusLabel = 'No Enabled Items';
  }

  return {
    totalCount,
    submittedCount,
    remainingCount,
    satisfied,
    drifted,
    conflicts,
    unverified,
    confirmationRequired,
    downgraded,
    missing,
    isStale,
    isComplete,
    hasBlockersOrWarnings,
    requiresNoteForApproval: conflicts > 0 || unverified > 0,
    appearance,
    statusLabel,
  };
}
