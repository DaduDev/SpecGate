import api, { route } from '@forge/api';
import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';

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
  const issueKey = typeof rawIssueKey === 'string' ? rawIssueKey.trim().toUpperCase() : 'UNKNOWN';
  const [savedAudit, stagedDiff] = issueKey && issueKey !== 'UNKNOWN'
    ? await Promise.all([
        kvs.get(`spike12-audit:${issueKey}`),
        kvs.get(`spike13-diff:${issueKey}`),
      ])
    : [null, null];

  return {
    ok: true,
    spike: '1.4',
    issueKey,
    timestamp: new Date().toISOString(),
    savedAudit: savedAudit ?? null,
    stagedDiff: stagedDiff ?? null,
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

resolver.define('clearSpikeAudit', async (req) => {
  const rawIssueKey = req?.context?.extension?.issue?.key ?? '';
  const issueKey = typeof rawIssueKey === 'string' ? rawIssueKey.trim().toUpperCase() : '';
  if (issueKey) {
    await kvs.delete(`spike12-audit:${issueKey}`);
  }
  return {
    ok: true,
    spike: '1.2',
    issueKey: issueKey || 'UNKNOWN',
    clearedAt: new Date().toISOString(),
  };
});

export const handler = resolver.getDefinitions();
