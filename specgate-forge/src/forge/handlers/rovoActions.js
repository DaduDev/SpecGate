/**
 * Forge Rovo Agent & MCP Action Handlers (Task 3.6).
 * Enforces strict channel-based origin tagging:
 * - submit-audit -> 'rovo' (declared ONLY on rovo:agent)
 * - submit-verification -> 'ide-self-audit' (declared ONLY on rovo:mcp)
 */

import { normalizeIssueKey } from '../../core/kvsGuard.mjs';
import {
  getOrBuildContract,
  getStagedDiffForAgent,
  stageDiffForIssue,
  submitAuditBatch,
} from '../services/auditService.js';

function extractCloudId(fnContext, payload) {
  const direct = payload?.context?.cloudId ?? fnContext?.cloudId ?? null;
  if (typeof direct === 'string' && direct.trim()) {
    return direct.trim();
  }
  const installContext =
    typeof fnContext?.installContext === 'string' ? fnContext.installContext : '';
  const match = installContext.match(/\/([0-9a-f-]{8,})$/i);
  return match ? match[1] : null;
}

export async function getSpecContractAction(payload, fnContext) {
  const issueKey = normalizeIssueKey(payload?.issueKey);
  const cloudId = extractCloudId(fnContext, payload);
  const result = await getOrBuildContract({
    issueKey,
    cloudId,
    allowAppFallback: true,
  });

  if (!result.ok) {
    return result;
  }

  const enabledItems = (result.contract.items || []).filter(
    (item) => item && item.enabled !== false
  );

  return {
    ok: true,
    issueKey: result.contract.issueKey,
    contractVersion: result.contract.version,
    discoveryMode: result.contract.discoveryMode,
    confluenceAvailable: result.confluenceAvailable,
    items: enabledItems,
  };
}

export async function getStagedDiffAction(payload) {
  const issueKey = normalizeIssueKey(payload?.issueKey);
  return getStagedDiffForAgent({ issueKey });
}

export async function stageDiffAction(payload, fnContext) {
  const issueKey = normalizeIssueKey(payload?.issueKey);
  const diffText =
    typeof payload?.diffText === 'string'
      ? payload.diffText
      : typeof payload?.diff === 'string'
        ? payload.diff
        : '';
  // Plan §1.2 U3: resolve MCP caller identity from fnContext.principal.accountId with safe fallback.
  const stagedBy =
    fnContext?.principal?.accountId ??
    payload?.context?.accountId ??
    'mcp-client';

  const result = await stageDiffForIssue({
    issueKey,
    diffText,
    source: 'mcp_ide',
    stagedBy,
  });

  if (!result.ok) {
    return result;
  }

  return {
    ok: true,
    ...result.summary,
  };
}

export async function submitRovoAuditAction(payload) {
  const rawPayload = payload?.payload ?? payload?.verdictsJson;
  return submitAuditBatch({
    rawPayload,
    origin: 'rovo',
    issueKeyHint: payload?.issueKey,
  });
}

export async function submitIdeVerificationAction(payload) {
  const rawPayload = payload?.payload ?? payload?.verdictsJson;
  return submitAuditBatch({
    rawPayload,
    origin: 'ide-self-audit',
    issueKeyHint: payload?.issueKey,
  });
}
