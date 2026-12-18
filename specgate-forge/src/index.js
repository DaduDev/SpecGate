import { kvs } from '@forge/kvs';

import { formatAgentStagedDiff, stageUnifiedDiff } from './core/diffParser.mjs';
import {
  assembleAuditReport,
  validateAuditBatchSubmission,
} from './core/evidenceValidator.mjs';
import { kvsKeys, normalizeIssueKey } from './core/kvsGuard.mjs';
import { buildRetryHint } from './core/payloadParser.mjs';
import {
  batchGetItemSubmissions,
  resolveOrCreateAuditRun,
  safeKvsSet,
  spikeConfigKey,
} from './spikeStore.js';

export { handler } from './resolvers/index.js';

function spikeLogPrefix(spikeMode) {
  return spikeMode === '1.10' ? '[Spike 1.10]' : '[Spike 1.9]';
}

function buildErrorResponse(code, message, retryHint = '', details = []) {
  return {
    ok: false,
    error: {
      code,
      message,
      ...(retryHint ? { retryHint } : {}),
      ...(details.length > 0 ? { details } : {}),
    },
  };
}

export async function getSpecContractAction(payload) {
  const issueKey = normalizeIssueKey(payload?.issueKey);
  const timestampIso = new Date().toISOString();

  if (!issueKey) {
    return buildErrorResponse('SCHEMA_VALIDATION_ERROR', 'issueKey is required.');
  }

  const [contract, spikeConfig] = await Promise.all([
    kvs.get(kvsKeys.contract(issueKey)),
    kvs.get(spikeConfigKey(issueKey)),
  ]);

  const spikeMode = spikeConfig?.spikeMode || 'none';

  if (!contract) {
    console.log(`${spikeLogPrefix(spikeMode)} action`, {
      spikeMode,
      issueKey,
      action: 'get-spec-contract',
      timestampIso,
      found: false,
    });
    return buildErrorResponse(
      'MISSING_PREREQUISITE',
      `No Spec Contract seeded or saved in KVS for ${issueKey}.`,
      'Click "Seed Spike 1.9" or "Seed Spike 1.10" in the SpecGate Jira panel first.'
    );
  }

  const enabledItems = (contract.items || []).filter((item) => item && item.enabled !== false);
  console.log(`${spikeLogPrefix(spikeMode)} action`, {
    spikeMode,
    issueKey,
    action: 'get-spec-contract',
    timestampIso,
    found: true,
    contractVersion: contract.version,
    itemCount: enabledItems.length,
  });

  return {
    ok: true,
    spikeMode,
    issueKey,
    contractVersion: contract.version,
    items: enabledItems,
  };
}

export async function getStagedDiffAction(payload) {
  const issueKey = normalizeIssueKey(payload?.issueKey);
  const timestampIso = new Date().toISOString();

  if (!issueKey) {
    return buildErrorResponse('SCHEMA_VALIDATION_ERROR', 'issueKey is required.');
  }

  const [stagedDiff, spikeConfig] = await Promise.all([
    kvs.get(kvsKeys.diff(issueKey)),
    kvs.get(spikeConfigKey(issueKey)),
  ]);

  const spikeMode = spikeConfig?.spikeMode || 'none';

  if (!stagedDiff) {
    console.log(`${spikeLogPrefix(spikeMode)} action`, {
      spikeMode,
      issueKey,
      action: 'get-staged-diff',
      timestampIso,
      found: false,
    });
    return buildErrorResponse(
      'MISSING_PREREQUISITE',
      `No Staged Diff found in KVS for ${issueKey}.`,
      'Stage a diff via panel seed or MCP stage-diff first.'
    );
  }

  const agentDiff = formatAgentStagedDiff(stagedDiff);
  if (!agentDiff.ok) {
    return agentDiff;
  }

  console.log(`${spikeLogPrefix(spikeMode)} action`, {
    spikeMode,
    issueKey,
    action: 'get-staged-diff',
    timestampIso,
    diffBytes: agentDiff.diffBytes,
    storedBytes: stagedDiff.storedBytes ?? null,
    originalBytes: stagedDiff.originalBytes ?? null,
    fileCount: agentDiff.files.length,
    truncated: agentDiff.truncated,
    omittedFilesCount: agentDiff.omittedFiles.length,
    omittedFilePaths: agentDiff.omittedFiles.map((f) => f.path),
  });

  return {
    ok: true,
    spikeMode,
    issueKey,
    source: agentDiff.source,
    stagedAt: agentDiff.stagedAt,
    files: agentDiff.files,
    diffText: agentDiff.diffText,
    truncated: agentDiff.truncated,
    omittedFiles: agentDiff.omittedFiles,
    diffBytes: agentDiff.diffBytes,
  };
}

