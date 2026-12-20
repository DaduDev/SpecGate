/**
 * Pure Bitbucket Cloud Pipelines Web Trigger Authentication, Payload Validation,
 * Ancestry-Aware Push Ordering & Provenance Builder (SpecGate V6 — Spec §3.8, AC35-AC42).
 *
 * NOTE: Uses Node's built-in `node:crypto` (same pattern as verificationReceipt.mjs).
 * Zero @forge/* imports. Do NOT import this module from src/frontend/.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

import { normalizeBitbucketUuid } from './bitbucketPush.mjs';

export const BITBUCKET_PIPELINE_EVENT_TYPE = 'bitbucket.pipeline.push';
export const MAX_PIPELINE_REQUEST_BYTES = 4 * 1024 * 1024; // 4 MiB (< Forge 5 MB platform limit)
export const HMAC_TIMESTAMP_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
export const MIN_WEBHOOK_SECRET_LENGTH = 32;
export const MAX_EVENT_ID_LENGTH = 128;

const UUID_PATTERN = /^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$/i;
const COMMIT_SHA_REGEX = /^[0-9a-f]{7,40}$/i;
const HEX_64_REGEX = /^[0-9a-f]{64}$/i;
const FEATURE_BRANCH_REGEX = /^feature\/[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const SAFE_EVENT_ID_REGEX = /^[A-Za-z0-9._:-]+$/;
const SAFE_SLUG_REGEX = /^[A-Za-z0-9._-]+$/;

/**
 * Validates that a string is a properly formatted UUID (braced or unbraced).
 * @param {unknown} raw
 * @returns {boolean}
 */
export function isValidBitbucketUuid(raw) {
  return typeof raw === 'string' && UUID_PATTERN.test(raw.trim());
}

/**
 * Validates a safe Bitbucket feature branch name (MVP processes `feature/*` only).
 * Rejects main/master, traversal (`..`), empty segments (`//`), and trailing slashes.
 * @param {unknown} raw
 * @returns {boolean}
 */
export function isValidFeatureBranch(raw) {
  if (typeof raw !== 'string') {
    return false;
  }
  const branch = raw.trim();
  if (!branch || branch.length > 200) {
    return false;
  }
  if (!FEATURE_BRANCH_REGEX.test(branch)) {
    return false;
  }
  if (branch.includes('..') || branch.includes('//') || branch.endsWith('/') || branch.endsWith('.')) {
    return false;
  }
  return true;
}

/**
 * Case-insensitive header lookup supporting Forge WebTriggerRequest (`Record<string, string[]>`)
 * as well as plain string header maps in unit tests.
 * @param {Record<string, string[] | string> | null | undefined} headers
 * @param {string} targetName
 * @returns {string}
 */
export function getHeaderValue(headers, targetName) {
  if (!headers || typeof headers !== 'object') {
    return '';
  }
  const needle = targetName.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== needle) {
      continue;
    }
    if (Array.isArray(value)) {
      return typeof value[0] === 'string' ? value[0].trim() : '';
    }
    return typeof value === 'string' ? value.trim() : '';
  }
  return '';
}

/**
 * Extracts normalized authentication headers from a Forge Web Trigger request.
 * @param {Record<string, string[] | string> | null | undefined} headers
 */
export function extractPipelineAuthHeaders(headers) {
  return {
    contentType: getHeaderValue(headers, 'content-type'),
    timestamp: getHeaderValue(headers, 'x-specgate-timestamp'),
    signature: getHeaderValue(headers, 'x-specgate-signature'),
  };
}

/**
 * Validates that the timestamp header is parseable and within the bounded 5-minute replay window.
 * Supports ISO-8601 UTC strings and Unix epoch seconds (10 digits) or milliseconds (13 digits).
 * @param {unknown} rawTimestamp
 * @param {number} [nowMs=Date.now()]
 * @param {number} [windowMs=HMAC_TIMESTAMP_WINDOW_MS]
 */
