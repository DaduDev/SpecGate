import api, { route } from '@forge/api';
import Resolver from '@forge/resolver';
import { kvs, WhereConditions } from '@forge/kvs';

import { kvsKeys, normalizeIssueKey } from '../core/kvsGuard.mjs';
import {
  createFreshAuditRun,
  loadSpikePanelState,
  seedSpikeScenario,
  spikeConfigKey,
} from '../spikeStore.js';

const resolver = new Resolver();

function extractConfluencePageIds(remoteLinks) {
  const pageIds = [];
  const seen = new Set();

  for (const link of Array.isArray(remoteLinks) ? remoteLinks : []) {
    const candidates = [
      typeof link?.globalId === 'string' ? link.globalId : '',
      typeof link?.object?.url === 'string' ? link.object.url : '',
    ];

    for (const raw of candidates) {
      if (!raw) {
        continue;
      }
      const queryMatch = raw.match(/(?:^|[?&])pageId=(\d+)/i);
      const pathMatch = raw.match(/\/pages\/(\d+)(?:[/?#]|$)/i);
      const matchedId = queryMatch?.[1] || pathMatch?.[1] || null;
      if (matchedId && !seen.has(matchedId)) {
        seen.add(matchedId);
        pageIds.push(matchedId);
      }
    }
  }

  return pageIds;
}

async function fetchProductJson(label, requestFn) {
  try {
    const res = await requestFn();
    if (!res.ok) {
      let bodyPreview = '';
      let errorCode = null;
      try {
        bodyPreview = (await res.text()).slice(0, 300);
        const parsed = JSON.parse(bodyPreview);
        errorCode = parsed?.code ?? parsed?.errorCode ?? parsed?.errorMessages?.[0] ?? null;
      } catch {
        errorCode = null;
      }
      const failure = {
        ok: false,
        status: res.status,
        statusText: res.statusText || '',
        errorCode,
        message: bodyPreview || `${res.status} ${res.statusText || 'HTTP error'}`.trim(),
      };
      console.log(`[Spike 1.4] ${label} non-OK`, failure);
      return failure;
    }

    const data = await res.json();
    return {
      ok: true,
      status: res.status,
      data,
    };
  } catch (err) {
    const failure = {
      ok: false,
      status: err?.status ?? err?.statusCode ?? null,
      statusText: '',
      errorCode: err?.code ?? err?.name ?? 'REQUEST_ERROR',
      message: err?.message ?? String(err),
    };
    console.log(`[Spike 1.4] ${label} threw`, failure);
    return failure;
  }
}

function summarizeFailureReason(cqlResult, pageResult) {
  const target = !cqlResult.ok ? cqlResult : pageResult;
  if (!target) {
    return 'Confluence request failed';
  }
  const statusPart = target.status !== null && target.status !== undefined ? `HTTP ${target.status}` : 'Error';
  const codePart = target.errorCode ? ` (${target.errorCode})` : '';
  const msgPart = target.message ? `: ${String(target.message).slice(0, 140)}` : '';
  return `${statusPart}${codePart}${msgPart}`;
}

resolver.define('getSpikeStatus', async (req) => {
  const rawIssueKey = req?.context?.extension?.issue?.key ?? 'unknown';
  const issueKey = normalizeIssueKey(rawIssueKey) || 'UNKNOWN';
  return loadSpikePanelState(issueKey);
});

resolver.define('seedSpike19', async (req) => {
  const rawIssueKey = req?.context?.extension?.issue?.key ?? '';
  const issueKey = normalizeIssueKey(rawIssueKey);
  if (!issueKey) {
    return { ok: false, error: 'Missing Jira issueKey in resolver context' };
  }
  const result = await seedSpikeScenario(issueKey, '1.9');
  console.log('[Spike 1.9] seeded', {
    spikeMode: result.spikeMode,
    issueKey: result.issueKey,
    runId: result.runId,
    contractItemCount: result.contractItemCount,
    storedDiffBytes: result.storedDiffBytes,
    agentTruncated: result.agentTruncated,
    timestampIso: result.seededAt,
  });
  return result;
});

resolver.define('seedSpike110', async (req) => {
  const rawIssueKey = req?.context?.extension?.issue?.key ?? '';
  const issueKey = normalizeIssueKey(rawIssueKey);
  if (!issueKey) {
    return { ok: false, error: 'Missing Jira issueKey in resolver context' };
  }
  const result = await seedSpikeScenario(issueKey, '1.10');
  console.log('[Spike 1.10] seeded', {
    spikeMode: result.spikeMode,
    issueKey: result.issueKey,
    runId: result.runId,
    contractItemCount: result.contractItemCount,
    storedDiffBytes: result.storedDiffBytes,
    originalDiffBytes: result.originalDiffBytes,
    strippedFiles: result.strippedFiles,
    agentPreviewBytes: result.agentPreviewBytes,
    agentTruncated: result.agentTruncated,
    omittedFilesCount: result.omittedFilesCount,
    omittedTargetItemMap: result.omittedTargetItemMap,
    timestampIso: result.seededAt,
  });
  return result;
});

resolver.define('startNewSpikeRun', async (req) => {
  const rawIssueKey = req?.context?.extension?.issue?.key ?? '';
  const issueKey = normalizeIssueKey(rawIssueKey);
  if (!issueKey) {
    return { ok: false, error: 'Missing Jira issueKey in resolver context' };
  }
  const [contract, stagedDiff, spikeConfig] = await Promise.all([
    kvs.get(kvsKeys.contract(issueKey)),
    kvs.get(kvsKeys.diff(issueKey)),
    kvs.get(spikeConfigKey(issueKey)),
  ]);
  if (!contract || !stagedDiff) {
    return {
      ok: false,
      error: 'Seed Spike 1.9 or Spike 1.10 first before starting a new audit run.',
    };
  }
  const spikeMode = spikeConfig?.spikeMode || 'none';
  const created = await createFreshAuditRun({
    issueKey,
    origin: 'rovo',
    contract,
    stagedDiff,
    spikeMode,
  });
  console.log(spikeMode === '1.10' ? '[Spike 1.10] run_reset' : '[Spike 1.9] run_reset', {
    spikeMode,
    issueKey,
    runId: created.runId,
    itemCount: created.meta.itemIds.length,
    timestampIso: created.meta.startedAt,
  });
  return {
    ok: true,
    spikeMode,
    issueKey,
    runId: created.runId,
  };
});

resolver.define('runConfluenceProbe', async (req) => {
  const rawIssueKey = req?.context?.extension?.issue?.key ?? '';
  const issueKey = typeof rawIssueKey === 'string' ? rawIssueKey.trim().toUpperCase() : '';
  if (!issueKey) {
    return {
      ok: false,
      spike: '1.4',
      confluenceAvailable: false,
      jiraOnlyFallback: true,
      reason: 'Missing Jira issueKey in resolver context',
    };
  }

  const remoteLinksRes = await fetchProductJson(
    `jira-remotelink(${issueKey})`,
    () => api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/remotelink`)
  );
  const remoteLinks = remoteLinksRes.ok && Array.isArray(remoteLinksRes.data)
    ? remoteLinksRes.data
    : [];
  const extractedPageIds = extractConfluencePageIds(remoteLinks);

  const cqlQuery = 'type=page';
  const cqlRes = await fetchProductJson(
    'confluence-cql',
    () => api.asUser().requestConfluence(route`/wiki/rest/api/search?cql=${cqlQuery}&limit=3`)
  );

  const cqlResults = cqlRes.ok && Array.isArray(cqlRes.data?.results) ? cqlRes.data.results : [];
  const cqlHitCount = cqlRes.ok ? cqlResults.length : 0;
  const cqlFirstPageId = cqlResults
    .map((entry) => entry?.content?.id ?? entry?.id ?? null)
    .find((id) => typeof id === 'string' || typeof id === 'number');

  const targetPageId = extractedPageIds[0] ?? (cqlFirstPageId ? String(cqlFirstPageId) : null);
  const pageSource = extractedPageIds.length > 0
    ? 'remotelink'
    : targetPageId
      ? 'cql_first_hit'
      : 'none';

  let pageProbe = null;
  if (targetPageId) {
    const pageRes = await fetchProductJson(
      `confluence-page-v2(${targetPageId})`,
      () => api.asUser().requestConfluence(route`/wiki/api/v2/pages/${targetPageId}?body-format=storage`)
    );
    const storageValue = pageRes.ok ? pageRes.data?.body?.storage?.value : null;
    pageProbe = pageRes.ok
      ? {
          ok: true,
          pageId: String(targetPageId),
          source: pageSource,
          status: pageRes.status,
          title: pageRes.data?.title ?? null,
          storageFormatLength: typeof storageValue === 'string' ? storageValue.length : 0,
        }
      : {
          ok: false,
          pageId: String(targetPageId),
          source: pageSource,
          status: pageRes.status ?? null,
          errorCode: pageRes.errorCode ?? null,
          message: pageRes.message ?? 'Failed to fetch page storage body',
        };
  }

  const pageAuthOrConnectFailed = pageProbe !== null
    && !pageProbe.ok
    && (pageProbe.status === 401 || pageProbe.status === 403 || pageProbe.status === null);
  const confluenceBlocked = !cqlRes.ok || pageAuthOrConnectFailed;
  const confluenceAvailable = !confluenceBlocked;
  const reason = confluenceAvailable
    ? null
    : summarizeFailureReason(cqlRes, pageProbe);

  const result = {
    ok: true,
    spike: '1.4',
    issueKey,
    testedAt: new Date().toISOString(),
    confluenceAvailable,
    jiraOnlyFallback: !confluenceAvailable,
    reason,
    remoteLinkStatus: remoteLinksRes.status ?? null,
    remoteLinkCount: remoteLinks.length,
    extractedPageIds,
    cqlProbe: cqlRes.ok
      ? {
          ok: true,
          status: cqlRes.status,
          cqlHitCount,
          sampleTitles: cqlResults.slice(0, 3).map((r) => r?.title ?? r?.content?.title ?? 'Untitled'),
        }
      : {
          ok: false,
          status: cqlRes.status ?? null,
          cqlHitCount: 0,
          errorCode: cqlRes.errorCode ?? null,
          message: cqlRes.message ?? 'CQL search failed',
        },
    pageProbe,
  };

  console.log('[Spike 1.4] Probe summary', {
    issueKey,
    confluenceAvailable: result.confluenceAvailable,
    jiraOnlyFallback: result.jiraOnlyFallback,
    reason: result.reason,
    remoteLinkStatus: result.remoteLinkStatus,
    remoteLinkCount: result.remoteLinkCount,
    extractedPageIds: result.extractedPageIds,
    cqlStatus: result.cqlProbe.status,
    cqlHitCount: result.cqlProbe.cqlHitCount,
    cqlErrorCode: result.cqlProbe.errorCode ?? null,
    pageId: result.pageProbe?.pageId ?? null,
    pageSource: result.pageProbe?.source ?? 'none',
    pageStatus: result.pageProbe?.status ?? null,
    storageFormatLength: result.pageProbe?.storageFormatLength ?? null,
    pageErrorCode: result.pageProbe?.errorCode ?? null,
  });

  return result;
});

const TWG_ECHO_QUERY = `
  query specgate_twgEcho {
    echo(myString: "SpecGate TWG Probe")
  }
`;

const TWG_CURATED_QUERY_NAME = 'jiraWorkItemHierarchy';
const TWG_JIRA_HIERARCHY_QUERY = `
  query specgate_jiraHierarchy($workItemAri: ID!) {
    jiraWorkItemHierarchy(
      id: $workItemAri
      kinds: [PARENT, CHILD, BLOCKS, BLOCKED_BY, LINKED]
      first: 10
    ) {
      edges {
        node {
          __typename
          ... on JiraWorkItem {
            id
            key
            summary
            webUrl
          }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

function extractCloudId(reqContext) {
  if (typeof reqContext?.cloudId === 'string' && reqContext.cloudId.trim()) {
    return reqContext.cloudId.trim();
  }
  const installContext = typeof reqContext?.installContext === 'string' ? reqContext.installContext : '';
  const match = installContext.match(/\/([0-9a-f-]{8,})$/i);
  return match ? match[1] : null;
}

async function runTwgQuery(label, query, variables) {
  try {
    const res = await api.asUser().requestTeamworkGraph(query, variables);
    const rawText = await res.text();
    let parsed = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch {
      parsed = null;
    }
    const errors = Array.isArray(parsed?.errors) ? parsed.errors : [];
    const ok = res.ok && errors.length === 0 && parsed?.data != null;
    if (!ok) {
      console.log(`[Spike 1.5] ${label} non-OK or GraphQL errors`, {
        status: res.status,
        statusText: res.statusText || '',
        errors,
        bodyPreview: parsed ? null : rawText.slice(0, 300),
      });
    }
    return {
      ok,
      status: res.status,
      data: parsed?.data ?? null,
      errors,
      message: !res.ok && !errors.length
        ? (rawText.slice(0, 200) || `HTTP ${res.status}`)
        : null,
    };
  } catch (err) {
    const errorEntry = {
      message: err?.message ?? String(err),
      code: err?.code ?? err?.name ?? 'TWG_REQUEST_ERROR',
      status: err?.status ?? err?.statusCode ?? null,
    };
    console.log(`[Spike 1.5] ${label} threw`, errorEntry);
    return {
      ok: false,
      status: errorEntry.status,
      data: null,
      errors: [errorEntry],
      message: errorEntry.message,
    };
  }
}

resolver.define('runTwgProbe', async (req) => {
  const rawIssueKey = req?.context?.extension?.issue?.key ?? '';
  const issueKey = typeof rawIssueKey === 'string' ? rawIssueKey.trim().toUpperCase() : '';
  if (!issueKey) {
    return {
      ok: false,
      spike: '1.5',
      twgAvailable: false,
      fallbackLocked: true,
      curatedQueryName: TWG_CURATED_QUERY_NAME,
      echoOk: false,
      nodeCount: 0,
      errors: [{ message: 'Missing Jira issueKey in resolver context' }],
    };
  }

  const echoRes = await runTwgQuery('twg-echo', TWG_ECHO_QUERY);
  const echoOk = Boolean(echoRes.ok && echoRes.data?.echo === 'SpecGate TWG Probe');

  const issueRes = await fetchProductJson(
    `jira-issue-id(${issueKey})`,
    () => api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary`)
  );
  const issueId = issueRes.ok && issueRes.data?.id ? String(issueRes.data.id) : null;
  const cloudId = extractCloudId(req?.context);
  const workItemAri = issueId
    ? (cloudId ? `ari:cloud:jira:${cloudId}:issue/${issueId}` : `ari:cloud:jira::issue/${issueId}`)
    : null;

  let curatedRes = {
    ok: false,
    status: null,
    data: null,
    errors: [{ message: 'Skipped curated query: Jira issue id unavailable' }],
  };
  if (workItemAri) {
    curatedRes = await runTwgQuery(
      TWG_CURATED_QUERY_NAME,
      TWG_JIRA_HIERARCHY_QUERY,
      { workItemAri }
    );
  }

  const edges = Array.isArray(curatedRes.data?.[TWG_CURATED_QUERY_NAME]?.edges)
    ? curatedRes.data[TWG_CURATED_QUERY_NAME].edges
    : [];
  const nodes = edges
    .map((edge) => edge?.node)
    .filter(Boolean)
    .map((node) => ({
      type: node.__typename ?? 'Unknown',
      id: node.id ?? null,
      key: node.key ?? null,
      title: node.summary ?? null,
      webUrl: node.webUrl ?? null,
    }));

  const combinedErrors = [
    ...echoRes.errors.map((e) => ({ step: 'echo', ...e })),
    ...(issueRes.ok ? [] : [{ step: 'jiraIssueId', status: issueRes.status, message: issueRes.message }]),
    ...curatedRes.errors.map((e) => ({ step: TWG_CURATED_QUERY_NAME, ...e })),
  ];

  const twgAvailable = echoOk && curatedRes.ok;
  const fallbackLocked = !twgAvailable || nodes.length === 0;

  const result = {
    ok: true,
    spike: '1.5',
    issueKey,
    issueId,
    cloudId,
    workItemAri,
    testedAt: new Date().toISOString(),
    echoOk,
    echoStatus: echoRes.status,
    curatedQueryName: TWG_CURATED_QUERY_NAME,
    curatedStatus: curatedRes.status,
    curatedOk: curatedRes.ok,
    nodeCount: nodes.length,
    nodes,
    twgAvailable,
    fallbackLocked,
    errors: combinedErrors,
  };

  console.log('[Spike 1.5] TWG probe summary', {
    issueKey,
    issueId,
    cloudId,
    workItemAri,
    status: curatedRes.status ?? echoRes.status,
    echoStatus: echoRes.status,
    echoOk,
    curatedQueryName: TWG_CURATED_QUERY_NAME,
    curatedStatus: curatedRes.status,
    curatedOk: curatedRes.ok,
    nodeCount: nodes.length,
    twgAvailable,
    fallbackLocked,
    errors: combinedErrors,
  });

  return result;
});

const KVS_KEY_REGEX = /^(?!\s+$)[a-zA-Z0-9:._\s-#]+$/;
const KVS_MAX_KEY_LENGTH = 500;
const KVS_SAFE_GUARD_BYTES = 204800; // 200 KiB pre-write guard under Forge's 240 KiB MAX_SIZE wall
const KVS_TARGET_BYTES = 184320; // 180 KiB target diff storage cap

function assertValidKvsWrite(key, value, maxBytes = KVS_SAFE_GUARD_BYTES) {
  if (typeof key !== 'string' || key.length < 1 || key.length > KVS_MAX_KEY_LENGTH || !KVS_KEY_REGEX.test(key)) {
    const err = new Error(`Invalid KVS key: ${String(key)}`);
    err.code = 'INVALID_KVS_KEY';
    throw err;
  }

  const serialized = JSON.stringify(value);
  const utf8Bytes = Buffer.byteLength(serialized, 'utf8');
  if (utf8Bytes > maxBytes) {
    const err = new Error(`KVS payload size ${utf8Bytes} UTF-8 bytes exceeds guard limit ${maxBytes}`);
    err.code = 'KVS_PAYLOAD_TOO_LARGE';
    err.utf8Bytes = utf8Bytes;
    err.maxBytes = maxBytes;
    throw err;
  }

  return {
    utf8Bytes,
    charLength: serialized.length,
  };
}

async function safeKvsSet(key, value, maxBytes = KVS_SAFE_GUARD_BYTES) {
  const sizes = assertValidKvsWrite(key, value, maxBytes);
  await kvs.set(key, value);
  return sizes;
}

function buildUtf8ProbePayload(issueKey, targetBytes) {
  const unit = 'SpecGate Δ✓ UTF-8 margin check 日本語 — ';
  const chunkText = unit.repeat(20);
  const payload = {
    spike: '1.6',
    issueKey,
    marker: `probe-${issueKey}-${Date.now()}`,
    chunkCount: 0,
    chunks: [],
  };

  while (true) {
    const candidate = `${payload.chunks.length}:${chunkText}`;
    payload.chunks.push(candidate);
    payload.chunkCount = payload.chunks.length;
    const bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
    if (bytes > targetBytes) {
      payload.chunks.pop();
      payload.chunkCount = payload.chunks.length;
      break;
    }
  }

  return payload;
}

resolver.define('runKvsProbe', async (req) => {
  const rawIssueKey = req?.context?.extension?.issue?.key ?? '';
  const issueKey = typeof rawIssueKey === 'string' ? rawIssueKey.trim().toUpperCase() : '';
  if (!issueKey) {
    return {
      ok: false,
      spike: '1.6',
      error: 'Missing Jira issueKey in resolver context',
    };
  }

  const testKey = `spike16:margin:${issueKey}`;
  const oversizeKey = `spike16:oversize:${issueKey}`;
  let writtenUtf8Bytes = 0;
  let writtenCharLength = 0;
  let readBackMatches = false;
  let prefixQueryMatched = false;
  let prefixQueryCount = 0;
  let oversizeGuardBlocked = false;
  let oversizeAttemptedBytes = 0;
  let oversizeErrorCode = null;
  let cleanedUp = false;
  let probeError = null;

  try {
    const testPayload = buildUtf8ProbePayload(issueKey, KVS_TARGET_BYTES - 1024);
    const writeSizes = await safeKvsSet(testKey, testPayload, KVS_TARGET_BYTES);
    writtenUtf8Bytes = writeSizes.utf8Bytes;
    writtenCharLength = writeSizes.charLength;

    const readBack = await kvs.get(testKey);
    const readBackSerialized = readBack ? JSON.stringify(readBack) : '';
    const readBackBytes = readBackSerialized ? Buffer.byteLength(readBackSerialized, 'utf8') : 0;
    readBackMatches = Boolean(
      readBack
      && readBack.marker === testPayload.marker
      && readBack.chunkCount === testPayload.chunkCount
      && readBackBytes === writtenUtf8Bytes
    );

    const prefixResult = await kvs
      .query()
      .where('key', WhereConditions.beginsWith('spike16:'))
      .limit(10)
      .getMany();
    const matchedRows = Array.isArray(prefixResult?.results) ? prefixResult.results : [];
    prefixQueryCount = matchedRows.length;
    prefixQueryMatched = matchedRows.some((entry) => entry?.key === testKey);

    const oversizePayload = buildUtf8ProbePayload(issueKey, KVS_SAFE_GUARD_BYTES + 8192);
    oversizeAttemptedBytes = Buffer.byteLength(JSON.stringify(oversizePayload), 'utf8');
    try {
      await safeKvsSet(oversizeKey, oversizePayload, KVS_SAFE_GUARD_BYTES);
    } catch (guardErr) {
      oversizeGuardBlocked = guardErr?.code === 'KVS_PAYLOAD_TOO_LARGE';
      oversizeErrorCode = guardErr?.code ?? 'UNKNOWN_ERROR';
    }
  } catch (err) {
    probeError = err?.message ?? String(err);
    console.log('[Spike 1.6] KVS probe failed', {
      issueKey,
      testKey,
      message: probeError,
      code: err?.code ?? err?.name ?? null,
    });
  } finally {
    try {
      await kvs.delete(testKey);
      const afterDelete = await kvs.get(testKey);
      cleanedUp = afterDelete === undefined;
    } catch (cleanupErr) {
      console.log('[Spike 1.6] KVS cleanup failed', {
        testKey,
        message: cleanupErr?.message ?? String(cleanupErr),
      });
    }
  }

  const summary = {
    ok: !probeError && readBackMatches && oversizeGuardBlocked && cleanedUp,
    spike: '1.6',
    issueKey,
    testKey,
    keyValid: KVS_KEY_REGEX.test(testKey) && testKey.length <= KVS_MAX_KEY_LENGTH,
    writtenUtf8Bytes,
    writtenCharLength,
    multiByteDeltaBytes: writtenUtf8Bytes - writtenCharLength,
    readBackMatches,
    prefixQueryMatched,
    prefixQueryCount,
    oversizeAttemptedBytes,
    oversizeGuardBlocked,
    oversizeErrorCode,
    cleanedUp,
    error: probeError,
    testedAt: new Date().toISOString(),
  };

  console.log('[Spike 1.6] KVS probe summary', summary);
  return summary;
});

resolver.define('runCommentMyselfProbe', async (req) => {
  const rawIssueKey = req?.context?.extension?.issue?.key ?? '';
  const issueKey = typeof rawIssueKey === 'string' ? rawIssueKey.trim().toUpperCase() : '';
  const contextAccountId = req?.context?.accountId ?? null;

  if (!issueKey) {
    return {
      ok: false,
      spike: '1.7',
      error: 'Missing Jira issueKey in resolver context',
    };
  }

  const myselfRes = await fetchProductJson(
    'jira-myself',
    () => api.asUser().requestJira(route`/rest/api/3/myself`, {
      headers: {
        Accept: 'application/json',
      },
    })
  );

  const accountId = myselfRes.ok ? (myselfRes.data?.accountId ?? contextAccountId ?? null) : contextAccountId;
  const displayName = myselfRes.ok ? (myselfRes.data?.displayName ?? null) : null;

  console.log('[Spike 1.7] /rest/api/3/myself result', {
    issueKey,
    status: myselfRes.status ?? null,
    ok: myselfRes.ok,
    accountId,
    displayName,
    errorCode: myselfRes.errorCode ?? null,
  });

  const testedAt = new Date().toISOString();
  const adfPayload = {
    body: {
      version: 1,
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: `[SpecGate Spike 1.7 Probe] ADF comment write-back & /myself check for ${displayName || accountId || 'unknown'} at ${testedAt}.`,
            },
          ],
        },
      ],
    },
  };

  const commentRes = await fetchProductJson(
    `jira-comment(${issueKey})`,
    () => api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(adfPayload),
    })
  );

  const commentId = commentRes.ok && commentRes.data?.id ? String(commentRes.data.id) : null;

  console.log('[Spike 1.7] POST /rest/api/3/issue/{key}/comment result', {
    issueKey,
    status: commentRes.status ?? null,
    ok: commentRes.ok,
    commentId,
    errorCode: commentRes.errorCode ?? null,
  });

  const ok = Boolean(myselfRes.ok && commentRes.ok && commentId);

  return {
    ok,
    spike: '1.7',
    issueKey,
    testedAt,
    myself: {
      ok: myselfRes.ok,
      status: myselfRes.status ?? null,
      accountId,
      displayName,
      error: myselfRes.ok ? null : (myselfRes.message ?? 'Failed to fetch /rest/api/3/myself'),
    },
    comment: {
      ok: commentRes.ok,
      status: commentRes.status ?? null,
      commentId,
      error: commentRes.ok ? null : (commentRes.message ?? 'Failed to post ADF comment'),
    },
  };
});

resolver.define('clearSpikeAudit', async (req) => {
  const rawIssueKey = req?.context?.extension?.issue?.key ?? '';
  const issueKey = normalizeIssueKey(rawIssueKey);
  if (issueKey) {
    const [contract, stagedDiff, spikeConfig] = await Promise.all([
      kvs.get(kvsKeys.contract(issueKey)),
      kvs.get(kvsKeys.diff(issueKey)),
      kvs.get(spikeConfigKey(issueKey)),
    ]);
    if (contract && stagedDiff) {
      const created = await createFreshAuditRun({
        issueKey,
        origin: 'rovo',
        contract,
        stagedDiff,
        spikeMode: spikeConfig?.spikeMode || 'none',
      });
      return {
        ok: true,
        issueKey,
        runId: created.runId,
        clearedAt: created.meta.startedAt,
      };
    }
  }
  return {
    ok: true,
    issueKey: issueKey || 'UNKNOWN',
    clearedAt: new Date().toISOString(),
  };
});

export const handler = resolver.getDefinitions();
