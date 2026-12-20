import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { kvsKeys, normalizeIssueKey } from '../../core/kvsGuard.mjs';
import { createAuditService } from '../services/auditService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, '../../core/__fixtures__');

function readFixtureJson(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8'));
}

function createMemoryKvsStore() {
  const map = new Map();
  return {
    map,
    async getContract(issueKey) {
      return map.get(kvsKeys.contract(issueKey)) ?? null;
    },
    async setContract(issueKey, value) {
      map.set(kvsKeys.contract(issueKey), structuredClone(value));
    },
    async getStagedDiff(issueKey) {
      return map.get(kvsKeys.diff(issueKey)) ?? null;
    },
    async setStagedDiff(issueKey, value) {
      map.set(kvsKeys.diff(issueKey), structuredClone(value));
    },
    async getActiveRun(issueKey, origin) {
      return map.get(kvsKeys.auditActive(issueKey, origin)) ?? null;
    },
    async setActiveRun(issueKey, origin, value) {
      map.set(kvsKeys.auditActive(issueKey, origin), structuredClone(value));
    },
    async getLatestRun(issueKey) {
      return map.get(kvsKeys.auditLatest(issueKey)) ?? null;
    },
    async setLatestRun(issueKey, value) {
      map.set(kvsKeys.auditLatest(issueKey), structuredClone(value));
    },
    async getAuditMeta(issueKey, runId) {
      return map.get(kvsKeys.auditMeta(issueKey, runId)) ?? null;
    },
    async setAuditMeta(issueKey, runId, value) {
      map.set(kvsKeys.auditMeta(issueKey, runId), structuredClone(value));
    },
    async setAuditItem(issueKey, runId, itemId, value) {
      map.set(kvsKeys.auditItem(issueKey, runId, itemId), structuredClone(value));
    },
    async batchGetAuditItems(rawIssueKey, runId, itemIds) {
      const issueKey = normalizeIssueKey(rawIssueKey);
      const out = new Map();
      for (const itemId of itemIds || []) {
        const val = map.get(kvsKeys.auditItem(issueKey, runId, itemId));
        if (val) {
          out.set(itemId, structuredClone(val));
        }
      }
      return out;
    },
    async getSignOff(issueKey) {
      return map.get(kvsKeys.signOff(issueKey)) ?? null;
    },
    async setSignOff(issueKey, value) {
      map.set(kvsKeys.signOff(issueKey), structuredClone(value));
    },
  };
}