export function parseAndValidateTimestamp(
  rawTimestamp,
  nowMs = Date.now(),
  windowMs = HMAC_TIMESTAMP_WINDOW_MS
) {
  if (typeof rawTimestamp !== 'string' || !rawTimestamp.trim()) {
    return {
      ok: false,
      error: {
        code: 'MISSING_TIMESTAMP',
        message: 'X-SpecGate-Timestamp header is required.',
      },
    };
  }

  const trimmed = rawTimestamp.trim();
  let timestampMs = NaN;

  if (/^\d{10}$/.test(trimmed)) {
    timestampMs = Number(trimmed) * 1000;
  } else if (/^\d{13}$/.test(trimmed)) {
    timestampMs = Number(trimmed);
  } else if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
    timestampMs = Date.parse(trimmed);
  }

  if (!Number.isFinite(timestampMs)) {
    return {
      ok: false,
      error: {
        code: 'INVALID_TIMESTAMP',
        message: 'X-SpecGate-Timestamp must be an ISO-8601 UTC timestamp or Unix epoch.',
      },
    };
  }

  const skewMs = Math.abs(nowMs - timestampMs);
  if (skewMs > windowMs) {
    return {
      ok: false,
      error: {
        code: 'EXPIRED_TIMESTAMP',
        message: `Request timestamp is outside the allowed ${Math.round(windowMs / 60000)}-minute replay window.`,
      },
    };
  }

  return { ok: true, timestamp: trimmed, timestampMs };
}

/**
 * Computes the canonical HMAC-SHA256 signature header value:
 *   sha256=<hex(HMAC-SHA256(secret, timestamp + "." + rawBody))>
 * @param {string} secret
 * @param {string} timestamp
 * @param {string} rawBody
 * @returns {string}
 */
export function computePipelineHmacSignature(secret, timestamp, rawBody) {
  const digest = createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');
  return `sha256=${digest}`;
}

/**
 * Verifies an incoming X-SpecGate-Signature header against the exact raw request body
 * using constant-time comparison (`crypto.timingSafeEqual`).
 * Never includes expected signatures or secrets in error responses.
 * @param {{ secret: string, timestamp: string, rawBody: string, signatureHeader: string }} input
 */
export function verifyPipelineHmacSignature({ secret, timestamp, rawBody, signatureHeader }) {
  if (typeof secret !== 'string' || secret.length < MIN_WEBHOOK_SECRET_LENGTH) {
    return {
      ok: false,
      error: {
        code: 'MISSING_SECRET',
        message: 'Repository webhook secret is not configured.',
      },
    };
  }

  if (typeof signatureHeader !== 'string' || !signatureHeader.trim()) {
    return {
      ok: false,
      error: {
        code: 'MISSING_SIGNATURE',
        message: 'X-SpecGate-Signature header is required.',
      },
    };
  }

  const trimmedSig = signatureHeader.trim();
  const normalizedHex = trimmedSig.toLowerCase().startsWith('sha256=')
    ? trimmedSig.slice(7).toLowerCase()
    : '';

  if (!HEX_64_REGEX.test(normalizedHex)) {
    return {
      ok: false,
      error: {
        code: 'INVALID_SIGNATURE_FORMAT',
        message: 'X-SpecGate-Signature must be formatted as sha256=<64-hex-chars>.',
      },
    };
  }

  const expectedHex = createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex')
    .toLowerCase();

  const providedBuf = Buffer.from(normalizedHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');

  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return {
      ok: false,
      error: {
        code: 'INVALID_SIGNATURE',
        message: 'HMAC-SHA256 signature verification failed.',
      },
    };
  }

  return { ok: true };
}

/**
 * Validates the complete Bitbucket Pipeline JSON payload schema (Spec §3.8, AC38).
 * Never trusts any client-supplied Jira `issueKey` field.
 * @param {any} parsed
 * @param {number} rawBodyBytes
 */
