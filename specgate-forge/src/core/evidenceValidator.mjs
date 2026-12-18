/**
 * Deterministic Backend Evidence & Citation Validator + AuditReport Assembler.
 * Pure Node/ESM module with zero @forge/* imports.
 */

import { normalizeDiffFilePath, parseUnifiedDiff } from './diffParser.mjs';
import { normalizeIssueKey } from './kvsGuard.mjs';
import {
  buildRetryHint,
  parseAuditBatchPayload,
  validateAuditBatchSchema,
} from './payloadParser.mjs';

export const MIN_SNIPPET_LENGTH = 12;
export const MIN_SNIPPET_ALNUM_COUNT = 6;
export const VALID_AUDIT_ORIGINS = new Set(['rovo', 'ide-self-audit', 'sample']);

/**
 * Normalizes a single code line for whitespace-insensitive comparison while preserving case.
 * @param {string} line
 * @returns {string}
 */
function normalizeWhitespaceCaseSensitive(line) {
  return line.replace(/\s+/g, ' ').trim();
}

/**
 * Strips leading '+' or '-' diff markers per line and normalizes whitespace.
 * @param {string} rawSnippet
 * @returns {{ normalizedText: string, lines: string[] }}
 */
export function normalizeSnippet(rawSnippet) {
  if (typeof rawSnippet !== 'string' || !rawSnippet.trim()) {
    return { normalizedText: '', lines: [] };
  }

  const rawLines = rawSnippet.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const lines = rawLines
    .map((line) => normalizeWhitespaceCaseSensitive(line.replace(/^\s*[+-]/, '')))
    .filter((line) => line.length > 0);

  return {
    normalizedText: lines.join('\n'),
    lines,
  };
}

/**
 * Validates non-trivial snippet constraints (>= 12 chars, >= 6 alphanumeric chars).
 * @param {string} normalizedText
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function checkSnippetNonTrivial(normalizedText) {
  const flatLength = normalizedText.replace(/\n/g, '').length;
  const alnumCount = (normalizedText.match(/[A-Za-z0-9]/g) || []).length;

  if (flatLength < MIN_SNIPPET_LENGTH) {
    return {
      ok: false,
      reason: `Cited snippet must be at least ${MIN_SNIPPET_LENGTH} characters after normalization (got ${flatLength}).`,
    };
  }
  if (alnumCount < MIN_SNIPPET_ALNUM_COUNT) {
    return {
      ok: false,
      reason: `Cited snippet must contain at least ${MIN_SNIPPET_ALNUM_COUNT} alphanumeric characters (got ${alnumCount}).`,
    };
  }
  return { ok: true };
}

/**
 * Matches normalized snippet lines (case-sensitive) against added (+) lines in a parsed diff file.
 * Computes exact new-file lineRange ('L42' or 'L42-L44') from hunk offsets.
 * @param {string[]} snippetLines
 * @param {{ filePath: string, hunks: Array<{ addedLines: Array<{ lineNumber: number, content: string }>, removedLines: Array<{ lineNumber: number, content: string }>, contextLines: Array<{ newLineNumber: number, content: string }> }> }} diffFile
 * @returns {{ matched: true, lineRange: string } | { matched: false, reason: string }}
 */