test('P3-01: buildOrRefreshContract discovers TWG pages, falls back to CQL, and degrades gracefully on Jira-only 403/404', async () => {
  const jiraIssue = readFixtureJson('jira-issue.json');
  const remoteLinks = readFixtureJson('jira-remotelinks.json');
  const prdPage = readFixtureJson('confluence-prd.json');
  const adrPage = readFixtureJson('confluence-adr.json');

  // Case A: TWG returns an unlinked page -> discoveryMode === 'teamwork_graph'
  const kvsA = createMemoryKvsStore();
  const svcA = createAuditService({
    kvsStore: kvsA,
    jiraClient: {
      fetchJiraIssue: async () => ({ ok: true, data: jiraIssue }),
      fetchJiraRemoteLinks: async () => ({ ok: true, data: [remoteLinks[1]] }), // PRD explicit
    },
    confluenceClient: {
      fetchConfluencePageStorage: async (id) => ({
        ok: true,
        confluenceAvailable: true,
        page: id === '3047428' ? prdPage : adrPage,
      }),
      searchConfluencePagesFallback: async () => ({ ok: true, confluenceAvailable: true, pageIds: [] }),
    },
    twgClient: {
      discoverRelatedViaTeamworkGraph: async () => ({
        twgAvailable: true,
        fallbackLocked: false,
        pageIds: ['2883615'], // ADR discovered via TWG
        relatedIssueKeys: [],
      }),
    },
  });

  const resA = await svcA.buildOrRefreshContract({ issueKey: 'kan-4' });
  assert.equal(resA.ok, true);
  assert.equal(resA.contract.discoveryMode, 'teamwork_graph');
  assert.equal(resA.contract.items.length, 20);
  assert.equal(resA.contract.autoDisabledCount, 5);
  assert.equal(resA.confluenceAvailable, true);

  // Case B: TWG unavailable -> automatic CQL fallback -> discoveryMode === 'fallback_cql'
  const kvsB = createMemoryKvsStore();
  const svcB = createAuditService({
    kvsStore: kvsB,
    jiraClient: {
      fetchJiraIssue: async () => ({ ok: true, data: jiraIssue }),
      fetchJiraRemoteLinks: async () => ({ ok: true, data: [] }),
    },
    confluenceClient: {
      fetchConfluencePageStorage: async () => ({ ok: true, confluenceAvailable: true, page: adrPage }),
      searchConfluencePagesFallback: async () => ({
        ok: true,
        confluenceAvailable: true,
        pageIds: ['2883615'],
      }),
    },
    twgClient: {
      discoverRelatedViaTeamworkGraph: async () => ({
        twgAvailable: false,
        fallbackLocked: true,
        pageIds: [],
      }),
    },
  });

  const resB = await svcB.buildOrRefreshContract({ issueKey: 'KAN-4' });
  assert.equal(resB.ok, true);
  assert.equal(resB.contract.discoveryMode, 'fallback_cql');

  // Case C: Confluence returns HTTP 404 (Jira-only site) -> degrades cleanly without failing
  const kvsC = createMemoryKvsStore();
  const svcC = createAuditService({
    kvsStore: kvsC,
    jiraClient: {
      fetchJiraIssue: async () => ({ ok: true, data: jiraIssue }),
      fetchJiraRemoteLinks: async () => ({ ok: true, data: remoteLinks }),
    },
    confluenceClient: {
      fetchConfluencePageStorage: async () => ({
        ok: false,
        confluenceAvailable: false,
        status: 404,
        message: 'Confluence is not provisioned on this site.',
      }),
      searchConfluencePagesFallback: async () => ({
        ok: false,
        confluenceAvailable: false,
        status: 404,
        pageIds: [],
      }),
    },
    twgClient: {
      discoverRelatedViaTeamworkGraph: async () => ({ twgAvailable: false, pageIds: [] }),
    },
  });

  const resC = await svcC.buildOrRefreshContract({ issueKey: 'KAN-4' });
  assert.equal(resC.ok, true);
  assert.equal(resC.contract.discoveryMode, 'explicit_only');
  assert.equal(resC.confluenceAvailable, false);
  assert.equal(resC.jiraOnlyFallback, true);
  assert.ok(resC.confluenceBanner);
  assert.equal(resC.contract.items.length, 4);
});

