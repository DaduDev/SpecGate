/**
 * Shared Phase 3 Backend Orchestration Service (Task 3.5).
 * Coordinates KVS persistence, Jira/Confluence/TWG clients, and pure src/core/*.mjs domain logic.
 */

import {
  extractSpecContract,
  parseJiraRemoteLinks,
  resolveContractConfluenceDiagnostics,
  saveContractVersion,
} from '../../core/contractParser.mjs';
import { buildDemoScenario } from '../../core/demoScenario.mjs';
import { formatAgentStagedDiff, stageUnifiedDiff } from '../../core/diffParser.mjs';
import {
  assembleAuditReport,
  validateAuditBatchSubmission,
} from '../../core/evidenceValidator.mjs';
import { isValidIssueKey, normalizeIssueKey } from '../../core/kvsGuard.mjs';
import { buildRetryHint } from '../../core/payloadParser.mjs';
import {
  detectStaleState,
  formatJiraTraceabilityComment,
  validateSignOffSubmission,
} from '../../core/traceabilityFormatter.mjs';
import { buildVerificationReceipt } from '../../core/verificationReceipt.mjs';
import * as defaultConfluenceClient from '../clients/confluenceClient.js';
import * as defaultJiraClient from '../clients/jiraClient.js';
import * as defaultTwgClient from '../clients/twgClient.js';
import * as defaultKvsStore from '../storage/kvsStore.js';

function errorResponse(code, message, retryHint = '', details = []) {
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

function generateRunId(origin) {
  const suffix = Math.random().toString(36).slice(2, 8);
  return `run-${origin}-${Date.now()}-${suffix}`;
}

function extractIssueKeyHint(rawPayload, fallbackHint) {
  const fromHint = normalizeIssueKey(fallbackHint);
  if (fromHint) {
    return fromHint;
  }
  if (typeof rawPayload === 'string') {
    const match = rawPayload.match(/"issueKey"\s*:\s*"([^"]+)"/i);
    if (match) {
      return normalizeIssueKey(match[1]);
    }
  }
  return '';
}

function extractRawField(rawPayload, fieldName) {
  if (typeof rawPayload !== 'string') {
    return null;
  }
  if (fieldName === 'newRun') {
    const boolMatch = rawPayload.match(/"newRun"\s*:\s*(true|false)/i);
    return boolMatch ? boolMatch[1].toLowerCase() === 'true' : false;
  }
  if (fieldName === 'runId') {
    const strMatch = rawPayload.match(/"runId"\s*:\s*"([^"]+)"/i);
    return strMatch ? strMatch[1].trim() : null;
  }
  return null;
}

/**
 * Factory creating the Phase 3 auditService with injectable store/clients for pure unit testing.
 * @param {{ kvsStore?: any, jiraClient?: any, confluenceClient?: any, twgClient?: any }} [deps]
 */