export function matchSnippetInDiffFile(snippetLines, diffFile) {
  if (!snippetLines || snippetLines.length === 0) {
    return { matched: false, reason: 'Cited snippet is empty.' };
  }

  for (const hunk of diffFile.hunks || []) {
    const added = hunk.addedLines || [];
    if (snippetLines.length === 1) {
      const target = snippetLines[0];
      for (const addedLine of added) {
        const normalizedDiffLine = normalizeWhitespaceCaseSensitive(addedLine.content);
        if (normalizedDiffLine.includes(target)) {
          return {
            matched: true,
            lineRange: `L${addedLine.lineNumber}`,
          };
        }
      }
    } else {
      for (let i = 0; i <= added.length - snippetLines.length; i += 1) {
        let allMatch = true;
        for (let offset = 0; offset < snippetLines.length; offset += 1) {
          const current = added[i + offset];
          const prev = offset > 0 ? added[i + offset - 1] : null;
          if (prev && current.lineNumber !== prev.lineNumber + 1) {
            allMatch = false;
            break;
          }
          const normalizedDiffLine = normalizeWhitespaceCaseSensitive(current.content);
          if (!normalizedDiffLine.includes(snippetLines[offset])) {
            allMatch = false;
            break;
          }
        }
        if (allMatch) {
          const start = added[i].lineNumber;
          const end = added[i + snippetLines.length - 1].lineNumber;
          return {
            matched: true,
            lineRange: start === end ? `L${start}` : `L${start}-L${end}`,
          };
        }
      }
    }
  }

  // Provide helpful diagnostic if snippet appeared only in deleted/context lines or with different casing.
  const firstTarget = snippetLines[0];
  const lowerTarget = firstTarget.toLowerCase();
  for (const hunk of diffFile.hunks || []) {
    for (const addedLine of hunk.addedLines || []) {
      if (normalizeWhitespaceCaseSensitive(addedLine.content).toLowerCase().includes(lowerTarget)) {
        return {
          matched: false,
          reason: `Case-sensitive snippet match failed in added (+) lines of "${diffFile.filePath}".`,
        };
      }
    }
    for (const removedLine of hunk.removedLines || []) {
      if (normalizeWhitespaceCaseSensitive(removedLine.content).includes(firstTarget)) {
        return {
          matched: false,
          reason: `Cited snippet appeared only in deleted (-) lines of "${diffFile.filePath}", not added (+) lines.`,
        };
      }
    }
    for (const ctxLine of hunk.contextLines || []) {
      if (normalizeWhitespaceCaseSensitive(ctxLine.content).includes(firstTarget)) {
        return {
          matched: false,
          reason: `Cited snippet appeared only in unchanged context lines of "${diffFile.filePath}", not added (+) lines.`,
        };
      }
    }
  }

  return {
    matched: false,
    reason: `Cited snippet was not found in added (+) lines of "${diffFile.filePath}".`,
  };
}

/**
 * Validates a citation (filePath + snippet) against parsed diff files.
 * @param {string} rawFilePath
 * @param {string} rawSnippet
 * @param {Array<any>} parsedFiles
 */
export function validateCitationAgainstDiff(rawFilePath, rawSnippet, parsedFiles) {
  const filePath = normalizeDiffFilePath(rawFilePath);
  const { normalizedText, lines } = normalizeSnippet(rawSnippet);

  if (!filePath) {
    return {
      valid: false,
      filePath: '',
      snippet: normalizedText,
      lineRange: null,
      reason: 'Citation requires a valid filePath present in the staged diff.',
    };
  }

  if (!normalizedText) {
    return {
      valid: false,
      filePath,
      snippet: '',
      lineRange: null,
      reason: 'Citation requires a non-empty added-line code snippet.',
    };
  }

  const nonTrivial = checkSnippetNonTrivial(normalizedText);
  if (!nonTrivial.ok) {
    return {
      valid: false,
      filePath,
      snippet: normalizedText,
      lineRange: null,
      reason: nonTrivial.reason,
    };
  }

  const diffFile = (parsedFiles || []).find(
    (entry) => normalizeDiffFilePath(entry.filePath) === filePath
  );
  if (!diffFile) {
    return {
      valid: false,
      filePath,
      snippet: normalizedText,
      lineRange: null,
      reason: `Cited filePath "${filePath}" was not found in staged diff.`,
    };
  }

  const matchResult = matchSnippetInDiffFile(lines, diffFile);
  if (!matchResult.matched) {
    return {
      valid: false,
      filePath,
      snippet: normalizedText,
      lineRange: null,
      reason: matchResult.reason,
    };
  }

  return {
    valid: true,
    filePath,
    snippet: normalizedText,
    lineRange: matchResult.lineRange,
    reason: null,
  };
}

