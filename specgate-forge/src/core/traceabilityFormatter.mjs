/**
 * Jira Traceability Comment Formatter (ADF + Text) & Stale Audit/Sign-Off Detector.
 * Pure Node/ESM module with zero @forge/* imports.
 */

import { computeAuditOverviewSummary } from './auditOverview.mjs';
import { normalizeIssueKey } from './kvsGuard.mjs';

export { computeAuditOverviewSummary };

const ORIGIN_LABELS = {
  rovo: 'Rovo Agent (SpecGate Auditor, origin: rovo)',
  'ide-self-audit': 'External IDE via Forge MCP (origin: ide-self-audit)',
  sample: 'Demo Scenario (origin: sample)',
};

/**
 * Formats an audit origin into a clear human-readable label.
 * @param {string} origin
 * @returns {string}
 */
export function formatAuditOriginLabel(origin) {
  return ORIGIN_LABELS[origin] || `Unknown (${String(origin || 'none')})`;
}

/**
 * Detects whether the persisted AuditReport or SignOffRecord is stale relative to
 * the current SpecContract.version and StagedDiff.stagedAt.
 * Implements Spec §3.5 AC23.
 * @param {{ contract?: { version?: number } | null, stagedDiff?: { stagedAt?: string } | null, auditReport?: { auditId?: string, contractVersion?: number, diffStagedAt?: string } | null, signOff?: { auditId?: string, contractVersion?: number, diffStagedAt?: string } | null }} state
 */
export function detectStaleState(state) {
  const contractVersion = state?.contract?.version ?? null;
  const diffStagedAt = state?.stagedDiff?.stagedAt ?? null;
  const auditReport = state?.auditReport ?? null;
  const signOff = state?.signOff ?? null;

  const auditReasons = [];
  if (auditReport) {
    if (contractVersion !== null && auditReport.contractVersion !== contractVersion) {
      auditReasons.push(
        `Spec Contract updated from v${auditReport.contractVersion} to v${contractVersion}.`
      );
    }
    if (diffStagedAt !== null && auditReport.diffStagedAt !== diffStagedAt) {
      auditReasons.push('A newer diff has been staged since this audit ran.');
    }
  }

  const signOffReasons = [];
  if (signOff) {
    if (contractVersion !== null && signOff.contractVersion !== contractVersion) {
      signOffReasons.push(
        `Spec Contract updated from v${signOff.contractVersion} to v${contractVersion}.`
      );
    }
    if (diffStagedAt !== null && signOff.diffStagedAt !== diffStagedAt) {
      signOffReasons.push('Staged diff changed after Human Sign-Off.');
    }
    if (auditReport?.auditId && signOff.auditId && signOff.auditId !== auditReport.auditId) {
      signOffReasons.push('A newer Audit Report was recorded after this sign-off.');
    }
  }

  return {
    auditStale: auditReasons.length > 0,
    signOffStale: signOffReasons.length > 0,
    auditReasons,
    signOffReasons,
  };
}

/**
 * Helper to create an ADF paragraph node.
 * @param {Array<any>} content
 */
function adfParagraph(content) {
  return { type: 'paragraph', content };
}

/**
 * Helper to create an ADF text node.
 * @param {string} text
 * @param {Array<{ type: string }>} [marks]
 */
function adfText(text, marks) {
  return marks && marks.length > 0 ? { type: 'text', text, marks } : { type: 'text', text };
}

/**
 * Helper to create an ADF bulletList from plain string items.
 * @param {string[]} items
 */
function adfBulletList(items) {
  return {
    type: 'bulletList',
    content: items.map((line) => ({
      type: 'listItem',
      content: [adfParagraph([adfText(line)])],
    })),
  };
}