test('P3-02: rejects missing prerequisites, runs parallel batches, resets runId on re-audit, and enforces origin', async () => {
  const kvsStore = createMemoryKvsStore();
  const svc = createAuditService({ kvsStore });

  // AC27: missing prerequisites rejected cleanly
  const missingRes = await svc.submitAuditBatch({
    rawPayload: JSON.stringify({
      issueKey: 'KAN-1',
      verdicts: [{ itemId: 'REQ-1', verdict: 'Drifted' }],
    }),
    origin: 'ide-self-audit',
  });
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.error.code, 'MISSING_PREREQUISITE');

  // Seed via loadDemoScenarioForIssue, then test fresh startAuditRun + parallel batches
  const demo = await svc.loadDemoScenarioForIssue({ issueKey: 'KAN-1', accountId: 'acct-1' });
  assert.equal(demo.ok, true);
  assert.equal(demo.auditReport.origin, 'sample');

  const freshRun = await svc.startAuditRun({ issueKey: 'KAN-1', origin: 'rovo' });
  assert.equal(freshRun.ok, true);
  assert.equal(freshRun.remainingItemIds.length, 5);

  const batch1 = JSON.stringify({
    issueKey: 'KAN-1',
    verdicts: [
      {
        itemId: 'REQ-1',
        verdict: 'Satisfied',
        filePath: 'src/auth/tokenService.js',
        snippet: 'const ACCESS_TOKEN_TTL_SECONDS = 900;',
      },
      {
        itemId: 'CON-1',
        verdict: 'Drifted',
      },
    ],
  });
  const batch2 = '```json\n' +
    JSON.stringify({
      issueKey: 'KAN-1',
      verdicts: [
        {
          itemId: 'REQ-2',
          verdict: 'Satisfied',
          filePath: 'src/auth/tokenValidator.js',
          snippet: "if (typeof token.exp !== 'number' || token.exp <= nowSeconds) {",
        },
        {
          itemId: 'EDGE-1',
          verdict: 'Conflict',
          filePath: 'src/auth/tokenService.js',
          snippet: "const normalizedSubject = typeof subject === 'string' && subject.trim() ? subject.trim() : 'anonymous';",
        },
        {
          itemId: 'OOS-1',
          verdict: 'Satisfied',
        },
      ],
    }) +
    '\n```';

  await Promise.all([
    svc.submitAuditBatch({ rawPayload: batch1, origin: 'rovo' }),
    svc.submitAuditBatch({ rawPayload: batch2, origin: 'rovo' }),
  ]);

  const state = await svc.getIssuePanelState({ issueKey: 'KAN-1' });
  assert.equal(state.ok, true);
  assert.equal(state.auditReport.origin, 'rovo');
  assert.deepEqual(state.auditReport.remainingItemIds, []);
  assert.equal(state.auditReport.submittedItemIds.length, 5);
});

test('P3-03: blocks sign-off without audit, enforces context accountId, posts Jira ADF comment, and flags stale state', async () => {
  const kvsStore = createMemoryKvsStore();
  let postedComments = 0;

  const svc = createAuditService({
    kvsStore,
    jiraClient: {
      fetchCurrentJiraUser: async () => ({ ok: true, data: { displayName: 'Shaik Dadapeer' } }),
      postJiraIssueComment: async () => {
        postedComments += 1;
        return { ok: true, data: { id: '10099' } };
      },
    },
  });

  // No audit yet -> sign-off blocked, 0 comments posted (AC22)
  await svc.saveEditedContract({
    issueKey: 'KAN-1',
    items: [{ id: 'REQ-1', category: 'requirement', title: 'T', description: 'D', sourceId: 'manual', enabled: true }],
  });
  await svc.stageDiffForIssue({
    issueKey: 'KAN-1',
    diffText: 'diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n+const tokenTtl = 900;\n',
    source: 'manual_paste',
  });

  const blockedSignOff = await svc.submitHumanSignOff({
    issueKey: 'KAN-1',
    decision: 'approved',
    accountId: '712020:real-caller',
  });
  assert.equal(blockedSignOff.ok, false);
  assert.equal(blockedSignOff.error.code, 'MISSING_PREREQUISITE');
  assert.equal(postedComments, 0);

  // Run demo scenario (creates verified sample audit) then sign off
  await svc.loadDemoScenarioForIssue({ issueKey: 'KAN-1', accountId: '712020:real-caller' });
  const signed = await svc.submitHumanSignOff({
    issueKey: 'KAN-1',
    decision: 'approved',
    note: 'Ship it',
    accountId: '712020:real-caller',
  });
  assert.equal(signed.ok, true);
  assert.equal(postedComments, 1);
  assert.equal(signed.signOff.signedOffBy, '712020:real-caller');
  assert.equal(signed.signOff.signedOffByDisplayName, 'Shaik Dadapeer');
  assert.equal(signed.signOff.jiraCommentId, '10099');

  // Re-stage newer diff -> stale audit + stale sign-off detected (AC23)
  await new Promise((resolve) => setTimeout(resolve, 10));
  await svc.stageDiffForIssue({
    issueKey: 'KAN-1',
    diffText: 'diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n+const tokenTtl = 1200;\n',
    source: 'mcp_ide',
  });
  const afterRestage = await svc.getIssuePanelState({ issueKey: 'KAN-1' });
  assert.equal(afterRestage.staleStatus.auditStale, true);
  assert.equal(afterRestage.staleStatus.signOffStale, true);

  // Attempting to sign off against a stale audit must be rejected with STALE_AUDIT (AC23)
  const staleSignOff = await svc.submitHumanSignOff({
    issueKey: 'KAN-1',
    decision: 'approved',
    note: 'Trying to approve stale audit.',
    accountId: '712020:real-caller',
  });
  assert.equal(staleSignOff.ok, false);
  assert.equal(staleSignOff.error.code, 'STALE_AUDIT');
  assert.equal(postedComments, 1);
});