/**
 * Evaluates a single submitted verdict against its SpecItem and parsed staged diff
 * according to Constitution §4 & Spec §3.4 rules.
 * @param {{ itemId: string, verdict: string, filePath?: string, snippet?: string, reason?: string, validationError?: string | null }} submission
 * @param {{ id: string, category: 'requirement' | 'constraint' | 'edge_case' | 'out_of_scope' }} contractItem
 * @param {Array<any>} parsedFiles
 */
export function validateVerdictAgainstDiff(submission, contractItem, parsedFiles) {
  const itemId = contractItem.id;
  const category = contractItem.category;
  const proposedVerdict = submission.verdict;
  const normalizedFilePath = normalizeDiffFilePath(submission.filePath || '');
  const { normalizedText: normalizedSnippet } = normalizeSnippet(submission.snippet || '');
  const reason = typeof submission.reason === 'string' ? submission.reason.trim() : '';

  if (proposedVerdict === 'Unverified Evidence') {
    return {
      itemId,
      category,
      proposedVerdict,
      verdict: 'Unverified Evidence',
      displayStatus: 'Unverified Evidence',
      confirmationRequired: false,
      filePath: normalizedFilePath,
      lineRange: null,
      snippet: normalizedSnippet,
      reason,
      evidenceValid: false,
      validationError:
        submission.validationError ||
        'Marked Unverified Evidence by audit submission (e.g. omitted diff file).',
    };
  }

  const hasAnyCitationInput = Boolean(normalizedFilePath || normalizedSnippet);
  const isAbsenceDrifted = proposedVerdict === 'Drifted' && !hasAnyCitationInput;
  const isOosAbsenceSatisfied =
    category === 'out_of_scope' && proposedVerdict === 'Satisfied' && !hasAnyCitationInput;

  if (isAbsenceDrifted) {
    return {
      itemId,
      category,
      proposedVerdict,
      verdict: 'Drifted',
      displayStatus: 'Drifted (absence, human to confirm)',
      confirmationRequired: true,
      filePath: '',
      lineRange: null,
      snippet: '',
      reason,
      evidenceValid: true,
      validationError: null,
    };
  }

  if (isOosAbsenceSatisfied) {
    return {
      itemId,
      category,
      proposedVerdict,
      verdict: 'Satisfied',
      displayStatus: 'Satisfied (no changes detected, human to confirm)',
      confirmationRequired: true,
      filePath: '',
      lineRange: null,
      snippet: '',
      reason,
      evidenceValid: true,
      validationError: null,
    };
  }

  // Otherwise citation is either required (Satisfied/Conflict for req/con/edge, Conflict for oos)
  // or provided optionally (Drifted with citation, oos Satisfied with citation) -> must pass validation.
  const citation = validateCitationAgainstDiff(
    submission.filePath || '',
    submission.snippet || '',
    parsedFiles
  );

  if (!citation.valid) {
    return {
      itemId,
      category,
      proposedVerdict,
      verdict: 'Unverified Evidence',
      displayStatus: 'Unverified Evidence',
      confirmationRequired: false,
      filePath: citation.filePath,
      lineRange: null,
      snippet: citation.snippet,
      reason,
      evidenceValid: false,
      validationError: citation.reason,
    };
  }

  return {
    itemId,
    category,
    proposedVerdict,
    verdict: proposedVerdict,
    displayStatus: proposedVerdict,
    confirmationRequired: false,
    filePath: citation.filePath,
    lineRange: citation.lineRange,
    snippet: citation.snippet,
    reason,
    evidenceValid: true,
    validationError: null,
  };
}

