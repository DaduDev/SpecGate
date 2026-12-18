import { kvs } from '@forge/kvs';

import { formatAgentStagedDiff } from './core/diffParser.mjs';
import { assembleAuditReport } from './core/evidenceValidator.mjs';
import { assertKvsWriteSafe, kvsKeys, normalizeIssueKey } from './core/kvsGuard.mjs';
import { buildSpike110Seed, buildSpike19Seed } from './spikeHarness.js';

const BATCH_GET_LIMIT = 25;

export function spikeConfigKey(issueKey) {
  return `spike-config:${normalizeIssueKey(issueKey)}`;
}

export async function safeKvsSet(key, value, options = {}) {
  const check = assertKvsWriteSafe(key, value, options);
  if (!check.ok) {
    const err = new Error(check.error.message);
    err.code = check.error.code;
    err.details = check.error.details;
    throw err;
  }
  await kvs.set(check.key, value);
  return check;
}

export async function batchGetItemSubmissions(issueKey, runId, itemIds) {
  const submissionsByItemId = new Map();
  const keyToItemId = new Map();

  for (const itemId of itemIds || []) {
    keyToItemId.set(kvsKeys.auditItem(issueKey, runId, itemId), itemId);
  }

  const allKeys = Array.from(keyToItemId.keys());
  for (let i = 0; i < allKeys.length; i += BATCH_GET_LIMIT) {
    const chunk = allKeys.slice(i, i + BATCH_GET_LIMIT).map((key) => ({ key }));
    if (chunk.length === 0) {
      continue;
    }
    const batchRes = await kvs.batchGet(chunk);
    for (const entry of batchRes?.successfulKeys || []) {
      const itemId = keyToItemId.get(entry.key);
      if (itemId && entry.value) {
        submissionsByItemId.set(itemId, entry.value);
      }
    }
  }

  return submissionsByItemId;
}

export async function createFreshAuditRun({
  issueKey,
  origin = 'rovo',
  contract,
  stagedDiff,
  spikeMode = 'none',
}) {
  const normalizedKey = normalizeIssueKey(issueKey);
  const nowIso = new Date().toISOString();
  const randomSuffix = Math.random().toString(36).slice(2, 8);
  const runId = `run-${origin}-${Date.now()}-${randomSuffix}`;
  const itemIds = (contract?.items || [])
    .filter((item) => item && item.enabled !== false)
    .map((item) => item.id);

  const activePointer = {
    runId,
    contractVersion: contract?.version ?? 1,
    diffStagedAt: stagedDiff?.stagedAt ?? nowIso,
    startedAt: nowIso,
  };

  const meta = {
    auditId: runId,
    issueKey: normalizedKey,
    origin,
    spikeMode,
    contractVersion: contract?.version ?? 1,
    diffStagedAt: stagedDiff?.stagedAt ?? nowIso,
    itemIds,
    callCount: 0,
    startedAt: nowIso,
    updatedAt: nowIso,
    summary: '',
  };

  await Promise.all([
    safeKvsSet(kvsKeys.auditActive(normalizedKey, origin), activePointer),
    safeKvsSet(kvsKeys.auditLatest(normalizedKey), { runId, origin }),
    safeKvsSet(kvsKeys.auditMeta(normalizedKey, runId), meta),
  ]);

  return { runId, activePointer, meta };
}

export async function resolveOrCreateAuditRun({
  issueKey,
  origin = 'rovo',
  contract,
  stagedDiff,
  spikeMode = 'none',
  requestedRunId = null,
  forceNewRun = false,
}) {
  const normalizedKey = normalizeIssueKey(issueKey);

  if (requestedRunId && !forceNewRun) {
    const existingMeta = await kvs.get(kvsKeys.auditMeta(normalizedKey, requestedRunId));
    if (existingMeta && existingMeta.origin === origin) {
      return { runId: requestedRunId, meta: existingMeta, created: false };
    }
  }

  if (!forceNewRun) {
    const active = await kvs.get(kvsKeys.auditActive(normalizedKey, origin));
    if (
      active?.runId &&
      active.contractVersion === (contract?.version ?? 1) &&
      active.diffStagedAt === (stagedDiff?.stagedAt ?? '')
    ) {
      const meta = await kvs.get(kvsKeys.auditMeta(normalizedKey, active.runId));
      if (meta) {
        return { runId: active.runId, meta, created: false };
      }
    }
  }

  const created = await createFreshAuditRun({
    issueKey: normalizedKey,
    origin,
    contract,
    stagedDiff,
    spikeMode,
  });
  return { runId: created.runId, meta: created.meta, created: true };
}