test('P3-04: persists Jira-only Confluence warning across panel reload and never warns on available empty CQL', async () => {
  const jiraIssue = readFixtureJson('jira-issue.json');
  const remoteLinks = readFixtureJson('jira-remotelinks.json');

  const kvsUnavailable = createMemoryKvsStore();
  const svcUnavailable = createAuditService({
    kvsStore: kvsUnavailable,
    jiraClient: {
      fetchJiraIssue: async () => ({ ok: true, data: jiraIssue }),
      fetchJiraRemoteLinks: async () => ({ ok: true, data: remoteLinks }),
    },
    confluenceClient: {
      fetchConfluencePageStorage: async () => ({
        ok: false,
        confluenceAvailable: false,
        status: 404,
        message: 'Confluence is not provisioned on this site.',
      }),
      searchConfluencePagesFallback: async () => ({ ok: false, confluenceAvailable: false, status: 404, pageIds: [] }),
    },
    twgClient: {
      discoverRelatedViaTeamworkGraph: async () => ({ twgAvailable: false, pageIds: [] }),
    },
  });

  await svcUnavailable.buildOrRefreshContract({ issueKey: 'KAN-4' });
  // Simulate full Jira panel reload reading only from KVS
  const reloadedUnavailable = await svcUnavailable.getIssuePanelState({ issueKey: 'KAN-4', autoBuild: false });
  assert.equal(reloadedUnavailable.confluenceAvailable, false);
  assert.equal(reloadedUnavailable.confluenceBanner, 'Confluence is not provisioned on this site.');

  // Save manual edit -> warning must persist
  await svcUnavailable.saveEditedContract({
    issueKey: 'KAN-4',
    items: reloadedUnavailable.contract.items,
  });
  const afterEdit = await svcUnavailable.getIssuePanelState({ issueKey: 'KAN-4', autoBuild: false });
  assert.equal(afterEdit.confluenceAvailable, false);
  assert.ok(afterEdit.confluenceBanner);

  // Available Confluence with 0 matching CQL hits -> explicit_only, NO warning banner
  const kvsEmpty = createMemoryKvsStore();
  const svcEmpty = createAuditService({
    kvsStore: kvsEmpty,
    jiraClient: {
      fetchJiraIssue: async () => ({ ok: true, data: jiraIssue }),
      fetchJiraRemoteLinks: async () => ({ ok: true, data: [] }),
    },
    confluenceClient: {
      fetchConfluencePageStorage: async () => ({ ok: false, confluenceAvailable: true, status: 404 }),
      searchConfluencePagesFallback: async () => ({ ok: true, confluenceAvailable: true, pageIds: [] }),
    },
    twgClient: {
      discoverRelatedViaTeamworkGraph: async () => ({ twgAvailable: true, pageIds: [] }),
    },
  });
  await svcEmpty.buildOrRefreshContract({ issueKey: 'KAN-4' });
  const reloadedEmpty = await svcEmpty.getIssuePanelState({ issueKey: 'KAN-4', autoBuild: false });
  assert.equal(reloadedEmpty.contract.discoveryMode, 'explicit_only');
  assert.equal(reloadedEmpty.confluenceAvailable, true);
  assert.equal(reloadedEmpty.confluenceBanner, null);
});