export function validatePipelinePayloadSchema(parsed, rawBodyBytes) {
  if (typeof rawBodyBytes === 'number' && rawBodyBytes > MAX_PIPELINE_REQUEST_BYTES) {
    return {
      ok: false,
      outputKey: 'too-large',
      error: {
        code: 'PAYLOAD_TOO_LARGE',
        message: `Serialized payload (${rawBodyBytes} bytes) exceeds maximum ingress limit of ${MAX_PIPELINE_REQUEST_BYTES} bytes (4 MiB).`,
      },
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      outputKey: 'invalid',
      error: {
        code: 'SCHEMA_VALIDATION_ERROR',
        message: 'Pipeline payload must be a JSON object.',
      },
    };
  }

  const details = [];

  if (parsed.eventType !== BITBUCKET_PIPELINE_EVENT_TYPE) {
    details.push({
      path: 'eventType',
      message: `Expected "${BITBUCKET_PIPELINE_EVENT_TYPE}".`,
    });
  }

  const eventId = typeof parsed.eventId === 'string' ? parsed.eventId.trim() : '';
  if (!eventId || eventId.length > MAX_EVENT_ID_LENGTH || !SAFE_EVENT_ID_REGEX.test(eventId)) {
    details.push({
      path: 'eventId',
      message: `eventId must be a non-empty string (<= ${MAX_EVENT_ID_LENGTH} chars, safe characters only).`,
    });
  }

  if (!isValidBitbucketUuid(parsed.workspaceUuid)) {
    details.push({ path: 'workspaceUuid', message: 'Valid Bitbucket workspace UUID is required.' });
  }
  if (!isValidBitbucketUuid(parsed.repositoryUuid)) {
    details.push({ path: 'repositoryUuid', message: 'Valid Bitbucket repository UUID is required.' });
  }

  const repositorySlug =
    typeof parsed.repositorySlug === 'string' ? parsed.repositorySlug.trim() : '';
  if (!repositorySlug || repositorySlug.length > 128 || !SAFE_SLUG_REGEX.test(repositorySlug)) {
    details.push({ path: 'repositorySlug', message: 'Valid repositorySlug is required.' });
  }

  const branch = typeof parsed.branch === 'string' ? parsed.branch.trim() : '';
  if (!isValidFeatureBranch(branch)) {
    details.push({
      path: 'branch',
      message: 'branch must be a valid feature branch matching feature/*.',
    });
  }

  const baseSha = typeof parsed.baseSha === 'string' ? parsed.baseSha.trim().toLowerCase() : '';
  const headSha = typeof parsed.headSha === 'string' ? parsed.headSha.trim().toLowerCase() : '';
  if (!COMMIT_SHA_REGEX.test(baseSha)) {
    details.push({ path: 'baseSha', message: 'Valid baseSha (7-40 hex chars) is required.' });
  }
  if (!COMMIT_SHA_REGEX.test(headSha)) {
    details.push({ path: 'headSha', message: 'Valid headSha (7-40 hex chars) is required.' });
  }
  if (COMMIT_SHA_REGEX.test(baseSha) && COMMIT_SHA_REGEX.test(headSha) && baseSha === headSha) {
    details.push({ path: 'headSha', message: 'baseSha and headSha must differ.' });
  }

  const commitShas = Array.isArray(parsed.commitShas)
    ? parsed.commitShas.map((s) => (typeof s === 'string' ? s.trim().toLowerCase() : ''))
    : null;
  if (!commitShas || commitShas.some((s) => !COMMIT_SHA_REGEX.test(s))) {
    details.push({
      path: 'commitShas',
      message: 'commitShas must be an array of valid commit SHAs.',
    });
  }

  const commitMessages = Array.isArray(parsed.commitMessages)
    ? parsed.commitMessages.filter((m) => typeof m === 'string').map((m) => m.trim())
    : null;
  if (!commitMessages) {
    details.push({
      path: 'commitMessages',
      message: 'commitMessages must be an array of strings.',
    });
  }

  const commitCount = Number(parsed.commitCount);
  if (!Number.isInteger(commitCount) || commitCount < 1) {
    details.push({ path: 'commitCount', message: 'commitCount must be a positive integer.' });
  }

  const author = typeof parsed.author === 'string' ? parsed.author.trim() : '';
  if (!author) {
    details.push({ path: 'author', message: 'author is required.' });
  }

  const committedAt = typeof parsed.committedAt === 'string' ? parsed.committedAt.trim() : '';
  if (!committedAt || !Number.isFinite(Date.parse(committedAt))) {
    details.push({ path: 'committedAt', message: 'committedAt must be a valid ISO-8601 timestamp.' });
  }

  const buildNumberRaw = parsed.pipelineBuildNumber;
  const pipelineBuildNumber =
    typeof buildNumberRaw === 'number' && Number.isInteger(buildNumberRaw) && buildNumberRaw >= 0
      ? String(buildNumberRaw)
      : typeof buildNumberRaw === 'string'
        ? buildNumberRaw.trim()
        : '';
  if (!pipelineBuildNumber || !/^[A-Za-z0-9._-]+$/.test(pipelineBuildNumber)) {
    details.push({
      path: 'pipelineBuildNumber',
      message: 'pipelineBuildNumber is required.',
    });
  }

  const diffText = typeof parsed.diffText === 'string' ? parsed.diffText : '';
  if (!diffText.trim()) {
    details.push({ path: 'diffText', message: 'diffText must be a non-empty unified Git diff.' });
  } else {
    const actualDiffBytes = Buffer.byteLength(diffText, 'utf8');
    const claimedDiffBytes = Number(parsed.diffBytes);
    if (!Number.isInteger(claimedDiffBytes) || claimedDiffBytes < 0) {
      details.push({ path: 'diffBytes', message: 'diffBytes must be a non-negative integer.' });
    } else if (claimedDiffBytes !== actualDiffBytes) {
      details.push({
        path: 'diffBytes',
        message: `diffBytes (${claimedDiffBytes}) does not match UTF-8 length of diffText (${actualDiffBytes}).`,
      });
    }
  }

  if (details.length > 0) {
    return {
      ok: false,
      outputKey: 'invalid',
      error: {
        code: 'SCHEMA_VALIDATION_ERROR',
        message: 'Bitbucket pipeline payload failed schema validation.',
        details,
      },
    };
  }

  return {
    ok: true,
    payload: {
      eventType: BITBUCKET_PIPELINE_EVENT_TYPE,
      eventId,
      workspaceUuid: normalizeBitbucketUuid(parsed.workspaceUuid),
      repositoryUuid: normalizeBitbucketUuid(parsed.repositoryUuid),
      repositorySlug,
      branch,
      baseSha,
      headSha,
      commitShas: commitShas || [],
      commitMessages: (commitMessages || []).filter(Boolean),
      commitCount,
      author,
      committedAt,
      pipelineBuildNumber,
      diffBytes: Buffer.byteLength(diffText, 'utf8'),
      diffText,
      forcePush: parsed.forcePush === true,
      rebased: parsed.rebased === true,
      truncatedCommits: parsed.truncatedCommits === true,
    },
  };
}

