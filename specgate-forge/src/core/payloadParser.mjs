/**
 * Defensive JSON Payload Parser, Markdown Fence Stripper & Schema Validator.
 * Pure Node/ESM module with zero @forge/* imports.
 */

import { isValidIssueKey, normalizeIssueKey } from './kvsGuard.mjs';

export const VALID_PROPOSED_VERDICTS = new Set([
  'Satisfied',
  'Drifted',
  'Conflict',
  'Unverified Evidence',
]);

/**
 * Builds an actionable retryHint per Constitution §2 & Spec §2.5.
 * @param {{ remainingItemIds?: string[], reason?: string }} [options]
 * @returns {string}
 */
export function buildRetryHint(options = {}) {
  const remaining = Array.isArray(options.remainingItemIds)
    ? options.remainingItemIds.filter((id) => typeof id === 'string' && id.trim().length > 0)
    : [];
  const base =
    'Submit 1-3 items per call as raw JSON (no markdown fences) with reasons <= 160 chars and single-line snippets <= 120 chars.';
  const remainingPart = remaining.length > 0 ? ` Remaining items: [${remaining.join(', ')}].` : '';
  const extraPart = options.reason ? ` ${options.reason}` : '';
  return `${base}${remainingPart}${extraPart}`.trim();
}

/**
 * Strips surrounding markdown code fences (```json ... ``` or ``` ... ```) and whitespace.
 * @param {unknown} rawText
 * @returns {string}
 */
export function stripMarkdownFences(rawText) {
  if (typeof rawText !== 'string') {
    return '';
  }
  const trimmed = rawText.trim();
  const outerFence = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (outerFence) {
    return outerFence[1].trim();
  }

  // If the response has prose surrounding a single fenced JSON block, extract the block cleanly.
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    const innerFence = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    if (innerFence) {
      return innerFence[1].trim();
    }
  }

  return trimmed;
}

/**
 * Validates an already-parsed audit batch object against the Spec §2.3 schema.
 * @param {unknown} parsed
 * @param {{ expectedIssueKey?: string, remainingItemIds?: string[] }} [options]
 */