/**
 * Validates Human Sign-Off submission rules (Spec §3.5 AC21, AC22, AC23, AC28).
 * - Rejects missing audit report (AC22).
 * - Rejects stale audit report so stale approvals never appear current (AC23).
 * - Requires non-empty explanatory note when approving with Conflict or Unverified Evidence (AC28).
 * @param {{ decision: unknown, note?: unknown, auditReport: any, staleStatus?: { auditStale?: boolean, auditReasons?: string[] } | null }} input
 */
export function validateSignOffSubmission({ decision, note = '', auditReport, staleStatus = null }) {
  if (decision !== 'approved' && decision !== 'changes_requested') {
    return {
      ok: false,
      error: {
        code: 'SCHEMA_VALIDATION_ERROR',
        message: 'decision must be "approved" or "changes_requested".',
      },
    };
  }

  if (!auditReport || !Array.isArray(auditReport.submittedItemIds) || auditReport.submittedItemIds.length === 0) {
    return {
      ok: false,
      error: {
        code: 'MISSING_PREREQUISITE',
        message: 'An Audit Report with submitted verdicts is required before Human Sign-Off.',
      },
    };
  }

  if (staleStatus?.auditStale) {
    const reasons = Array.isArray(staleStatus.auditReasons) && staleStatus.auditReasons.length > 0
      ? ` ${staleStatus.auditReasons.join(' ')}`
      : '';
    return {
      ok: false,
      error: {
        code: 'STALE_AUDIT',
        message: `Cannot sign off a stale audit.${reasons} Re-run the audit before submitting Human Sign-Off.`,
      },
    };
  }

  const overview = computeAuditOverviewSummary(auditReport, staleStatus);
  const trimmedNote = typeof note === 'string' ? note.trim() : '';

  if (decision === 'approved' && overview.requiresNoteForApproval && !trimmedNote) {
    const reasons = [];
    if (overview.conflicts > 0) {
      reasons.push(`${overview.conflicts} unresolved Conflict(s)`);
    }
    if (overview.unverified > 0) {
      reasons.push(`${overview.unverified} Unverified Evidence item(s)`);
    }
    return {
      ok: false,
      error: {
        code: 'SCHEMA_VALIDATION_ERROR',
        message: `An explanatory reviewer note is required when approving with ${reasons.join(' and ')}.`,
        details: [
          {
            path: 'note',
            message: 'Provide rationale explaining why this approval is acceptable despite unresolved findings.',
          },
        ],
      },
    };
  }

  return {
    ok: true,
    decision,
    note: trimmedNote,
    unresolvedWarningsAtSignOff: {
      conflicts: overview.conflicts,
      drifted: overview.drifted,
      unverified: overview.unverified,
      confirmationRequired: overview.confirmationRequired,
    },
  };
}

/**
 * Formats a Jira REST v3 traceability comment (both ADF and plain-text summary)
 * for Human Sign-Off write-back (Spec §3.5 AC21, Plan §1.2 U7).
 * @param {{ issueKey: string, signOff: { decision: 'approved' | 'changes_requested', note?: string, signedOffBy: string, signedOffByDisplayName?: string | null, signedOffAt: string, unresolvedWarningsAtSignOff?: any, verificationReceipt?: any }, contract: { version: number, discoveryMode?: string, sources?: Array<{ sourceId: string, title?: string }>, items?: Array<any> }, stagedDiff: { source: string, stagedAt: string, storedBytes?: number, originalBytes?: number, truncated?: boolean, files?: Array<any> }, auditReport: { auditId: string, origin: string, auditedAt: string, contractVersion?: number, diffStagedAt?: string, counts: Record<string, number>, results?: Array<any> } }} input
 */
