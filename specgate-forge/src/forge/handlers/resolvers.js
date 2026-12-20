/**
 * Forge UI Kit Resolver Endpoints (Task 3.6).
 * Thin runtime adapter delegating all business logic to auditService.js and src/core/*.
 */

import Resolver from '@forge/resolver';

import { normalizeIssueKey } from '../../core/kvsGuard.mjs';
import {
  buildOrRefreshContract,
  getIssuePanelState,
  loadDemoScenarioForIssue,
  saveEditedContract,
  stageDiffForIssue,
  startAuditRun,
  submitHumanSignOff,
} from '../services/auditService.js';
import {
  connectRepo,
  disconnectRepo,
  rotateRepoSecret,
} from '../services/bitbucketPushService.js';

const resolver = new Resolver();

function extractIssueKeyFromContext(req) {
  return normalizeIssueKey(
    req?.payload?.issueKey ?? req?.context?.extension?.issue?.key ?? ''
  );
}

function extractCloudIdFromContext(req) {
  if (typeof req?.context?.cloudId === 'string' && req.context.cloudId.trim()) {
    return req.context.cloudId.trim();
  }
  const installContext =
    typeof req?.context?.installContext === 'string' ? req.context.installContext : '';
  const match = installContext.match(/\/([0-9a-f-]{8,})$/i);
  return match ? match[1] : null;
}

resolver.define('getIssuePanelState', async (req) => {
  const issueKey = extractIssueKeyFromContext(req);
  const cloudId = extractCloudIdFromContext(req);
  const autoBuild = req?.payload?.autoBuild !== false;
  return getIssuePanelState({ issueKey, cloudId, autoBuild });
});

resolver.define('buildOrRefreshContract', async (req) => {
  const issueKey = extractIssueKeyFromContext(req);
  const cloudId = extractCloudIdFromContext(req);
  return buildOrRefreshContract({ issueKey, cloudId });
});

resolver.define('saveContract', async (req) => {
  const issueKey = extractIssueKeyFromContext(req);
  return saveEditedContract({
    issueKey,
    items: req?.payload?.items,
  });
});

resolver.define('stageManualDiff', async (req) => {
  const issueKey = extractIssueKeyFromContext(req);
  const stagedBy = req?.context?.accountId ?? null;
  return stageDiffForIssue({
    issueKey,
    diffText: req?.payload?.diffText,
    source: 'manual_paste',
    stagedBy,
  });
});

resolver.define('startAuditRun', async (req) => {
  const issueKey = extractIssueKeyFromContext(req);
  return startAuditRun({
    issueKey,
    origin: 'rovo',
  });
});

resolver.define('loadDemoScenario', async (req) => {
  const issueKey = extractIssueKeyFromContext(req);
  const accountId = req?.context?.accountId ?? null;
  return loadDemoScenarioForIssue({ issueKey, accountId });
});

resolver.define('submitSignOff', async (req) => {
  const issueKey = extractIssueKeyFromContext(req);
  // Strictly derive reviewer identity from Forge invocation context (never client payload).
  const accountId = req?.context?.accountId ?? '';
  return submitHumanSignOff({
    issueKey,
    decision: req?.payload?.decision,
    note: req?.payload?.note,
    accountId,
  });
});

resolver.define('connectBitbucketRepo', async (req) => {
  const issueKey = extractIssueKeyFromContext(req);
  // Strictly derive actor identity from Forge invocation context (never client admin flags).
  const accountId = req?.context?.accountId ?? '';
  return connectRepo({
    connectionInput: req?.payload?.connection,
    webhookSecret: req?.payload?.webhookSecret,
    accountId,
    issueKey,
  });
});

resolver.define('rotateBitbucketRepoSecret', async (req) => {
  const issueKey = extractIssueKeyFromContext(req);
  const accountId = req?.context?.accountId ?? '';
  return rotateRepoSecret({
    workspaceUuid: req?.payload?.workspaceUuid,
    repositoryUuid: req?.payload?.repositoryUuid,
    webhookSecret: req?.payload?.webhookSecret,
    accountId,
    issueKey,
  });
});

resolver.define('disconnectBitbucketRepo', async (req) => {
  const issueKey = extractIssueKeyFromContext(req);
  const accountId = req?.context?.accountId ?? '';
  return disconnectRepo({
    workspaceUuid: req?.payload?.workspaceUuid,
    repositoryUuid: req?.payload?.repositoryUuid,
    accountId,
    issueKey,
  });
});

export const handler = resolver.getDefinitions();