export function createAuditService(deps = {}) {
  const kvsStore = deps.kvsStore || defaultKvsStore;
  const jiraClient = deps.jiraClient || defaultJiraClient;
  const confluenceClient = deps.confluenceClient || defaultConfluenceClient;
  const twgClient = deps.twgClient || defaultTwgClient;

  function isCandidateRunNewerOrEqual(candidateStartedAt, candidateRunId, currentStartedAt, currentRunId) {
    const candidateMs = Date.parse(candidateStartedAt || '');
    const currentMs = Date.parse(currentStartedAt || '');
    if (Number.isFinite(candidateMs) && Number.isFinite(currentMs)) {
      if (candidateMs !== currentMs) {
        return candidateMs > currentMs;
      }
      // Deterministic tie-breaker when two runs share the exact same millisecond timestamp.
      return String(candidateRunId || '').localeCompare(String(currentRunId || '')) >= 0;
    }
    return false;
  }

  /**
   * Best-effort advisory pointer promotion for audit-latest:<issueKey>.
   * audit-latest is an ADVISORY UI display pointer only—no evidence validation or sign-off
   * decision relies on its concurrency guarantee (verdicts live under immutable-scoped keys
   * audit:<issueKey>:<runId>:<itemId>, metadata under audit-meta:<issueKey>:<runId>, and
   * submitHumanSignOff validates against the exact loaded auditId/contractVersion/diffStagedAt).
   *
   * Why no FAIL_IF_EXISTS + TTL lock key or kvs.transact() CAS:
   * - Plain KVS kvs.transact() supports only unconditional set/delete with TTL (no check/conditions).
   * - Official @forge/kvs docs state expired TTL data deletion is asynchronous (up to 48 hours),
   *   so a crashed invocation holding a FAIL_IF_EXISTS TTL lock can block callers for up to 48h,
   *   and deleting a stale lock without atomic delete-if-owner introduces a TOCTOU race.
   */
  async function maybePromoteLatestRun(issueKey, runId, origin, meta) {
    const candidateStartedAt = meta?.startedAt || '';
    const candidateRef = { runId, origin, startedAt: candidateStartedAt };

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const currentLatest = await kvsStore.getLatestRun(issueKey);
      if (!currentLatest?.runId || currentLatest.runId === runId) {
        await kvsStore.setLatestRun(issueKey, candidateRef);
      } else {
        let currentStartedAt = currentLatest.startedAt || null;
        if (!currentStartedAt) {
          const latestMeta = await kvsStore.getAuditMeta(issueKey, currentLatest.runId);
          if (!latestMeta) {
            await kvsStore.setLatestRun(issueKey, candidateRef);
          } else {
            currentStartedAt = latestMeta.startedAt || null;
          }
        }
        if (currentStartedAt !== null) {
          if (
            isCandidateRunNewerOrEqual(
              candidateStartedAt,
              runId,
              currentStartedAt,
              currentLatest.runId
            )
          ) {
            await kvsStore.setLatestRun(issueKey, candidateRef);
          } else {
            return;
          }
        }
      }

      // Read-after-write convergence check: if a strictly newer run landed concurrently, keep it.
      const verifyLatest = await kvsStore.getLatestRun(issueKey);
      if (!verifyLatest?.runId || verifyLatest.runId === runId) {
        return;
      }
      const verifyStartedAt =
        verifyLatest.startedAt ||
        (await kvsStore.getAuditMeta(issueKey, verifyLatest.runId))?.startedAt ||
        '';
      if (
        !isCandidateRunNewerOrEqual(
          candidateStartedAt,
          runId,
          verifyStartedAt,
          verifyLatest.runId
        )
      ) {
        return;
      }
    }
  }

  async function allocateAuditRun({ issueKey, origin, contract, stagedDiff }) {
    const nowIso = new Date().toISOString();
    const runId = generateRunId(origin);
    const itemIds = (contract?.items || [])
      .filter((item) => item && item.enabled !== false)
      .map((item) => item.id);

    const activePointer = {
      runId,
      contractVersion: contract.version,
      diffStagedAt: stagedDiff.stagedAt,
      startedAt: nowIso,
    };

    const meta = {
      auditId: runId,
      issueKey,
      origin,
      contractVersion: contract.version,
      diffStagedAt: stagedDiff.stagedAt,
      itemIds,
      startedAt: nowIso,
      updatedAt: nowIso,
      summary: '',
    };

    // Persist audit-meta BEFORE updating pointers so concurrent readers never observe dangling runIds.
    await kvsStore.setAuditMeta(issueKey, runId, meta);
    await Promise.all([
      kvsStore.setActiveRun(issueKey, origin, activePointer),
      maybePromoteLatestRun(issueKey, runId, origin, meta),
    ]);

    return { runId, meta };
  }

  async function resolveActiveOrNewRun({
    issueKey,
    origin,
    contract,
    stagedDiff,
    requestedRunId = null,
    forceNewRun = false,
  }) {
    if (requestedRunId && !forceNewRun) {
      const existingMeta = await kvsStore.getAuditMeta(issueKey, requestedRunId);
      if (existingMeta) {
        if (existingMeta.origin !== origin) {
          return {
            error: errorResponse(
              'RUN_ORIGIN_MISMATCH',
              `Audit run "${requestedRunId}" belongs to origin "${existingMeta.origin}", not "${origin}".`,
              'Start a new run for this channel or omit runId.'
            ),
          };
        }
        return { runId: requestedRunId, meta: existingMeta };
      }
    }

    if (!forceNewRun) {
      const active = await kvsStore.getActiveRun(issueKey, origin);
      if (
        active?.runId &&
        active.contractVersion === contract.version &&
        active.diffStagedAt === stagedDiff.stagedAt
      ) {
        const meta = await kvsStore.getAuditMeta(issueKey, active.runId);
        if (meta && meta.origin === origin) {
          return { runId: active.runId, meta };
        }
      }
    }

    return allocateAuditRun({ issueKey, origin, contract, stagedDiff });
  }

  async function assembleLatestAuditReport(issueKey, contract, stagedDiff) {
    const latestRef = await kvsStore.getLatestRun(issueKey);
    if (!latestRef?.runId || !contract) {
      return null;
    }
    const meta = await kvsStore.getAuditMeta(issueKey, latestRef.runId);
    if (!meta) {
      return null;
    }

    const itemIds = Array.isArray(meta.itemIds)
      ? meta.itemIds
      : (contract.items || []).filter((i) => i.enabled !== false).map((i) => i.id);

    const submissionsByItemId = await kvsStore.batchGetAuditItems(issueKey, meta.auditId, itemIds);
    return assembleAuditReport({
      auditId: meta.auditId,
      issueKey,
      origin: meta.origin || latestRef.origin || 'rovo',
      auditedAt: meta.updatedAt || meta.startedAt,
      contractVersion: meta.contractVersion ?? contract.version,
      diffStagedAt: meta.diffStagedAt ?? stagedDiff?.stagedAt ?? '',
      summary: meta.summary || '',
      contractItems: contract.items || [],
      itemIds,
      submissionsByItemId,
      stagedDiff: stagedDiff || { diffText: '' },
    });
  }

  async function buildOrRefreshContract({
    issueKey: rawIssueKey,
    cloudId = null,
    allowAppFallback = true,
  }) {
    const issueKey = normalizeIssueKey(rawIssueKey);
    if (!isValidIssueKey(issueKey)) {
      return errorResponse(
        'SCHEMA_VALIDATION_ERROR',
        'Valid Jira issueKey (e.g., PROJ-123) is required.',
        '',
        [{ path: 'issueKey', message: 'Invalid or missing Jira issue key.' }]
      );
    }

    const [issueRes, remoteLinksRes, existingContract] = await Promise.all([
      jiraClient.fetchJiraIssue(issueKey, { allowAppFallback }),
      jiraClient.fetchJiraRemoteLinks(issueKey, { allowAppFallback }),
      kvsStore.getContract(issueKey),
    ]);

    if (!issueRes.ok || !issueRes.data) {
      return errorResponse(
        'JIRA_FETCH_ERROR',
        issueRes.message || `Failed to load Jira issue ${issueKey}.`
      );
    }

    const jiraIssue = issueRes.data;
    const remoteLinks = remoteLinksRes.ok && Array.isArray(remoteLinksRes.data)
      ? remoteLinksRes.data
      : [];
    const explicitLinks = parseJiraRemoteLinks(remoteLinks);

    const confluencePages = [];
    const seenPageIds = new Set();
    let confluenceAvailable = true;
    let confluenceStatus = null;
    let confluenceBanner = null;
    let twgAvailable = null;
    let cqlExecuted = false;
    let cqlHitCount = 0;

    // P0: Fetch explicitly linked Confluence pages in storage format.
    for (const link of explicitLinks) {
      seenPageIds.add(link.pageId);
      const pageRes = await confluenceClient.fetchConfluencePageStorage(link.pageId, {
        allowAppFallback,
      });
      if (pageRes.ok && pageRes.page) {
        confluencePages.push({
          ...pageRes.page,
          sourceType: 'confluence_explicit',
        });
      } else if (pageRes.confluenceAvailable === false) {
        confluenceAvailable = false;
        confluenceStatus = pageRes.status ?? null;
        confluenceBanner =
          pageRes.message ||
          'Confluence context could not be loaded (Jira-only fallback active).';
        break;
      }
    }

    let discoveryMode = 'explicit_only';

    if (confluenceAvailable) {
      // P2: Single-attempt Teamwork Graph probe for related unlinked Confluence pages.
      const twgRes = await twgClient.discoverRelatedViaTeamworkGraph({
        issueId: jiraIssue.id ? String(jiraIssue.id) : null,
        cloudId,
        excludePageIds: seenPageIds,
      });
      twgAvailable = Boolean(twgRes.twgAvailable);

      if (twgRes.twgAvailable && twgRes.pageIds.length > 0) {
        let twgLoaded = 0;
        for (const pageId of twgRes.pageIds.slice(0, 3)) {
          seenPageIds.add(pageId);
          const pageRes = await confluenceClient.fetchConfluencePageStorage(pageId, {
            allowAppFallback,
          });
          if (pageRes.ok && pageRes.page) {
            confluencePages.push({
              ...pageRes.page,
              sourceType: 'confluence_teamwork_graph',
            });
            twgLoaded += 1;
          } else if (pageRes.confluenceAvailable === false) {
            confluenceAvailable = false;
            confluenceStatus = pageRes.status ?? null;
            confluenceBanner =
              pageRes.message ||
              'Confluence context could not be loaded (Jira-only fallback active).';
            break;
          }
        }
        if (twgLoaded > 0) {
          discoveryMode = 'teamwork_graph';
        }
      }

      // P1: Automatic fallback to Confluence CQL if TWG unavailable or returned no Confluence pages.
      if (confluenceAvailable && discoveryMode !== 'teamwork_graph') {
        cqlExecuted = true;
        const cqlRes = await confluenceClient.searchConfluencePagesFallback({
          issueKey,
          summary: jiraIssue.fields?.summary || '',
          excludePageIds: seenPageIds,
          limit: 3,
          allowAppFallback,
        });

        if (!cqlRes.ok && cqlRes.confluenceAvailable === false) {
          confluenceAvailable = false;
          confluenceStatus = cqlRes.status ?? null;
          confluenceBanner =
            cqlRes.message ||
            'Confluence is unavailable or not installed on this site (Jira-only fallback active).';
        } else if (cqlRes.ok && cqlRes.pageIds.length > 0) {
          cqlHitCount = cqlRes.pageIds.length;
          let cqlLoaded = 0;
          for (const pageId of cqlRes.pageIds) {
            seenPageIds.add(pageId);
            const pageRes = await confluenceClient.fetchConfluencePageStorage(pageId, {
              allowAppFallback,
            });
            if (pageRes.ok && pageRes.page) {
              confluencePages.push({
                ...pageRes.page,
                sourceType: 'confluence_cql',
              });
              cqlLoaded += 1;
            } else if (pageRes.confluenceAvailable === false) {
              confluenceAvailable = false;
              confluenceStatus = pageRes.status ?? null;
              confluenceBanner =
                pageRes.message ||
                'Confluence context could not be loaded (Jira-only fallback active).';
              break;
            }
          }
          if (cqlLoaded > 0) {
            discoveryMode = 'fallback_cql';
          }
        }
      }
    }

    const discoveryDiagnostics = {
      confluenceAvailable,
      confluenceStatus,
      confluenceBanner,
      twgAvailable,
      cqlExecuted,
      cqlHitCount,
      explicitLinkCount: explicitLinks.length,
      checkedAt: new Date().toISOString(),
    };

    const extracted = extractSpecContract({
      issueKey,
      jiraIssue,
      confluencePages,
      discoveryMode,
      discoveryDiagnostics,
      version: existingContract ? existingContract.version + 1 : 1,
    });

    const contract = {
      ...extracted,
      nextSeq: Math.max(extracted.nextSeq, existingContract?.nextSeq ?? 1),
    };

    await kvsStore.setContract(issueKey, contract);

    return {
      ok: true,
      contract,
      confluenceAvailable,
      jiraOnlyFallback: !confluenceAvailable,
      confluenceBanner,
    };
  }

  async function getOrBuildContract({ issueKey: rawIssueKey, cloudId = null, allowAppFallback = true }) {
    const issueKey = normalizeIssueKey(rawIssueKey);
    if (!isValidIssueKey(issueKey)) {
      return errorResponse(
        'SCHEMA_VALIDATION_ERROR',
        'Valid Jira issueKey (e.g., PROJ-123) is required.',
        '',
        [{ path: 'issueKey', message: 'Invalid or missing Jira issue key.' }]
      );
    }

    const existing = await kvsStore.getContract(issueKey);
    if (existing) {
      const diag = resolveContractConfluenceDiagnostics(existing);
      return {
        ok: true,
        contract: existing,
        confluenceAvailable: diag.confluenceAvailable,
        jiraOnlyFallback: diag.jiraOnlyFallback,
        confluenceBanner: diag.confluenceBanner,
      };
    }

    return buildOrRefreshContract({ issueKey, cloudId, allowAppFallback });
  }

  async function saveEditedContract({ issueKey: rawIssueKey, items }) {
    const issueKey = normalizeIssueKey(rawIssueKey);
    if (!isValidIssueKey(issueKey)) {
      return errorResponse('SCHEMA_VALIDATION_ERROR', 'Valid issueKey is required.');
    }
    if (!Array.isArray(items)) {
      return errorResponse('SCHEMA_VALIDATION_ERROR', 'items must be an array.');
    }

    const existing = await kvsStore.getContract(issueKey);
    const baseContract = existing || {
      issueKey,
      version: 0,
      nextSeq: 1,
      discoveryMode: 'explicit_only',
      autoDisabledCount: 0,
      sources: [{ sourceId: 'manual', sourceType: 'manual', title: 'Manual Contract', url: null }],
      items: [],
    };

    const updated = saveContractVersion(baseContract, items);
    await kvsStore.setContract(issueKey, updated);

    return {
      ok: true,
      contract: updated,
    };
  }

  async function stageDiffForIssue({
    issueKey: rawIssueKey,
    diffText,
    source = 'manual_paste',
    stagedBy = null,
  }) {
    const issueKey = normalizeIssueKey(rawIssueKey);
    const staged = stageUnifiedDiff({
      issueKey,
      diffText,
      source,
      stagedBy,
    });

    if (!staged.ok) {
      return staged;
    }

    await kvsStore.setStagedDiff(issueKey, staged.stagedDiff);

    return {
      ok: true,
      stagedDiff: staged.stagedDiff,
      summary: {
        issueKey: staged.stagedDiff.issueKey,
        source: staged.stagedDiff.source,
        stagedAt: staged.stagedDiff.stagedAt,
        files: staged.stagedDiff.files,
        originalBytes: staged.stagedDiff.originalBytes,
        storedBytes: staged.stagedDiff.storedBytes,
        truncated: staged.stagedDiff.truncated,
        strippedFiles: staged.stagedDiff.strippedFiles,
      },
    };
  }

  async function getStagedDiffForAgent({ issueKey: rawIssueKey }) {
    const issueKey = normalizeIssueKey(rawIssueKey);
    if (!isValidIssueKey(issueKey)) {
      return errorResponse('SCHEMA_VALIDATION_ERROR', 'Valid issueKey is required.');
    }

    const stagedDiff = await kvsStore.getStagedDiff(issueKey);
    if (!stagedDiff) {
      return errorResponse(
        'MISSING_PREREQUISITE',
        `No staged diff found for ${issueKey}.`,
        'Stage a diff in the SpecGate Jira panel or via MCP stage-diff first.'
      );
    }

    const agentView = formatAgentStagedDiff(stagedDiff);
    if (!agentView.ok) {
      return agentView;
    }

    return {
      ok: true,
      issueKey,
      source: agentView.source,
      stagedAt: agentView.stagedAt,
      files: agentView.files,
      diffText: agentView.diffText,
      truncated: agentView.truncated,
      omittedFiles: agentView.omittedFiles,
      diffBytes: agentView.diffBytes,
    };
  }

  async function startAuditRun({ issueKey: rawIssueKey, origin = 'rovo' }) {
    const issueKey = normalizeIssueKey(rawIssueKey);
    if (!isValidIssueKey(issueKey)) {
      return errorResponse('SCHEMA_VALIDATION_ERROR', 'Valid issueKey is required.');
    }

    const [contract, stagedDiff] = await Promise.all([
      kvsStore.getContract(issueKey),
      kvsStore.getStagedDiff(issueKey),
    ]);

    if (!contract || !stagedDiff) {
      return errorResponse(
        'MISSING_PREREQUISITE',
        `Both an active Spec Contract and a Staged Diff are required before starting an audit on ${issueKey}.`
      );
    }

    const activeItems = (contract.items || []).filter((item) => item && item.enabled !== false);
    if (activeItems.length === 0) {
      return errorResponse(
        'MISSING_PREREQUISITE',
        `Spec Contract for ${issueKey} has no enabled items to audit.`
      );
    }

    const { runId, meta } = await allocateAuditRun({
      issueKey,
      origin,
      contract,
      stagedDiff,
    });

    return {
      ok: true,
      issueKey,
      runId,
      origin,
      contractVersion: meta.contractVersion,
      diffStagedAt: meta.diffStagedAt,
      remainingItemIds: meta.itemIds,
    };
  }

  async function submitAuditBatch({ rawPayload, origin, issueKeyHint = '' }) {
    const issueKey = extractIssueKeyHint(rawPayload, issueKeyHint);
    if (!issueKey || !isValidIssueKey(issueKey)) {
      return errorResponse(
        'SCHEMA_VALIDATION_ERROR',
        'A valid Jira issueKey is required in the audit payload.',
        buildRetryHint()
      );
    }

    const [contract, stagedDiff] = await Promise.all([
      kvsStore.getContract(issueKey),
      kvsStore.getStagedDiff(issueKey),
    ]);

    if (!contract || !stagedDiff) {
      return errorResponse(
        'MISSING_PREREQUISITE',
        `Cannot submit audit for ${issueKey}: SpecContract or StagedDiff is missing.`,
        'Ensure get-spec-contract and stage-diff have been run for this Jira issue.'
      );
    }

    const requestedRunId = extractRawField(rawPayload, 'runId');
    const forceNewRun = extractRawField(rawPayload, 'newRun') === true;

    const resolvedRun = await resolveActiveOrNewRun({
      issueKey,
      origin,
      contract,
      stagedDiff,
      requestedRunId,
      forceNewRun,
    });

    if (resolvedRun.error) {
      return resolvedRun.error;
    }

    const { runId, meta } = resolvedRun;

    const itemIds = Array.isArray(meta.itemIds)
      ? meta.itemIds
      : (contract.items || []).filter((i) => i.enabled !== false).map((i) => i.id);

    const preExisting = await kvsStore.batchGetAuditItems(issueKey, runId, itemIds);
    const preRemaining = itemIds.filter((id) => !preExisting.has(id));

    const validation = validateAuditBatchSubmission({
      rawPayload,
      origin,
      contract,
      stagedDiff,
      remainingItemIds: preRemaining,
    });

    if (!validation.ok) {
      return validation;
    }

    // Deduplicate repeated itemIds inside the same batch (last entry wins) before persisting.
    const dedupedByItemId = new Map();
    for (const sub of validation.submissions) {
      dedupedByItemId.set(sub.itemId, sub);
    }
    const submissionsToPersist = Array.from(dedupedByItemId.values());

    const nowIso = new Date().toISOString();
    const writeResults = await Promise.allSettled(
      submissionsToPersist.map((sub) =>
        kvsStore.setAuditItem(issueKey, runId, sub.itemId, {
          ...sub,
          submittedAt: nowIso,
        })
      )
    );

    const writtenItemIds = [];
    const failedItemIds = [];
    for (let i = 0; i < writeResults.length; i += 1) {
      if (writeResults[i].status === 'fulfilled') {
        writtenItemIds.push(submissionsToPersist[i].itemId);
      } else {
        failedItemIds.push(submissionsToPersist[i].itemId);
      }
    }

    const updatedMeta = {
      ...meta,
      updatedAt: nowIso,
      // Do not overwrite audit-meta.summary with a failing batch's summary (e.g. "All items passed").
      summary: failedItemIds.length === 0 ? (validation.summary || meta.summary || '') : (meta.summary || ''),
    };

    if (writtenItemIds.length > 0) {
      await kvsStore.setAuditMeta(issueKey, runId, updatedMeta);
      // Guard: never allow an older run to overwrite audit-latest if a newer run already started.
      await maybePromoteLatestRun(issueKey, runId, origin, updatedMeta);
    }

    if (failedItemIds.length > 0) {
      return errorResponse(
        'STORAGE_WRITE_ERROR',
        `Partial batch write failure: persisted [${writtenItemIds.join(', ') || 'none'}], failed [${failedItemIds.join(', ')}].`,
        `Retry submitting failed items [${failedItemIds.join(', ')}] targeting runId "${runId}".`,
        failedItemIds.map((itemId) => ({ path: `verdicts.${itemId}`, message: 'KVS write failed.' }))
      );
    }

    const allSubmissions = await kvsStore.batchGetAuditItems(issueKey, runId, itemIds);
    const report = assembleAuditReport({
      auditId: runId,
      issueKey,
      origin,
      auditedAt: nowIso,
      contractVersion: meta.contractVersion ?? contract.version,
      diffStagedAt: meta.diffStagedAt ?? stagedDiff.stagedAt,
      summary: updatedMeta.summary,
      contractItems: contract.items || [],
      itemIds,
      submissionsByItemId: allSubmissions,
      stagedDiff,
    });

    return {
      ok: true,
      ...report,
    };
  }

  async function loadDemoScenarioForIssue({ issueKey: rawIssueKey, accountId = null }) {
    const issueKey = normalizeIssueKey(rawIssueKey);
    if (!isValidIssueKey(issueKey)) {
      return errorResponse('SCHEMA_VALIDATION_ERROR', 'Valid issueKey is required.');
    }

    const scenario = buildDemoScenario(issueKey, {
      actor: accountId || 'demo-scenario',
    });

    const itemIds = scenario.contract.items
      .filter((item) => item.enabled !== false)
      .map((item) => item.id);
    const runId = scenario.auditReport.auditId;
    const nowIso = scenario.auditReport.auditedAt;

    await Promise.all([
      kvsStore.setContract(issueKey, scenario.contract),
      kvsStore.setStagedDiff(issueKey, scenario.stagedDiff),
      kvsStore.setAuditMeta(issueKey, runId, {
        auditId: runId,
        issueKey,
        origin: 'sample',
        contractVersion: scenario.contract.version,
        diffStagedAt: scenario.stagedDiff.stagedAt,
        itemIds,
        startedAt: nowIso,
        updatedAt: nowIso,
        summary: scenario.auditReport.summary,
      }),
      ...scenario.proposedVerdicts.map((sub) =>
        kvsStore.setAuditItem(issueKey, runId, sub.itemId, {
          ...sub,
          submittedAt: nowIso,
        })
      ),
    ]);
    await Promise.all([
      kvsStore.setActiveRun(issueKey, 'sample', {
        runId,
        contractVersion: scenario.contract.version,
        diffStagedAt: scenario.stagedDiff.stagedAt,
        startedAt: nowIso,
      }),
      kvsStore.setLatestRun(issueKey, { runId, origin: 'sample', startedAt: nowIso }),
    ]);

    return {
      ok: true,
      issueKey,
      contract: scenario.contract,
      stagedDiff: scenario.stagedDiff,
      auditReport: scenario.auditReport,
    };
  }

  async function submitHumanSignOff({
    issueKey: rawIssueKey,
    decision,
    note = '',
    accountId,
  }) {
    const issueKey = normalizeIssueKey(rawIssueKey);
    if (!isValidIssueKey(issueKey)) {
      return errorResponse('SCHEMA_VALIDATION_ERROR', 'Valid issueKey is required.');
    }
    if (typeof accountId !== 'string' || !accountId.trim()) {
      return errorResponse(
        'UNAUTHORIZED',
        'Authenticated Forge accountId is required for Human Sign-Off.'
      );
    }
    if (decision !== 'approved' && decision !== 'changes_requested') {
      return errorResponse(
        'SCHEMA_VALIDATION_ERROR',
        'decision must be "approved" or "changes_requested".'
      );
    }

    const [contract, stagedDiff] = await Promise.all([
      kvsStore.getContract(issueKey),
      kvsStore.getStagedDiff(issueKey),
    ]);

    if (!contract || !stagedDiff) {
      return errorResponse(
        'MISSING_PREREQUISITE',
        'An active Spec Contract and Staged Diff are required before Human Sign-Off.'
      );
    }

    const auditReport = await assembleLatestAuditReport(issueKey, contract, stagedDiff);
    const staleStatus = detectStaleState({ contract, stagedDiff, auditReport, signOff: null });

    const validation = validateSignOffSubmission({
      decision,
      note,
      auditReport,
      staleStatus,
    });
    if (!validation.ok) {
      return validation;
    }

    const myselfRes = await jiraClient.fetchCurrentJiraUser();
    const signedOffByDisplayName = myselfRes.ok ? myselfRes.data?.displayName ?? null : null;
    const signedOffAt = new Date().toISOString();

    const verificationReceipt = buildVerificationReceipt({
      contract,
      stagedDiff,
      auditReport,
      signOff: {
        decision: validation.decision,
        signedOffBy: accountId.trim(),
        signedOffByDisplayName,
        signedOffAt,
        jiraCommentId: null,
      },
    });

    const signOffDraft = {
      issueKey,
      decision: validation.decision,
      note: validation.note,
      signedOffBy: accountId.trim(),
      signedOffByDisplayName,
      signedOffAt,
      auditId: auditReport.auditId,
      auditOrigin: auditReport.origin,
      contractVersion: auditReport.contractVersion,
      diffStagedAt: auditReport.diffStagedAt,
      jiraCommentId: null,
      unresolvedWarningsAtSignOff: validation.unresolvedWarningsAtSignOff,
      verificationReceipt,
    };

    const formatted = formatJiraTraceabilityComment({
      issueKey,
      signOff: signOffDraft,
      contract,
      stagedDiff,
      auditReport,
    });

    const commentRes = await jiraClient.postJiraIssueComment(issueKey, formatted.adf);
    if (!commentRes.ok || !commentRes.data?.id) {
      return errorResponse(
        'JIRA_COMMENT_ERROR',
        commentRes.message || `Failed to post traceability comment on ${issueKey}.`
      );
    }

    const jiraCommentId = String(commentRes.data.id);
    const finalizedReceipt = {
      ...verificationReceipt,
      signOff: {
        ...verificationReceipt.signOff,
        jiraCommentId,
      },
    };

    const signOffRecord = {
      ...signOffDraft,
      jiraCommentId,
      verificationReceipt: finalizedReceipt,
    };

    await kvsStore.setSignOff(issueKey, signOffRecord);

    return {
      ok: true,
      signOff: signOffRecord,
      commentText: formatted.text,
    };
  }

  async function getIssuePanelState({ issueKey: rawIssueKey, cloudId = null, autoBuild = false }) {
    const issueKey = normalizeIssueKey(rawIssueKey);
    if (!isValidIssueKey(issueKey)) {
      return errorResponse('SCHEMA_VALIDATION_ERROR', 'Valid issueKey is required.');
    }

    let [contract, stagedDiff, signOff, bitbucketRepos, bitbucketActivity] = await Promise.all([
      kvsStore.getContract(issueKey),
      kvsStore.getStagedDiff(issueKey),
      kvsStore.getSignOff(issueKey),
      typeof kvsStore.getBitbucketRepos === 'function' ? kvsStore.getBitbucketRepos() : Promise.resolve([]),
      typeof kvsStore.getBitbucketActivity === 'function' ? kvsStore.getBitbucketActivity(issueKey) : Promise.resolve(null),
    ]);

    let confluenceBanner = null;
    let confluenceAvailable = true;

    if (!contract && autoBuild) {
      const built = await buildOrRefreshContract({ issueKey, cloudId });
      if (built.ok) {
        contract = built.contract;
        confluenceAvailable = built.confluenceAvailable;
        confluenceBanner = built.confluenceBanner;
      } else {
        confluenceBanner = built.error?.message || 'Unable to auto-build contract from Jira.';
      }
    } else if (contract) {
      const diag = resolveContractConfluenceDiagnostics(contract);
      confluenceAvailable = diag.confluenceAvailable;
      confluenceBanner = diag.confluenceBanner;
    }

    const auditReport = await assembleLatestAuditReport(issueKey, contract, stagedDiff);
    const agentPreview = stagedDiff ? formatAgentStagedDiff(stagedDiff) : null;
    const staleStatus = detectStaleState({
      contract,
      stagedDiff,
      auditReport,
      signOff,
    });
    const verificationReceipt =
      contract && stagedDiff && auditReport && !staleStatus.auditStale
        ? buildVerificationReceipt({ contract, stagedDiff, auditReport, signOff })
        : null;

    return {
      ok: true,
      issueKey,
      timestamp: new Date().toISOString(),
      contract,
      stagedDiff,
      agentPreview,
      auditReport,
      signOff,
      staleStatus,
      verificationReceipt,
      confluenceAvailable,
      confluenceBanner,
      bitbucketRepos: Array.isArray(bitbucketRepos)
        ? bitbucketRepos
            .filter((repo) => repo && typeof repo === 'object')
            .map((repo) => ({
              workspaceUuid: repo.workspaceUuid,
              workspaceSlug: repo.workspaceSlug ?? null,
              repositoryUuid: repo.repositoryUuid,
              repositorySlug: repo.repositorySlug,
              displayName: repo.displayName,
              url: repo.url ?? null,
              status: repo.status,
              connectedAt: repo.connectedAt,
              connectedBy: repo.connectedBy ?? null,
              secretConfigured: Boolean(repo.secretConfigured),
              secretUpdatedAt: repo.secretUpdatedAt ?? null,
            }))
        : [],
      bitbucketActivity: bitbucketActivity ?? null,
    };
  }

  return {
    buildOrRefreshContract,
    getOrBuildContract,
    saveEditedContract,
    stageDiffForIssue,
    getStagedDiffForAgent,
    startAuditRun,
    submitAuditBatch,
    loadDemoScenarioForIssue,
    submitHumanSignOff,
    getIssuePanelState,
  };
}

const defaultService = createAuditService();

export const buildOrRefreshContract = defaultService.buildOrRefreshContract;
export const getOrBuildContract = defaultService.getOrBuildContract;
export const saveEditedContract = defaultService.saveEditedContract;
export const stageDiffForIssue = defaultService.stageDiffForIssue;
export const getStagedDiffForAgent = defaultService.getStagedDiffForAgent;
export const startAuditRun = defaultService.startAuditRun;
export const submitAuditBatch = defaultService.submitAuditBatch;
export const loadDemoScenarioForIssue = defaultService.loadDemoScenarioForIssue;
export const submitHumanSignOff = defaultService.submitHumanSignOff;
export const getIssuePanelState = defaultService.getIssuePanelState;