export async function stageDiffAction(payload, fnContext) {
  const issueKey = normalizeIssueKey(payload?.issueKey);
  const rawDiff =
    typeof payload?.diffText === 'string'
      ? payload.diffText
      : typeof payload?.diff === 'string'
        ? payload.diff
        : '';
  const timestampIso = new Date().toISOString();

  const staged = stageUnifiedDiff({
    issueKey,
    diffText: rawDiff,
    source: 'mcp_ide',
    stagedBy: payload?.context?.accountId ?? fnContext?.principal?.accountId ?? 'mcp-client',
    stagedAt: timestampIso,
  });

  if (!staged.ok) {
    return staged;
  }

  await safeKvsSet(kvsKeys.diff(issueKey), staged.stagedDiff, { strictSafeTarget: true });

  console.log('[Spike 1.10] action', {
    spikeMode: 'mcp_stage',
    issueKey,
    action: 'stage-diff',
    timestampIso,
    originalBytes: staged.stagedDiff.originalBytes,
    storedBytes: staged.stagedDiff.storedBytes,
    truncated: staged.stagedDiff.truncated,
    strippedFiles: staged.stagedDiff.strippedFiles,
    fileCount: staged.stagedDiff.files.length,
  });

  return {
    ok: true,
    issueKey,
    source: staged.stagedDiff.source,
    stagedAt: staged.stagedDiff.stagedAt,
    files: staged.stagedDiff.files,
    originalBytes: staged.stagedDiff.originalBytes,
    storedBytes: staged.stagedDiff.storedBytes,
    truncated: staged.stagedDiff.truncated,
    strippedFiles: staged.stagedDiff.strippedFiles,
  };
}