export function formatJiraTraceabilityComment(input) {
  const issueKey = normalizeIssueKey(input?.issueKey);
  const signOff = input.signOff;
  const contract = input.contract;
  const stagedDiff = input.stagedDiff;
  const auditReport = input.auditReport;

  const decisionLabel =
    signOff.decision === 'approved' ? 'APPROVED' : 'CHANGES REQUESTED';
  const reviewerLabel = signOff.signedOffByDisplayName
    ? `${signOff.signedOffByDisplayName} (${signOff.signedOffBy})`
    : signOff.signedOffBy;
  const originLabel = formatAuditOriginLabel(auditReport.origin);

  const sourceSummaries = (contract.sources || [])
    .map((s) => s.title || s.sourceId)
    .filter(Boolean);
  const sourceSummaryText =
    sourceSummaries.length > 0
      ? `${sourceSummaries.length} source(s): ${sourceSummaries.join(', ')}`
      : 'Manual contract';

  const truncationText = stagedDiff.truncated
    ? `YES (truncated to ${stagedDiff.storedBytes ?? 0} / ${stagedDiff.originalBytes ?? 0} UTF-8 bytes)`
    : `No (${stagedDiff.storedBytes ?? 0} UTF-8 bytes)`;

  const counts = auditReport.counts || {};
  const countsLine = `Satisfied: ${counts.Satisfied ?? 0} | Drifted: ${counts.Drifted ?? 0} | Conflict: ${counts.Conflict ?? 0} | Unverified Evidence: ${counts['Unverified Evidence'] ?? 0}`;

  const verdictLines = (auditReport.results || []).map((r) => {
    const loc = r.filePath
      ? r.lineRange
        ? ` [${r.filePath}:${r.lineRange}]`
        : ` [${r.filePath}]`
      : '';
    const reasonPart = r.reason ? ` — ${r.reason}` : '';
    return `${r.itemId}: ${r.displayStatus || r.verdict}${loc}${reasonPart}`;
  });

  const evaluatedContractVersion = auditReport.contractVersion ?? contract.version;
  const evaluatedDiffStagedAt = auditReport.diffStagedAt ?? stagedDiff.stagedAt;

  const metadataLines = [
    `Decision: ${decisionLabel}`,
    `Reviewer: ${reviewerLabel}`,
    `Signed Off At: ${signOff.signedOffAt}`,
    `Spec Contract: v${evaluatedContractVersion} (${sourceSummaryText})`,
    `Staged Diff: source=${stagedDiff.source}, stagedAt=${evaluatedDiffStagedAt}, truncated=${truncationText}`,
    `Audit Run: ${auditReport.auditId} | Origin: ${originLabel} | Audited At: ${auditReport.auditedAt}`,
    `Verdict Counts: ${countsLine}`,
  ];

  if (signOff.verificationReceipt?.contractSha256 && signOff.verificationReceipt?.diffSha256) {
    metadataLines.push(
      `Verification Fingerprint (${signOff.verificationReceipt.validatorVersion || 'specgate-validator-v1'}): contract=${signOff.verificationReceipt.contractSha256.slice(0, 12)}, diff=${signOff.verificationReceipt.diffSha256.slice(0, 12)} (traceability aid, not an immutable ledger)`
    );
  }

  if (signOff.note && signOff.note.trim()) {
    metadataLines.push(`Reviewer Note: ${signOff.note.trim()}`);
  }

  const text = [
    `SpecGate Human Sign-Off — ${decisionLabel} (${issueKey})`,
    ...metadataLines.map((line) => `- ${line}`),
    ...(verdictLines.length > 0 ? ['Verdicts:', ...verdictLines.map((v) => `  - ${v}`)] : []),
  ].join('\n');

  const adfContent = [
    {
      type: 'heading',
      attrs: { level: 3 },
      content: [adfText(`SpecGate Human Sign-Off: ${decisionLabel} (${issueKey})`)],
    },
    adfBulletList(metadataLines),
  ];

  if (verdictLines.length > 0) {
    adfContent.push(
      adfParagraph([adfText('Verified Verdict Breakdown:', [{ type: 'strong' }])]),
      adfBulletList(verdictLines)
    );
  }

  return {
    text,
    adf: {
      version: 1,
      type: 'doc',
      content: adfContent,
    },
  };
}