/**
 * Resolves parsed diff files from either a StagedDiff record or an already-parsed file array.
 * @param {string | { diffText?: string, files?: Array<any> } | Array<any>} stagedDiffOrFiles
 */
export function resolveParsedDiffFiles(stagedDiffOrFiles) {
  if (Array.isArray(stagedDiffOrFiles)) {
    return stagedDiffOrFiles;
  }
  if (typeof stagedDiffOrFiles === 'string') {
    const parsed = parseUnifiedDiff(stagedDiffOrFiles);
    return parsed.ok ? parsed.files : [];
  }
  if (stagedDiffOrFiles && typeof stagedDiffOrFiles === 'object') {
    if (Array.isArray(stagedDiffOrFiles.parsedFiles)) {
      return stagedDiffOrFiles.parsedFiles;
    }
    if (typeof stagedDiffOrFiles.diffText === 'string' && stagedDiffOrFiles.diffText.trim()) {
      const parsed = parseUnifiedDiff(stagedDiffOrFiles.diffText);
      return parsed.ok ? parsed.files : [];
    }
  }
  return [];
}

/**
 * Shared deterministic backend validation entrypoint for Rovo ('rovo'), MCP ('ide-self-audit'),
 * and Demo Scenario ('sample'). Enforces channel origin strictly from the caller parameter.
 * @param {{ rawPayload?: unknown, payloadObject?: unknown, origin: 'rovo' | 'ide-self-audit' | 'sample', contract: { issueKey: string, items: Array<any> }, stagedDiff: any, remainingItemIds?: string[] }} input
 */
export function validateAuditBatchSubmission(input) {
  const origin = input?.origin;
  if (!VALID_AUDIT_ORIGINS.has(origin)) {
    return {
      ok: false,
      error: {
        code: 'SCHEMA_VALIDATION_ERROR',
        message: `Invalid audit origin "${String(origin)}".`,
        retryHint: buildRetryHint({ remainingItemIds: input?.remainingItemIds }),
        details: [{ path: 'origin', message: 'Expected one of rovo, ide-self-audit, sample.' }],
      },
    };
  }

  const contract = input?.contract;
  if (!contract || !Array.isArray(contract.items)) {
    return {
      ok: false,
      error: {
        code: 'MISSING_PREREQUISITE',
        message: 'Active SpecContract is required before submitting audit verdicts.',
        retryHint: 'Build or load the Spec Contract for this Jira issue first.',
        details: [{ path: 'contract', message: 'SpecContract missing.' }],
      },
    };
  }

  const activeItems = contract.items.filter((item) => item && item.enabled !== false);
  const activeMap = new Map(activeItems.map((item) => [item.id, item]));
  const remainingItemIds =
    input?.remainingItemIds ?? activeItems.map((item) => item.id);

  const parsedResult =
    input?.rawPayload !== undefined
      ? parseAuditBatchPayload(input.rawPayload, {
          expectedIssueKey: contract.issueKey,
          remainingItemIds,
        })
      : validateAuditBatchSchema(input?.payloadObject, {
          expectedIssueKey: contract.issueKey,
          remainingItemIds,
        });

  if (!parsedResult.ok) {
    return parsedResult;
  }

  const { batch } = parsedResult;
  const unknownDetails = [];
  for (let i = 0; i < batch.verdicts.length; i += 1) {
    const entry = batch.verdicts[i];
    if (!activeMap.has(entry.itemId)) {
      unknownDetails.push({
        path: `verdicts[${i}].itemId`,
        message: `Unknown or disabled contract itemId "${entry.itemId}".`,
      });
    }
  }

  if (unknownDetails.length > 0) {
    return {
      ok: false,
      error: {
        code: 'SCHEMA_VALIDATION_ERROR',
        message: 'Submission contains unknown or disabled contract item IDs.',
        retryHint: buildRetryHint({
          remainingItemIds,
          reason: `Valid active itemIds: [${activeItems.map((i) => i.id).join(', ')}].`,
        }),
        details: unknownDetails,
      },
    };
  }

  const parsedFiles = resolveParsedDiffFiles(input?.stagedDiff);
  const validatedItems = batch.verdicts.map((submission) =>
    validateVerdictAgainstDiff(submission, activeMap.get(submission.itemId), parsedFiles)
  );

  return {
    ok: true,
    origin,
    issueKey: batch.issueKey,
    runId: batch.runId,
    newRun: batch.newRun,
    summary: batch.summary,
    submissions: batch.verdicts,
    validatedItems,
  };
}