export function validateAuditBatchSchema(parsed, options = {}) {
  const remainingItemIds = options.remainingItemIds ?? [];

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      error: {
        code: 'SCHEMA_VALIDATION_ERROR',
        message: 'Audit payload must be a JSON object.',
        retryHint: buildRetryHint({ remainingItemIds }),
        details: [{ path: '$', message: 'Expected a plain JSON object.' }],
      },
    };
  }

  const details = [];
  const issueKey = normalizeIssueKey(parsed.issueKey ?? options.expectedIssueKey);
  if (!issueKey || !isValidIssueKey(issueKey)) {
    details.push({
      path: 'issueKey',
      message: 'Expected a valid Jira issueKey string (e.g., PROJ-123).',
    });
  } else if (
    options.expectedIssueKey &&
    normalizeIssueKey(options.expectedIssueKey) !== issueKey
  ) {
    details.push({
      path: 'issueKey',
      message: `Payload issueKey "${issueKey}" does not match expected "${normalizeIssueKey(options.expectedIssueKey)}".`,
    });
  }

  if (parsed.runId !== undefined && parsed.runId !== null && typeof parsed.runId !== 'string') {
    details.push({ path: 'runId', message: 'runId must be a string when provided.' });
  }
  if (parsed.newRun !== undefined && typeof parsed.newRun !== 'boolean') {
    details.push({ path: 'newRun', message: 'newRun must be a boolean when provided.' });
  }
  if (parsed.summary !== undefined && parsed.summary !== null && typeof parsed.summary !== 'string') {
    details.push({ path: 'summary', message: 'summary must be a string when provided.' });
  }

  if (!Array.isArray(parsed.verdicts) || parsed.verdicts.length === 0) {
    details.push({
      path: 'verdicts',
      message: 'verdicts must be a non-empty array of verdict objects.',
    });
  } else {
    for (let i = 0; i < parsed.verdicts.length; i += 1) {
      const entry = parsed.verdicts[i];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        details.push({ path: `verdicts[${i}]`, message: 'Expected a verdict object.' });
        continue;
      }
      if (typeof entry.itemId !== 'string' || !entry.itemId.trim()) {
        details.push({
          path: `verdicts[${i}].itemId`,
          message: 'itemId must be a non-empty string.',
        });
      }
      if (typeof entry.verdict !== 'string' || !VALID_PROPOSED_VERDICTS.has(entry.verdict.trim())) {
        details.push({
          path: `verdicts[${i}].verdict`,
          message: 'Expected one of Satisfied, Drifted, Conflict, Unverified Evidence.',
        });
      }
      if (entry.filePath !== undefined && entry.filePath !== null && typeof entry.filePath !== 'string') {
        details.push({
          path: `verdicts[${i}].filePath`,
          message: 'filePath must be a string when provided.',
        });
      }
      if (entry.snippet !== undefined && entry.snippet !== null && typeof entry.snippet !== 'string') {
        details.push({
          path: `verdicts[${i}].snippet`,
          message: 'snippet must be a string when provided.',
        });
      }
      if (entry.reason !== undefined && entry.reason !== null && typeof entry.reason !== 'string') {
        details.push({
          path: `verdicts[${i}].reason`,
          message: 'reason must be a string when provided.',
        });
      }
    }
  }

  if (details.length > 0) {
    return {
      ok: false,
      error: {
        code: 'SCHEMA_VALIDATION_ERROR',
        message: `Audit payload failed schema validation (${details.length} issue${details.length === 1 ? '' : 's'}).`,
        retryHint: buildRetryHint({ remainingItemIds }),
        details,
      },
    };
  }

  const normalizedVerdicts = parsed.verdicts.map((entry) => ({
    itemId: entry.itemId.trim(),
    verdict: entry.verdict.trim(),
    filePath: typeof entry.filePath === 'string' ? entry.filePath.trim() : '',
    snippet: typeof entry.snippet === 'string' ? entry.snippet : '',
    reason: typeof entry.reason === 'string' ? entry.reason.trim() : '',
    // Explicitly drop client-supplied lineRange and origin per Constitution §4 & Spec §2.3.
  }));

  return {
    ok: true,
    batch: {
      issueKey,
      runId: typeof parsed.runId === 'string' && parsed.runId.trim() ? parsed.runId.trim() : null,
      newRun: parsed.newRun === true,
      summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : '',
      verdicts: normalizedVerdicts,
    },
  };
}

/**
 * Parses and validates a raw primitive string payload (stripping markdown fences before JSON.parse).
 * Never throws on malformed JSON; returns SchemaErrorResponse with actionable retryHint.
 * @param {unknown} rawPayload
 * @param {{ expectedIssueKey?: string, remainingItemIds?: string[] }} [options]
 */
export function parseAuditBatchPayload(rawPayload, options = {}) {
  const remainingItemIds = options.remainingItemIds ?? [];

  if (typeof rawPayload !== 'string' || !rawPayload.trim()) {
    return {
      ok: false,
      error: {
        code: 'SCHEMA_VALIDATION_ERROR',
        message: 'payload must be a non-empty JSON string.',
        retryHint: buildRetryHint({ remainingItemIds }),
        details: [{ path: 'payload', message: 'Expected non-empty JSON string.' }],
      },
    };
  }

  const stripped = stripMarkdownFences(rawPayload);
  let parsed;
  try {
    parsed = JSON.parse(stripped);
  } catch (err) {
    return {
      ok: false,
      error: {
        code: 'INVALID_JSON',
        message: `Failed to parse audit JSON payload: ${err.message}`,
        retryHint: buildRetryHint({
          remainingItemIds,
          reason: 'Ensure JSON is complete and properly escaped without truncation.',
        }),
        details: [{ path: '$', message: err.message }],
      },
    };
  }

  return validateAuditBatchSchema(parsed, options);
}
