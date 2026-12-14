import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';

export { handler } from './resolvers/index.js';

const SPIKE_DIFF_HEADER = `diff --git a/src/auth/tokenService.js b/src/auth/tokenService.js
index 11a2b3c..44d5e6f 100644
--- a/src/auth/tokenService.js
+++ b/src/auth/tokenService.js
@@ -1,14 +1,38 @@
 import crypto from 'node:crypto';
 
+const ACCESS_TOKEN_TTL_SECONDS = 900;
+const ISSUER_NAME = 'specgate-auth';
+
+/**
+ * Issues a signed short-lived access token for the given subject.
+ * @param {string} subject
+ * @param {Record<string, unknown>} [claims]
+ */
 export function issueAccessToken(subject, claims = {}) {
-  const issuedAt = Math.floor(Date.now() / 1000);
-  return {
-    sub: subject,
-    iat: issuedAt,
-    exp: issuedAt + 3600,
-  };
+  if (!subject || typeof subject !== 'string' || !subject.trim()) {
+    throw new Error('Subject claim is required when minting access tokens');
+  }
+  const issuedAt = Math.floor(Date.now() / 1000);
+  const payload = {
+    iss: ISSUER_NAME,
+    sub: subject.trim(),
+    iat: issuedAt,
+    exp: issuedAt + ACCESS_TOKEN_TTL_SECONDS,
+    jti: crypto.randomUUID(),
+    ...claims,
+  };
+  return payload;
 }
diff --git a/src/auth/tokenValidator.js b/src/auth/tokenValidator.js
index 77a8b9c..88d9e0f 100644
--- a/src/auth/tokenValidator.js
+++ b/src/auth/tokenValidator.js
@@ -1,9 +1,24 @@
 export function validateAccessToken(token, nowSeconds = Math.floor(Date.now() / 1000)) {
   if (!token || typeof token !== 'object') {
     return { valid: false, reason: 'missing_token' };
   }
-  if (token.exp <= nowSeconds) {
+  if (typeof token.sub !== 'string' || !token.sub.trim()) {
+    return { valid: false, reason: 'missing_subject' };
+  }
+  // Note: strict comparison without clock skew grace window
+  if (typeof token.exp !== 'number' || token.exp <= nowSeconds) {
     return { valid: false, reason: 'expired_token' };
   }
-  return { valid: true };
+  return {
+    valid: true,
+    subject: token.sub,
+    expiresAt: token.exp,
+  };
 }
`;

function buildSpikePaddingFile(index) {
  const padded = String(index).padStart(2, '0');
  return `diff --git a/src/auth/module${padded}.js b/src/auth/module${padded}.js
index 10000${padded}..20000${padded} 100644
--- a/src/auth/module${padded}.js
+++ b/src/auth/module${padded}.js
@@ -1,6 +1,28 @@
+export function verifySessionMetadata${padded}(sessionRecord, requestContext) {
+  if (!sessionRecord || typeof sessionRecord !== 'object') {
+    return { ok: false, code: 'INVALID_SESSION_${padded}' };
+  }
+  const tenantId = String(requestContext?.tenantId || '').trim();
+  const actorId = String(sessionRecord.actorId || '').trim();
+  if (!tenantId || !actorId) {
+    return { ok: false, code: 'MISSING_CONTEXT_${padded}' };
+  }
+  const remainingTtl = Number(sessionRecord.expiresAt || 0) - Math.floor(Date.now() / 1000);
+  if (!Number.isFinite(remainingTtl) || remainingTtl <= 0) {
+    return { ok: false, code: 'SESSION_EXPIRED_${padded}' };
+  }
+  return {
+    ok: true,
+    module: 'auth-module-${padded}',
+    tenantId,
+    actorId,
+    remainingTtl,
+  };
+}
+
 export const MODULE_${padded}_VERSION = 2;
`;
}