/**
 * Computes verdict counts across all VerifiedVerdictItem entries.
 * @param {Array<{ verdict: string }>} results
 */
export function computeAuditCounts(results) {
  const counts = {
    Satisfied: 0,
    Drifted: 0,
    Conflict: 0,
    'Unverified Evidence': 0,
  };

  for (const item of results || []) {
    if (item?.verdict === 'Satisfied') {
      counts.Satisfied += 1;
    } else if (item?.verdict === 'Drifted') {
      counts.Drifted += 1;
    } else if (item?.verdict === 'Conflict') {
      counts.Conflict += 1;
    } else {
      counts['Unverified Evidence'] += 1;
    }
  }

  return counts;
}

/**
 * Deterministically assembles a complete AuditReport from snapshotted itemIds and per-item submissions.
 * Missing items are surfaced automatically as Unverified Evidence (proposedVerdict: 'Missing').
 * @param {{ auditId: string, issueKey: string, origin: 'rovo' | 'ide-self-audit' | 'sample', auditedAt: string, contractVersion: number, diffStagedAt: string, summary?: string, contractItems: Array<any>, itemIds?: string[], submissionsByItemId: Record<string, any> | Map<string, any>, stagedDiff: any }} input
 */
export function assembleAuditReport(input) {
  const origin = VALID_AUDIT_ORIGINS.has(input?.origin) ? input.origin : 'rovo';
  const issueKey = normalizeIssueKey(input?.issueKey);
  const contractItems = Array.isArray(input?.contractItems) ? input.contractItems : [];
  const itemMap = new Map(contractItems.map((item) => [item.id, item]));

  const targetItemIds = Array.isArray(input?.itemIds) && input.itemIds.length > 0
    ? input.itemIds
    : contractItems.filter((item) => item.enabled !== false).map((item) => item.id);

  const submissionsMap =
    input?.submissionsByItemId instanceof Map
      ? input.submissionsByItemId
      : new Map(Object.entries(input?.submissionsByItemId || {}));

  const parsedFiles = resolveParsedDiffFiles(input?.stagedDiff);
  const submittedItemIds = [];
  const remainingItemIds = [];
  const results = [];

  for (const itemId of targetItemIds) {
    const contractItem = itemMap.get(itemId) || { id: itemId, category: 'requirement' };
    const submission = submissionsMap.get(itemId);

    if (!submission) {
      remainingItemIds.push(itemId);
      results.push({
        itemId,
        category: contractItem.category,
        proposedVerdict: 'Missing',
        verdict: 'Unverified Evidence',
        displayStatus: 'Unverified Evidence',
        confirmationRequired: false,
        filePath: '',
        lineRange: null,
        snippet: '',
        reason: '',
        evidenceValid: false,
        validationError: 'Missing verdict coverage for active contract item.',
      });
      continue;
    }

    submittedItemIds.push(itemId);
    results.push(validateVerdictAgainstDiff(submission, contractItem, parsedFiles));
  }

  return {
    auditId: input.auditId,
    issueKey,
    origin,
    auditedAt: input.auditedAt,
    contractVersion: input.contractVersion,
    diffStagedAt: input.diffStagedAt,
    summary: typeof input.summary === 'string' ? input.summary : '',
    submittedItemIds,
    remainingItemIds,
    results,
    counts: computeAuditCounts(results),
  };
}