/**
 * Deterministic idempotency key for Bitbucket Pipeline events (independent of audit runId).
 * @param {{ repositoryUuid: string, branch: string, eventId: string, baseSha: string, headSha: string }} payload
 * @returns {string}
 */
export function buildPipelineEventIdempotencyKey(payload) {
  const repo = normalizeBitbucketUuid(payload?.repositoryUuid).replace(/[{}]/g, '').slice(0, 16);
  const branch = String(payload?.branch || 'nob').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 32);
  const eventId = String(payload?.eventId || 'evt').replace(/[^a-zA-Z0-9._:-]+/g, '_').slice(0, 48);
  const base = String(payload?.baseSha || 'none').slice(0, 10);
  const head = String(payload?.headSha || 'none').slice(0, 10);
  return `pipe-${repo}-${branch}-${eventId}-${base}-${head}`.slice(0, 155);
}

/**
 * Ancestry-aware push ordering guard for cumulative feature-branch pipeline snapshots (Spec AC40).
 * - If no prior Bitbucket-staged diff exists on the same repo/branch: allow.
 * - If `forcePush` or `rebased` is true (with a different head SHA): flag `requires_human_review`.
 * - If `incoming.commitShas` includes the currently staged `afterSha`, ancestry proves descent: allow.
 * - If `incoming.committedAt < currentProv.pushTimestamp`: reject as `older_push_ignored`.
 * - Otherwise (divergent history, truncated ancestry, or identical timestamps): `requires_human_review`.
 * @param {any} incoming
 * @param {any | null} currentStagedDiff
 * @returns {{ action: 'allow' | 'older_push_ignored' | 'requires_human_review', reason: string | null }}
 */