export async function seedSpikeScenario(rawIssueKey, spikeMode) {
  const issueKey = normalizeIssueKey(rawIssueKey);
  const nowIso = new Date().toISOString();
  const seed =
    spikeMode === '1.10'
      ? buildSpike110Seed(issueKey, nowIso)
      : buildSpike19Seed(issueKey, nowIso);

  const spikeConfig = {
    spikeMode: seed.spikeMode,
    issueKey,
    seededAt: nowIso,
    omittedTargetItemMap: seed.omittedTargetItemMap || {},
  };

  await Promise.all([
    safeKvsSet(kvsKeys.contract(issueKey), seed.contract),
    safeKvsSet(kvsKeys.diff(issueKey), seed.stagedDiff, { strictSafeTarget: true }),
    safeKvsSet(spikeConfigKey(issueKey), spikeConfig),
  ]);

  const { runId } = await createFreshAuditRun({
    issueKey,
    origin: 'rovo',
    contract: seed.contract,
    stagedDiff: seed.stagedDiff,
    spikeMode: seed.spikeMode,
  });

  const agentPreview = formatAgentStagedDiff(seed.stagedDiff);

  return {
    ok: true,
    spikeMode: seed.spikeMode,
    issueKey,
    runId,
    contractItemCount: seed.contract.items.length,
    storedDiffBytes: seed.stagedDiff.storedBytes,
    originalDiffBytes: seed.stagedDiff.originalBytes,
    strippedFiles: seed.stagedDiff.strippedFiles,
    agentPreviewBytes: agentPreview.diffBytes,
    agentTruncated: agentPreview.truncated,
    omittedFilesCount: agentPreview.omittedFiles.length,
    omittedTargetItemMap: spikeConfig.omittedTargetItemMap,
    seededAt: nowIso,
  };
}

export async function loadSpikePanelState(rawIssueKey) {
  const issueKey = normalizeIssueKey(rawIssueKey);
  if (!issueKey || issueKey === 'UNKNOWN') {
    return {
      ok: true,
      issueKey: 'UNKNOWN',
      timestamp: new Date().toISOString(),
      spikeConfig: null,
      contract: null,
      stagedDiff: null,
      agentPreview: null,
      auditReport: null,
    };
  }

  const [contract, stagedDiff, spikeConfig, latestRef] = await Promise.all([
    kvs.get(kvsKeys.contract(issueKey)),
    kvs.get(kvsKeys.diff(issueKey)),
    kvs.get(spikeConfigKey(issueKey)),
    kvs.get(kvsKeys.auditLatest(issueKey)),
  ]);

  const agentPreview = stagedDiff ? formatAgentStagedDiff(stagedDiff) : null;

  let auditReport = null;
  let callCount = 0;
  if (latestRef?.runId && contract) {
    const meta = await kvs.get(kvsKeys.auditMeta(issueKey, latestRef.runId));
    if (meta) {
      callCount = meta.callCount ?? 0;
      const itemIds = Array.isArray(meta.itemIds)
        ? meta.itemIds
        : (contract.items || []).filter((i) => i.enabled !== false).map((i) => i.id);
      const submissionsByItemId = await batchGetItemSubmissions(issueKey, meta.auditId, itemIds);
      if (submissionsByItemId.size > 0) {
        auditReport = assembleAuditReport({
          auditId: meta.auditId,
          issueKey,
          origin: meta.origin || 'rovo',
          auditedAt: meta.updatedAt || meta.startedAt,
          contractVersion: meta.contractVersion ?? contract.version,
          diffStagedAt: meta.diffStagedAt ?? stagedDiff?.stagedAt ?? '',
          summary: meta.summary || '',
          contractItems: contract.items || [],
          itemIds,
          submissionsByItemId,
          stagedDiff: stagedDiff || { diffText: '' },
        });
      } else {
        auditReport = {
          auditId: meta.auditId,
          issueKey,
          origin: meta.origin || 'rovo',
          auditedAt: meta.startedAt,
          contractVersion: meta.contractVersion ?? contract.version,
          diffStagedAt: meta.diffStagedAt ?? stagedDiff?.stagedAt ?? '',
          summary: '',
          submittedItemIds: [],
          remainingItemIds: itemIds,
          results: [],
          counts: {
            Satisfied: 0,
            Drifted: 0,
            Conflict: 0,
            'Unverified Evidence': 0,
          },
        };
      }
    }
  }

  return {
    ok: true,
    issueKey,
    timestamp: new Date().toISOString(),
    spikeConfig: spikeConfig ?? null,
    contract: contract ?? null,
    stagedDiff: stagedDiff ?? null,
    agentPreview,
    callCount,
    auditReport,
  };
}