test('P3-05: concurrency, run isolation, late older run guard, cross-origin rejection, duplicate retry, and partial write failure', async () => {
  const kvsStore = createMemoryKvsStore();
  let failItemId = null;
  const origSetAuditItem = kvsStore.setAuditItem.bind(kvsStore);
  kvsStore.setAuditItem = async (issueKey, runId, itemId, value) => {
    if (itemId === failItemId) {
      throw new Error('Simulated transient KVS error');
    }
    return origSetAuditItem(issueKey, runId, itemId, value);
  };

  const svc = createAuditService({ kvsStore });
  await svc.loadDemoScenarioForIssue({ issueKey: 'KAN-7', accountId: 'acct-1' });

  // 1. Two audits start simultaneously -> distinct runIds
  const [runOld, runNew] = await Promise.all([
    svc.startAuditRun({ issueKey: 'KAN-7', origin: 'rovo' }),
    (async () => {
      await new Promise((r) => setTimeout(r, 15));
      return svc.startAuditRun({ issueKey: 'KAN-7', origin: 'ide-self-audit' });
    })(),
  ]);
  assert.notEqual(runOld.runId, runNew.runId);

  // 2. Older run submits late batch -> MUST NOT overwrite audit-latest pointing to newer runNew
  const lateBatch = await svc.submitAuditBatch({
    rawPayload: JSON.stringify({
      issueKey: 'KAN-7',
      runId: runOld.runId,
      verdicts: [
        {
          itemId: 'REQ-1',
          verdict: 'Satisfied',
          filePath: 'src/auth/tokenService.js',
          snippet: 'const ACCESS_TOKEN_TTL_SECONDS = 900;',
        },
        // Duplicate repeated itemId in same batch
        {
          itemId: 'REQ-1',
          verdict: 'Satisfied',
          filePath: 'src/auth/tokenService.js',
          snippet: 'const ACCESS_TOKEN_TTL_SECONDS = 900;',
          reason: 'Updated reason',
        },
      ],
    }),
    origin: 'rovo',
  });
  assert.equal(lateBatch.ok, true);
  assert.equal(lateBatch.auditId, runOld.runId);

  const latestAfterLate = await kvsStore.getLatestRun('KAN-7');
  assert.equal(latestAfterLate.runId, runNew.runId);

  // 3. Cross-origin submission targeting Rovo runId via MCP -> RUN_ORIGIN_MISMATCH
  const mismatch = await svc.submitAuditBatch({
    rawPayload: JSON.stringify({
      issueKey: 'KAN-7',
      runId: runOld.runId,
      verdicts: [{ itemId: 'CON-1', verdict: 'Drifted' }],
    }),
    origin: 'ide-self-audit',
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.error.code, 'RUN_ORIGIN_MISMATCH');

  // 4. Parallel MCP batches into runNew stay isolated from runOld
  await Promise.all([
    svc.submitAuditBatch({
      rawPayload: JSON.stringify({
        issueKey: 'KAN-7',
        runId: runNew.runId,
        verdicts: [
          {
            itemId: 'REQ-1',
            verdict: 'Satisfied',
            filePath: 'src/auth/tokenService.js',
            snippet: 'const ACCESS_TOKEN_TTL_SECONDS = 900;',
          },
          { itemId: 'CON-1', verdict: 'Drifted' },
        ],
      }),
      origin: 'ide-self-audit',
    }),
    svc.submitAuditBatch({
      rawPayload: JSON.stringify({
        issueKey: 'KAN-7',
        runId: runNew.runId,
        verdicts: [
          {
            itemId: 'REQ-2',
            verdict: 'Satisfied',
            filePath: 'src/auth/tokenValidator.js',
            snippet: "if (typeof token.exp !== 'number' || token.exp <= nowSeconds) {",
          },
          { itemId: 'OOS-1', verdict: 'Satisfied' },
        ],
      }),
      origin: 'ide-self-audit',
    }),
  ]);

  // 5. Partial write failure returns structured STORAGE_WRITE_ERROR with written/failed lists
  failItemId = 'EDGE-1';
  const partial = await svc.submitAuditBatch({
    rawPayload: JSON.stringify({
      issueKey: 'KAN-7',
      runId: runNew.runId,
      verdicts: [
        { itemId: 'CON-1', verdict: 'Drifted', reason: 'Updated drift note' },
        { itemId: 'EDGE-1', verdict: 'Drifted' },
      ],
    }),
    origin: 'ide-self-audit',
  });
  failItemId = null;
  assert.equal(partial.ok, false);
  assert.equal(partial.error.code, 'STORAGE_WRITE_ERROR');
  assert.match(partial.error.message, /CON-1/);
  assert.match(partial.error.message, /EDGE-1/);
  assert.match(partial.error.retryHint, /EDGE-1/);

  // 6. Contract edit after run preserves snapshotted contractVersion on returned report
  await svc.saveEditedContract({
    issueKey: 'KAN-7',
    items: (await kvsStore.getContract('KAN-7')).items,
  });
  const afterEditSubmit = await svc.submitAuditBatch({
    rawPayload: JSON.stringify({
      issueKey: 'KAN-7',
      runId: runNew.runId,
      verdicts: [{ itemId: 'EDGE-1', verdict: 'Drifted' }],
    }),
    origin: 'ide-self-audit',
  });
  assert.equal(afterEditSubmit.ok, true);
  assert.equal(afterEditSubmit.contractVersion, 1);

  const panelState = await svc.getIssuePanelState({ issueKey: 'KAN-7' });
  assert.equal(panelState.auditReport.auditId, runNew.runId);
  assert.equal(panelState.auditReport.contractVersion, 1);
  assert.equal(panelState.staleStatus.auditStale, true);
  // Stale audit must NOT produce a live receipt hashing contract v2 under audit contractVersion 1.
  assert.equal(panelState.verificationReceipt, null);
});

test('P3-06: adversarial regressions — out-of-order run promotion, backend AC28/STALE_AUDIT bypass, partial failure summary guard, and legacy contract compat', async () => {
  const kvsStore = createMemoryKvsStore();
  let postedComments = 0;
  let failItemId = null;

  const origSetAuditItem = kvsStore.setAuditItem.bind(kvsStore);
  kvsStore.setAuditItem = async (issueKey, runId, itemId, value) => {
    if (itemId === failItemId) {
      throw new Error('Transient KVS failure');
    }
    return origSetAuditItem(issueKey, runId, itemId, value);
  };

  const svc = createAuditService({
    kvsStore,
    jiraClient: {
      fetchCurrentJiraUser: async () => ({ ok: true, data: { displayName: 'Reviewer' } }),
      postJiraIssueComment: async () => {
        postedComments += 1;
        return { ok: true, data: { id: '20001' } };
      },
    },
  });

  // 1. Legacy stored SpecContract without discoveryDiagnostics loads cleanly without false warning
  await kvsStore.setContract('KAN-8', {
    issueKey: 'KAN-8',
    version: 1,
    nextSeq: 2,
    updatedAt: '2026-12-01T00:00:00.000Z',
    discoveryMode: 'explicit_only',
    autoDisabledCount: 0,
    sources: [{ sourceId: 'KAN-8', sourceType: 'jira_issue', title: 'Legacy', url: null }],
    items: [
      { id: 'REQ-1', category: 'requirement', title: 'Legacy item', description: 'Keep working.', sourceId: 'KAN-8', enabled: true },
    ],
  });
  const legacyGet = await svc.getOrBuildContract({ issueKey: 'KAN-8' });
  assert.equal(legacyGet.ok, true);
  assert.equal(legacyGet.confluenceAvailable, true);
  assert.equal(legacyGet.confluenceBanner, null);

  const legacyPanel = await svc.getIssuePanelState({ issueKey: 'KAN-8', autoBuild: false });
  assert.equal(legacyPanel.confluenceAvailable, true);
  assert.equal(legacyPanel.confluenceBanner, null);

  // 2. Direct backend AC28 enforcement bypassing frontend (Conflict + Unverified Evidence)
  await svc.loadDemoScenarioForIssue({ issueKey: 'KAN-8', accountId: 'acct-reviewer' });
  const conflictBypass = await svc.submitHumanSignOff({
    issueKey: 'KAN-8',
    decision: 'approved',
    note: '   ',
    accountId: 'acct-reviewer',
  });
  assert.equal(conflictBypass.ok, false);
  assert.equal(conflictBypass.error.code, 'SCHEMA_VALIDATION_ERROR');
  assert.equal(postedComments, 0);

  // Non-string note also treated as empty and rejected
  const nonStringNoteBypass = await svc.submitHumanSignOff({
    issueKey: 'KAN-8',
    decision: 'approved',
    note: 42,
    accountId: 'acct-reviewer',
  });
  assert.equal(nonStringNoteBypass.ok, false);
  assert.equal(nonStringNoteBypass.error.code, 'SCHEMA_VALIDATION_ERROR');
  assert.equal(postedComments, 0);

  // 3. Partial batch failure does NOT overwrite summary with misleading completion message
  const runPartial = await svc.startAuditRun({ issueKey: 'KAN-8', origin: 'ide-self-audit' });
  failItemId = 'OOS-1';
  const partialRes = await svc.submitAuditBatch({
    rawPayload: JSON.stringify({
      issueKey: 'KAN-8',
      runId: runPartial.runId,
      summary: 'All 5 items passed!',
      verdicts: [
        { itemId: 'REQ-1', verdict: 'Satisfied', filePath: 'src/auth/tokenService.js', snippet: 'const ACCESS_TOKEN_TTL_SECONDS = 900;' },
        { itemId: 'OOS-1', verdict: 'Satisfied' },
      ],
    }),
    origin: 'ide-self-audit',
  });
  failItemId = null;
  assert.equal(partialRes.ok, false);
  assert.equal(partialRes.error.code, 'STORAGE_WRITE_ERROR');

  const afterPartial = await svc.getIssuePanelState({ issueKey: 'KAN-8', autoBuild: false });
  assert.equal(afterPartial.auditReport.summary, '');
  assert.ok(afterPartial.auditReport.remainingItemIds.includes('OOS-1'));

  // Approving partial audit with missing/Unverified Evidence and blank note -> rejected by backend
  const unverifiedBypass = await svc.submitHumanSignOff({
    issueKey: 'KAN-8',
    decision: 'approved',
    note: '',
    accountId: 'acct-reviewer',
  });
  assert.equal(unverifiedBypass.ok, false);
  assert.equal(unverifiedBypass.error.code, 'SCHEMA_VALIDATION_ERROR');
  assert.equal(postedComments, 0);

  // 4. Stale audit bypass after contract edit -> rejected with STALE_AUDIT, 0 Jira comments
  await svc.saveEditedContract({
    issueKey: 'KAN-8',
    items: (await kvsStore.getContract('KAN-8')).items,
  });
  const staleAfterContract = await svc.submitHumanSignOff({
    issueKey: 'KAN-8',
    decision: 'approved',
    note: 'Valid note but contract changed.',
    accountId: 'acct-reviewer',
  });
  assert.equal(staleAfterContract.ok, false);
  assert.equal(staleAfterContract.error.code, 'STALE_AUDIT');
  assert.equal(postedComments, 0);

  // 5. Out-of-order run promotion: allocate Run A (earlier) and Run B (later) where Run A's
  //    setLatestRun write is delayed until after Run B finishes promoting.
  const runA = await svc.startAuditRun({ issueKey: 'KAN-8', origin: 'rovo' });
  await new Promise((r) => setTimeout(r, 15));
  const runB = await svc.startAuditRun({ issueKey: 'KAN-8', origin: 'ide-self-audit' });

  // Simulate late completion from older runA trying to promote itself
  await svc.submitAuditBatch({
    rawPayload: JSON.stringify({
      issueKey: 'KAN-8',
      runId: runA.runId,
      verdicts: [{ itemId: 'CON-1', verdict: 'Drifted' }],
    }),
    origin: 'rovo',
  });
  const latestAfterLateA = await kvsStore.getLatestRun('KAN-8');
  assert.equal(latestAfterLateA.runId, runB.runId);
  assert.ok(latestAfterLateA.startedAt);
});
