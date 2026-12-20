/**
 * Deterministic Canonical SHA-256 Verification Receipt Builder (Spec §2.6).
 * Computes compact fingerprints for contract + staged diff + audit outcome as a
 * traceability aid (NOT an immutable or tamper-proof ledger).
 * Pure Node/ESM module with zero @forge/* imports and zero external dependencies.
 */

import { createHash } from 'node:crypto';

import { normalizeIssueKey } from './kvsGuard.mjs';

export const RECEIPT_VERSION = '1.0';
export const VALIDATOR_VERSION = 'specgate-validator-v1';
export const RECEIPT_DISCLAIMER =
  'SHA-256 fingerprints are deterministic traceability aids comparing contract and diff snapshots; they do not constitute an immutable or tamper-proof ledger.';

/**
 * Recursively canonicalizes a JSON-compatible value by sorting object keys deterministically.
 * @param {unknown} value
 * @returns {unknown}
 */
export function canonicalizeValue(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      const prop = value[key];
      if (prop !== undefined) {
        sorted[key] = canonicalizeValue(prop);
      }
    }
    return sorted;
  }
  return value;
}

/**
 * Produces deterministic canonical JSON serialization (sorted keys, no extra whitespace).
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJsonStringify(value) {
  return JSON.stringify(canonicalizeValue(value));
}

/**
 * Computes lowercase hex SHA-256 digest of canonically serialized input.
 * @param {unknown} value
 * @returns {string}
 */
export function computeCanonicalSha256(value) {
  return createHash('sha256').update(canonicalJsonStringify(value), 'utf8').digest('hex');
}

/**
 * Computes a deterministic fingerprint over the SpecContract identity fields.
 * @param {any} contract
 * @returns {string}
 */
export function fingerprintContract(contract) {
  const sources = Array.isArray(contract?.sources)
    ? contract.sources.map((s) => ({
        sourceId: String(s?.sourceId ?? ''),
        sourceType: String(s?.sourceType ?? ''),
        title: String(s?.title ?? ''),
        url: s?.url ?? null,
      }))
    : [];

  const items = Array.isArray(contract?.items)
    ? contract.items.map((item) => ({
        id: String(item?.id ?? ''),
        category: String(item?.category ?? ''),
        title: String(item?.title ?? ''),
        description: String(item?.description ?? ''),
        sourceId: String(item?.sourceId ?? ''),
        enabled: item?.enabled !== false,
      }))
    : [];

  return computeCanonicalSha256({
    issueKey: normalizeIssueKey(contract?.issueKey ?? ''),
    version: Number(contract?.version ?? 0),
    sources,
    items,
  });
}

/**
 * Computes a deterministic fingerprint over the StagedDiff identity fields.
 * @param {any} stagedDiff
 * @returns {string}
 */
export function fingerprintStagedDiff(stagedDiff) {
  const base = {
    issueKey: normalizeIssueKey(stagedDiff?.issueKey ?? ''),
    source: String(stagedDiff?.source ?? ''),
    stagedAt: String(stagedDiff?.stagedAt ?? ''),
    diffText: String(stagedDiff?.diffText ?? ''),
    strippedFiles: Array.isArray(stagedDiff?.strippedFiles)
      ? [...stagedDiff.strippedFiles].map(String).sort()
      : [],
    truncated: Boolean(stagedDiff?.truncated),
  };

  // Include Bitbucket provenance identity only for bitbucket_push / bitbucket_pipeline so existing hashes stay stable.
  if (
    (stagedDiff?.source === 'bitbucket_push' || stagedDiff?.source === 'bitbucket_pipeline') &&
    stagedDiff?.bitbucketProvenance
  ) {
    const p = stagedDiff.bitbucketProvenance;
    base.bitbucketProvenance = {
      workspaceUuid: String(p.workspaceUuid ?? ''),
      repositoryUuid: String(p.repositoryUuid ?? ''),
      branch: String(p.branch ?? ''),
      beforeSha: p.beforeSha ?? null,
      afterSha: p.afterSha ?? null,
    };
  }

  return computeCanonicalSha256(base);
}

/**
 * Builds a compact VerificationReceipt for traceability alongside an AuditReport / SignOffRecord.
 * Refuses to pair a contractVersion/diffStagedAt label with a SHA-256 hash computed over a
 * different snapshot (sets the mismatched hash to null and snapshotMatches to false).
 * @param {{ contract: any, stagedDiff: any, auditReport: any, signOff?: any | null }} input
 */
export function buildVerificationReceipt({ contract, stagedDiff, auditReport, signOff = null }) {
  const counts = auditReport?.counts || {};
  const expectedContractVersion =
    auditReport?.contractVersion !== undefined && auditReport?.contractVersion !== null
      ? Number(auditReport.contractVersion)
      : Number(contract?.version ?? 0);
  const expectedDiffStagedAt =
    typeof auditReport?.diffStagedAt === 'string' && auditReport.diffStagedAt
      ? auditReport.diffStagedAt
      : String(stagedDiff?.stagedAt ?? '');

  const contractSnapshotMatches =
    Boolean(contract) && Number(contract.version ?? 0) === expectedContractVersion;
  const diffSnapshotMatches =
    Boolean(stagedDiff) && String(stagedDiff.stagedAt ?? '') === expectedDiffStagedAt;
  const snapshotMatches = contractSnapshotMatches && diffSnapshotMatches;

  return {
    receiptVersion: RECEIPT_VERSION,
    validatorVersion: VALIDATOR_VERSION,
    auditId: String(auditReport?.auditId ?? ''),
    issueKey: normalizeIssueKey(auditReport?.issueKey ?? contract?.issueKey ?? ''),
    contractVersion: expectedContractVersion,
    diffStagedAt: expectedDiffStagedAt,
    snapshotMatches,
    contractSha256: contractSnapshotMatches ? fingerprintContract(contract) : null,
    diffSha256: diffSnapshotMatches ? fingerprintStagedDiff(stagedDiff) : null,
    auditOrigin: String(auditReport?.origin ?? ''),
    auditedAt: String(auditReport?.auditedAt ?? ''),
    counts: {
      Satisfied: Number(counts.Satisfied ?? 0),
      Drifted: Number(counts.Drifted ?? 0),
      Conflict: Number(counts.Conflict ?? 0),
      'Unverified Evidence': Number(counts['Unverified Evidence'] ?? 0),
    },
    signOff: signOff
      ? {
          decision: String(signOff.decision ?? ''),
          signedOffBy: String(signOff.signedOffBy ?? ''),
          signedOffByDisplayName: signOff.signedOffByDisplayName ?? null,
          signedOffAt: String(signOff.signedOffAt ?? ''),
          jiraCommentId: signOff.jiraCommentId ?? null,
        }
      : null,
    disclaimer: RECEIPT_DISCLAIMER,
  };
}