function buildSpikeDiffPayload(issueKey) {
  const parts = [SPIKE_DIFF_HEADER];
  const files = [
    { filePath: 'src/auth/tokenService.js', addedLineCount: 22, removedLineCount: 7 },
    { filePath: 'src/auth/tokenValidator.js', addedLineCount: 10, removedLineCount: 2 },
  ];

  // Pad with realistic auth module diffs to land cleanly inside ~12-16 KiB (U2 gate).
  let idx = 1;
  while (Buffer.byteLength(parts.join(''), 'utf8') < 13500) {
    const padded = String(idx).padStart(2, '0');
    parts.push(buildSpikePaddingFile(idx));
    files.push({
      filePath: `src/auth/module${padded}.js`,
      addedLineCount: 21,
      removedLineCount: 0,
    });
    idx += 1;
  }

  const diffText = parts.join('');
  return {
    ok: true,
    spike: '1.2',
    issueKey,
    source: 'spike_dummy',
    stagedAt: '2026-12-14T18:00:00.000Z',
    diffBytes: Buffer.byteLength(diffText, 'utf8'),
    truncated: false,
    omittedFiles: [],
    files,
    diffText,
  };
}

function stripMarkdownFences(rawText) {
  const trimmed = rawText.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

function normalizeIssueKey(rawIssueKey) {
  return typeof rawIssueKey === 'string' ? rawIssueKey.trim().toUpperCase() : '';
}

const SECRET_KEY_PATTERN = /(token|secret|auth|password|cookie|credential|bearer|session)/i;

function sanitizeContextForLog(value, depth = 0) {
  if (value === null || value === undefined) {
    return value ?? null;
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (depth >= 3) {
    return '[MaxDepth]';
  }
  if (Array.isArray(value)) {
    return value.slice(0, 10).map((item) => sanitizeContextForLog(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = SECRET_KEY_PATTERN.test(key)
        ? '[REDACTED]'
        : sanitizeContextForLog(entry, depth + 1);
    }
    return out;
  }
  return String(value);
}

function logMcpDiagnostics(actionKey, payload, fnContext) {
  const payloadObj = payload && typeof payload === 'object' ? payload : {};
  const payloadContext = payloadObj.context && typeof payloadObj.context === 'object'
    ? payloadObj.context
    : null;
  const fnCtxObj = fnContext && typeof fnContext === 'object' ? fnContext : null;

  console.log('[Spike 1.3] MCP/Action diagnostics', {
    actionKey,
    payloadKeys: Object.keys(payloadObj),
    payloadContextKeys: payloadContext ? Object.keys(payloadContext) : [],
    payloadContext: sanitizeContextForLog(payloadContext),
    fnContextKeys: fnCtxObj ? Object.keys(fnCtxObj) : [],
    fnContextSummary: fnCtxObj
      ? sanitizeContextForLog({
          installContext: fnCtxObj.installContext ?? null,
          workspaceId: fnCtxObj.workspaceId ?? null,
          principal: fnCtxObj.principal ?? null,
          actorAccountId: fnCtxObj.actorAccountId ?? null,
          installationContexts: Array.isArray(fnCtxObj.installation?.contexts)
            ? fnCtxObj.installation.contexts.map(String)
            : null,
        })
      : null,
    callerIndicators: {
      hasPayloadContext: Boolean(payloadContext),
      payloadAccountId: payloadContext?.accountId ?? null,
      fnPrincipalAccountId: fnCtxObj?.principal?.accountId ?? null,
      cloudId: payloadContext?.cloudId ?? null,
      moduleKey: payloadContext?.moduleKey ?? null,
      contextIssueKey: payloadContext?.jira?.issueKey ?? null,
      hasJiraContext: Boolean(payloadContext?.jira),
      hasConfluenceContext: Boolean(payloadContext?.confluence),
    },
  });
}

async function runJiraIssueProbe(mode, issueKey) {
  try {
    const client = mode === 'asUser' ? api.asUser() : api.asApp();
    const res = await client.requestJira(
      route`/rest/api/3/issue/${issueKey}?fields=summary,status`
    );
    if (!res.ok) {
      let bodyPreview = '';
      try {
        bodyPreview = (await res.text()).slice(0, 200);
      } catch {
        bodyPreview = '';
      }
      const failure = {
        ok: false,
        mode,
        issueKey,
        status: res.status,
        statusText: res.statusText || '',
        bodyPreview,
      };
      console.log(`[Spike 1.3] get-spec-contract ${mode} Jira probe non-OK`, failure);
      return failure;
    }

    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    const success = {
      ok: true,
      mode,
      issueKey,
      status: res.status,
      summary: data?.fields?.summary ?? null,
      statusName: data?.fields?.status?.name ?? null,
    };
    console.log(`[Spike 1.3] get-spec-contract ${mode} Jira probe succeeded`, success);
    return success;
  } catch (err) {
    const thrown = {
      ok: false,
      mode,
      issueKey,
      status: err?.status ?? err?.statusCode ?? null,
      errorName: err?.name ?? 'Error',
      message: err?.message ?? String(err),
    };
    console.log(`[Spike 1.3] get-spec-contract ${mode} Jira probe threw`, thrown);
    return thrown;
  }
}

export async function getSpecContractAction(payload, fnContext) {
  const issueKey = normalizeIssueKey(payload?.issueKey);
  logMcpDiagnostics('get-spec-contract', payload, fnContext);

  if (!issueKey) {
    return {
      ok: false,
      error: {
        code: 'SCHEMA_VALIDATION_ERROR',
        message: 'issueKey is required',
      },
    };
  }

  const asUserProbe = await runJiraIssueProbe('asUser', issueKey);
  const asAppProbe = asUserProbe.ok
    ? { skipped: true, reason: 'asUser probe succeeded' }
    : await runJiraIssueProbe('asApp', issueKey);

  console.log('[Spike 1.3] get-spec-contract Jira probe summary', {
    issueKey,
    asUserOk: asUserProbe.ok,
    asUserStatus: asUserProbe.status ?? null,
    asAppExecuted: !asUserProbe.ok,
    asAppOk: asAppProbe.ok ?? null,
    asAppStatus: asAppProbe.status ?? null,
  });

  return {
    ok: true,
    spike: '1.3',
    issueKey,
    contractVersion: 1,
    jiraProbe: {
      asUser: asUserProbe,
      asApp: asAppProbe,
    },
    items: [
      {
        id: 'REQ-1',
        category: 'requirement',
        title: '15-minute access token TTL',
        description: 'issueAccessToken must set access token expiration TTL to 900 seconds (15 minutes).',
        enabled: true,
      },
      {
        id: 'CON-1',
        category: 'constraint',
        title: 'Reject empty subject claim',
        description: 'issueAccessToken must reject empty or missing subject claims before issuing a token.',
        enabled: true,
      },
      {
        id: 'EDGE-1',
        category: 'edge_case',
        title: 'Clock skew tolerance on expiry check',
        description: 'validateAccessToken must allow a 30-second clock skew grace window when checking token.exp.',
        enabled: true,
      },
      {
        id: 'OOS-1',
        category: 'out_of_scope',
        title: 'Do not modify billing webhooks',
        description: 'Staged diff must not modify any billing webhook handlers.',
        enabled: true,
      },
    ],
  };
}

export async function getStagedDiffAction(payload) {
  const issueKey = normalizeIssueKey(payload?.issueKey);
  console.log('[Spike 1.2] get-staged-diff invoked', {
    issueKey,
    payloadKeys: payload && typeof payload === 'object' ? Object.keys(payload) : [],
  });

  if (!issueKey) {
    return {
      ok: false,
      error: {
        code: 'SCHEMA_VALIDATION_ERROR',
        message: 'issueKey is required',
      },
    };
  }

  const response = buildSpikeDiffPayload(issueKey);
  console.log('[Spike 1.2] get-staged-diff payload size', {
    issueKey,
    diffBytes: response.diffBytes,
    fileCount: response.files.length,
  });
  return response;
}

export async function submitRovoAuditAction(payload) {
  const rawPayload = payload?.payload ?? payload?.verdictsJson;
  console.log('[Spike 1.2] submit-audit invoked', {
    payloadKeys: payload && typeof payload === 'object' ? Object.keys(payload) : [],
    rawType: typeof rawPayload,
    rawLength: typeof rawPayload === 'string' ? rawPayload.length : 0,
  });

  if (typeof rawPayload !== 'string' || !rawPayload.trim()) {
    return {
      ok: false,
      error: {
        code: 'SCHEMA_VALIDATION_ERROR',
        message: 'payload must be a non-empty JSON string.',
        retryHint: 'Pass a JSON string with issueKey, summary, and verdicts array.',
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
        message: `Failed to parse JSON payload: ${err.message}`,
        retryHint: 'Return valid raw JSON with issueKey, summary, and 3-5 verdict items.',
      },
    };
  }

  const issueKey = normalizeIssueKey(parsed?.issueKey ?? payload?.issueKey);
  if (!issueKey || !Array.isArray(parsed?.verdicts)) {
    return {
      ok: false,
      error: {
        code: 'SCHEMA_VALIDATION_ERROR',
        message: 'Parsed payload must include issueKey (string) and verdicts (array).',
        retryHint: 'Include issueKey and a verdicts array of { itemId, verdict, filePath, snippet, reason }.',
      },
    };
  }

  const savedAudit = {
    spike: '1.2',
    issueKey,
    origin: 'rovo',
    savedAt: new Date().toISOString(),
    summary: typeof parsed.summary === 'string' ? parsed.summary : '',
    verdictCount: parsed.verdicts.length,
    verdicts: parsed.verdicts,
  };

  await kvs.set(`spike12-audit:${issueKey}`, savedAudit);
  console.log('[Spike 1.2] submit-audit persisted to KVS', {
    issueKey,
    verdictCount: savedAudit.verdictCount,
    savedAt: savedAudit.savedAt,
  });

  return {
    ok: true,
    spike: '1.2',
    issueKey,
    origin: 'rovo',
    savedAt: savedAudit.savedAt,
    verdictCount: savedAudit.verdictCount,
    remainingItemIds: [],
  };
}

export async function stageDiffAction(payload, fnContext) {
  logMcpDiagnostics('stage-diff', payload, fnContext);

  const issueKey = normalizeIssueKey(payload?.issueKey);
  const diff = typeof payload?.diffText === 'string'
    ? payload.diffText
    : typeof payload?.diff === 'string'
      ? payload.diff
      : '';

  if (!issueKey || !diff.trim()) {
    return {
      ok: false,
      error: {
        code: 'SCHEMA_VALIDATION_ERROR',
        message: 'Both issueKey and non-empty diffText are required.',
      },
    };
  }

  const stagedAt = new Date().toISOString();
  const stagedRecord = {
    diff,
    source: 'mcp_ide',
    stagedAt,
    issueKey,
    stagedBy: payload?.context?.accountId ?? fnContext?.principal?.accountId ?? 'mcp-client',
    diffBytes: Buffer.byteLength(diff, 'utf8'),
  };

  await kvs.set(`spike13-diff:${issueKey}`, stagedRecord);
  console.log('[Spike 1.3] stage-diff persisted to KVS', {
    issueKey,
    source: stagedRecord.source,
    stagedAt: stagedRecord.stagedAt,
    diffBytes: stagedRecord.diffBytes,
  });

  return {
    ok: true,
    spike: '1.3',
    issueKey,
    source: stagedRecord.source,
    stagedAt: stagedRecord.stagedAt,
    diffBytes: stagedRecord.diffBytes,
  };
}

export async function submitIdeVerificationAction(payload, fnContext) {
  logMcpDiagnostics('submit-verification', payload, fnContext);
  return {
    ok: false,
    stub: true,
    spike: '1.3',
    action: 'submit-verification',
    receivedKeys: payload && typeof payload === 'object' ? Object.keys(payload) : [],
    message: 'Spike 1.3 diagnostic stub: payload context logged; full validation is Phase 2/3.',
  };
}