export function evaluatePipelinePushOrdering(incoming, currentStagedDiff) {
  const currentProv = currentStagedDiff?.bitbucketProvenance;
  if (!currentProv) {
    return { action: 'allow', reason: null };
  }

  const sameRepo =
    normalizeBitbucketUuid(currentProv.repositoryUuid) ===
    normalizeBitbucketUuid(incoming?.repositoryUuid);
  const sameBranch = String(currentProv.branch || '') === String(incoming?.branch || '');
  if (!sameRepo || !sameBranch) {
    return { action: 'allow', reason: null };
  }

  const currentAfterSha =
    typeof currentProv.afterSha === 'string' ? currentProv.afterSha.trim().toLowerCase() : '';
  const incomingHeadSha =
    typeof incoming?.headSha === 'string' ? incoming.headSha.trim().toLowerCase() : '';

  if (currentAfterSha && incomingHeadSha && currentAfterSha === incomingHeadSha) {
    return { action: 'allow', reason: null };
  }

  // Explicit force push / rebase with a different head SHA requires human review rather than silent overwrite.
  if (incoming?.forcePush || incoming?.rebased) {
    return {
      action: 'requires_human_review',
      reason: `Branch "${incoming.branch}" reported a ${incoming.forcePush ? 'force push' : 'rebase'} (${incomingHeadSha.slice(0, 7)}) over staged commit ${currentAfterSha.slice(0, 7)}. Automatic overwrite blocked for human review.`,
    };
  }

  // If the new feature-branch commit list includes the currently staged commit SHA, descent is proven.
  const incomingShas = Array.isArray(incoming?.commitShas)
    ? incoming.commitShas.map((s) => String(s || '').trim().toLowerCase())
    : [];
  if (currentAfterSha && incomingShas.includes(currentAfterSha)) {
    return { action: 'allow', reason: null };
  }

  const incomingMs = Date.parse(incoming?.committedAt || '');
  const currentMs = Date.parse(currentProv.pushTimestamp || '');
  if (Number.isFinite(incomingMs) && Number.isFinite(currentMs) && incomingMs < currentMs) {
    return {
      action: 'older_push_ignored',
      reason: `Ignored older pipeline snapshot ${incomingHeadSha.slice(0, 7)} (${incoming.committedAt}); newer commit ${currentAfterSha.slice(0, 7)} remains staged.`,
    };
  }

  return {
    action: 'requires_human_review',
    reason: `Could not verify commit ancestry from staged commit ${currentAfterSha.slice(0, 7)} to ${incomingHeadSha.slice(0, 7)}. Automatic overwrite blocked for human review (possible rebase, force push, or truncated commit list).`,
  };
}

/**
 * Builds canonical BitbucketPushProvenance for a Bitbucket Pipelines submission.
 * @param {any} payload
 * @param {any} connectedRepo
 */
export function buildPipelineProvenance(payload, connectedRepo) {
  const wsSlug = connectedRepo?.workspaceSlug || null;
  const repoSlug = connectedRepo?.repositorySlug || payload.repositorySlug || '';
  const commitUrl =
    wsSlug && repoSlug && payload.headSha
      ? `https://bitbucket.org/${encodeURIComponent(wsSlug)}/${encodeURIComponent(repoSlug)}/commits/${encodeURIComponent(payload.headSha)}`
      : connectedRepo?.url || null;

  return {
    workspaceUuid: payload.workspaceUuid,
    repositoryUuid: payload.repositoryUuid,
    repositorySlug: repoSlug,
    repositoryDisplayName: connectedRepo?.displayName || repoSlug || payload.repositoryUuid,
    branch: payload.branch,
    beforeSha: payload.baseSha,
    afterSha: payload.headSha,
    commitHashes: payload.commitShas,
    commitMessages: payload.commitMessages,
    commitCount: payload.commitCount,
    actor: payload.author,
    pushTimestamp: payload.committedAt,
    pipelineBuildNumber: payload.pipelineBuildNumber,
    eventId: payload.eventId,
    commitUrl,
    forced: Boolean(payload.forcePush),
    rebased: Boolean(payload.rebased),
    created: false,
    closed: false,
    truncatedCommits: Boolean(payload.truncatedCommits),
    diffSpec: `${payload.baseSha}...${payload.headSha}`,
    deliverySource: 'bitbucket_pipeline',
  };
}