async function handleAuditBatchSubmission({ origin, actionName, payload }) {
  const rawPayload = payload?.payload ?? payload?.verdictsJson;
  const timestampIso = new Date().toISOString();

  // Attempt best-effort issueKey extraction if missing from payload wrapper
  let fallbackIssueKey = normalizeIssueKey(payload?.issueKey);
  if (!fallbackIssueKey && typeof rawPayload === 'string') {
    const match = rawPayload.match(/"issueKey"\s*:\s*"([^"]+)"/i);
    if (match) {
      fallbackIssueKey = normalizeIssueKey(match[1]);
    }
  }

  if (!fallbackIssueKey) {
    const hint = buildRetryHint();
    console.log('[Spike 1.9] action', {
      spikeMode: 'unknown',
      issueKey: 'UNKNOWN',
      action: actionName,
      timestampIso,
      callIndex: 0,
      batchSize: 0,
      parseOk: false,
      retryHintReturned: true,
      errorCode: 'SCHEMA_VALIDATION_ERROR',
    });
    return buildErrorResponse(
      'SCHEMA_VALIDATION_ERROR',
      'Could not resolve issueKey from audit payload.',
      hint
    );
  }

  const [contract, stagedDiff, spikeConfig] = await Promise.all([
    kvs.get(kvsKeys.contract(fallbackIssueKey)),
    kvs.get(kvsKeys.diff(fallbackIssueKey)),
    kvs.get(spikeConfigKey(fallbackIssueKey)),
  ]);

  const spikeMode = spikeConfig?.spikeMode || 'none';
  const prefix = spikeLogPrefix(spikeMode);

  if (!contract || !stagedDiff) {
    console.log(`${prefix} action`, {
      spikeMode,
      issueKey: fallbackIssueKey,
      action: actionName,
      timestampIso,
      callIndex: 0,
      batchSize: 0,
      parseOk: false,
      retryHintReturned: true,
      errorCode: 'MISSING_PREREQUISITE',
    });
    return buildErrorResponse(
      'MISSING_PREREQUISITE',
      `Missing SpecContract or StagedDiff in KVS for ${fallbackIssueKey}.`,
      'Seed Spike 1.9 or Spike 1.10 in the SpecGate Jira panel first.'
    );
  }

  const { runId, meta } = await resolveOrCreateAuditRun({
    issueKey: fallbackIssueKey,
    origin,
    contract,
    stagedDiff,
    spikeMode,
  });

  const itemIds = Array.isArray(meta.itemIds)
    ? meta.itemIds
    : (contract.items || []).filter((i) => i.enabled !== false).map((i) => i.id);

  const existingSubmissions = await batchGetItemSubmissions(fallbackIssueKey, runId, itemIds);
  const preBatchRemaining = itemIds.filter((id) => !existingSubmissions.has(id));
  const callIndex = (meta.callCount || 0) + 1;

  const validation = validateAuditBatchSubmission({
    rawPayload,
    origin,
    contract,
    stagedDiff,
    remainingItemIds: preBatchRemaining,
  });

  if (!validation.ok) {
    const updatedMeta = {
      ...meta,
      callCount: callIndex,
      updatedAt: timestampIso,
    };
    await safeKvsSet(kvsKeys.auditMeta(fallbackIssueKey, runId), updatedMeta);

    console.log(`${prefix} action`, {
      spikeMode,
      issueKey: fallbackIssueKey,
      action: actionName,
      timestampIso,
      runId,
      callIndex,
      batchSize: 0,
      parseOk: false,
      retryHintReturned: Boolean(validation.error?.retryHint),
      errorCode: validation.error?.code ?? 'UNKNOWN_ERROR',
      retryHint: validation.error?.retryHint ?? null,
    });
    return validation;
  }

  // Persist each validated submission independently under audit:<issueKey>:<runId>:<itemId>
  const nowIso = timestampIso;
  await Promise.all(
    validation.submissions.map((sub) =>
      safeKvsSet(kvsKeys.auditItem(fallbackIssueKey, runId, sub.itemId), {
        ...sub,
        submittedAt: nowIso,
        callIndex,
      })
    )
  );

  const updatedMeta = {
    ...meta,
    callCount: callIndex,
    updatedAt: nowIso,
    summary: validation.summary || meta.summary || '',
  };
  await Promise.all([
    safeKvsSet(kvsKeys.auditMeta(fallbackIssueKey, runId), updatedMeta),
    safeKvsSet(kvsKeys.auditLatest(fallbackIssueKey), { runId, origin }),
  ]);

  const allSubmissions = await batchGetItemSubmissions(fallbackIssueKey, runId, itemIds);
  const report = assembleAuditReport({
    auditId: runId,
    issueKey: fallbackIssueKey,
    origin,
    auditedAt: nowIso,
    contractVersion: contract.version,
    diffStagedAt: stagedDiff.stagedAt,
    summary: updatedMeta.summary,
    contractItems: contract.items || [],
    itemIds,
    submissionsByItemId: allSubmissions,
    stagedDiff,
  });

  const batchItems = validation.validatedItems;
  const satisfiedOrConflict = batchItems.filter(
    (item) => item.proposedVerdict === 'Satisfied' || item.proposedVerdict === 'Conflict'
  );
  const satisfiedOrConflictCount = satisfiedOrConflict.length;
  const evidenceValidCount = satisfiedOrConflict.filter((item) => item.evidenceValid).length;
  const evidenceValidRate =
    satisfiedOrConflictCount > 0
      ? Number((evidenceValidCount / satisfiedOrConflictCount).toFixed(3))
      : 1;
  const downgradedCount = batchItems.filter(
    (item) => item.proposedVerdict !== item.verdict
  ).length;

  const agentDiff = formatAgentStagedDiff(stagedDiff);
  const omittedSet = new Set((agentDiff.omittedFiles || []).map((f) => f.path));
  const omittedTargetMap = spikeConfig?.omittedTargetItemMap || {};

  const omittedFileVerdicts = batchItems
    .filter((item) => {
      const mappedTarget = omittedTargetMap[item.itemId];
      return (mappedTarget && omittedSet.has(mappedTarget)) || (item.filePath && omittedSet.has(item.filePath));
    })
    .map((item) => ({
      itemId: item.itemId,
      targetFile: omittedTargetMap[item.itemId] || item.filePath,
      proposedVerdict: item.proposedVerdict,
      finalVerdict: item.verdict,
      flaggedAsDrifted: item.proposedVerdict === 'Drifted',
    }));

  const metricLog = {
    spikeMode,
    issueKey: fallbackIssueKey,
    action: actionName,
    timestampIso: nowIso,
    runId,
    callIndex,
    batchSize: batchItems.length,
    parseOk: true,
    retryHintReturned: false,
    satisfiedOrConflictCount,
    evidenceValidCount,
    evidenceValidRate,
    downgradedCount,
    submittedCount: report.submittedItemIds.length,
    remainingCount: report.remainingItemIds.length,
    remainingItemIds: report.remainingItemIds,
    ...(spikeMode === '1.10' || omittedFileVerdicts.length > 0
      ? {
          omittedFileVerdicts,
          omittedFileDriftedFlagged: omittedFileVerdicts.some((v) => v.flaggedAsDrifted),
        }
      : {}),
  };

  console.log(`${prefix} action`, metricLog);

  return {
    ok: true,
    spikeMode,
    issueKey: fallbackIssueKey,
    runId,
    origin,
    callIndex,
    submittedItemIds: report.submittedItemIds,
    remainingItemIds: report.remainingItemIds,
    counts: report.counts,
    batchResults: batchItems.map((item) => ({
      itemId: item.itemId,
      proposedVerdict: item.proposedVerdict,
      verdict: item.verdict,
      lineRange: item.lineRange,
      evidenceValid: item.evidenceValid,
      validationError: item.validationError,
    })),
  };
}

export async function submitRovoAuditAction(payload) {
  return handleAuditBatchSubmission({
    origin: 'rovo',
    actionName: 'submit-audit',
    payload,
  });
}

export async function submitIdeVerificationAction(payload) {
  return handleAuditBatchSubmission({
    origin: 'ide-self-audit',
    actionName: 'submit-verification',
    payload,
  });
}
