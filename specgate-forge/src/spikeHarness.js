import { formatAgentStagedDiff, stageUnifiedDiff } from './core/diffParser.mjs';
import { normalizeIssueKey } from './core/kvsGuard.mjs';

const CORE_AUTH_DIFF = `diff --git a/src/auth/tokenService.js b/src/auth/tokenService.js
index 11a2b3c..44d5e6f 100644
--- a/src/auth/tokenService.js
+++ b/src/auth/tokenService.js
@@ -1,12 +1,24 @@
 import crypto from 'node:crypto';
 
+const ACCESS_TOKEN_TTL_SECONDS = 900;
+const ISSUER_NAME = 'specgate-auth';
+
 export function issueAccessToken(subject, claims = {}) {
-  const issuedAt = Math.floor(Date.now() / 1000);
-  return { sub: subject, iat: issuedAt, exp: issuedAt + 3600 };
+  if (!subject || typeof subject !== 'string' || !subject.trim()) {
+    throw new Error('Subject claim is required when minting access tokens');
+  }
+  const issuedAt = Math.floor(Date.now() / 1000);
+  return {
+    iss: ISSUER_NAME,
+    sub: subject.trim(),
+    iat: issuedAt,
+    exp: issuedAt + ACCESS_TOKEN_TTL_SECONDS,
+    jti: crypto.randomUUID(),
+    ...claims,
+  };
 }
diff --git a/src/auth/tokenValidator.js b/src/auth/tokenValidator.js
index 77a8b9c..88d9e0f 100644
--- a/src/auth/tokenValidator.js
+++ b/src/auth/tokenValidator.js
@@ -1,10 +1,21 @@
 export function validateAccessToken(token, nowSeconds = Math.floor(Date.now() / 1000)) {
   if (!token || typeof token !== 'object') {
     return { valid: false, reason: 'missing_token' };
   }
-  if (token.exp <= nowSeconds) {
+  if (typeof token.sub !== 'string' || !token.sub.trim()) {
+    return { valid: false, reason: 'missing_subject' };
+  }
+  if (typeof token.exp !== 'number' || !Number.isFinite(token.exp) || token.exp <= nowSeconds) {
     return { valid: false, reason: 'expired_token' };
   }
-  return { valid: true };
+  return {
+    valid: true,
+    subject: token.sub.trim(),
+    expiresAt: token.exp,
+  };
 }
diff --git a/src/auth/refreshService.js b/src/auth/refreshService.js
index 22a3b4c..55d6e7f 100644
--- a/src/auth/refreshService.js
+++ b/src/auth/refreshService.js
@@ -1,4 +1,13 @@
+import crypto from 'node:crypto';
+
+export function rotateRefreshToken(previousTokenId, actorId) {
+  if (!previousTokenId || !actorId) {
+    return { ok: false, reason: 'invalid_refresh_input' };
+  }
+  return {
+    ok: true,
+    rotated: true,
+    refreshTokenId: crypto.randomUUID(),
+    ttlSeconds: 86400,
+  };
+}
diff --git a/src/auth/tenantGuard.js b/src/auth/tenantGuard.js
index 33a4b5c..66d7e8f 100644
--- a/src/auth/tenantGuard.js
+++ b/src/auth/tenantGuard.js
@@ -1,3 +1,9 @@
+export function assertTenantAccess(tenantId, actorId) {
+  if (!tenantId || !actorId) {
+    throw new Error('TENANT_ACCESS_DENIED');
+  }
+  return { allowed: true, tenantId: String(tenantId).trim() };
+}
diff --git a/src/auth/logRedactor.js b/src/auth/logRedactor.js
index 44a5b6c..77d8e9f 100644
--- a/src/auth/logRedactor.js
+++ b/src/auth/logRedactor.js
@@ -1,3 +1,8 @@
+export function redactBearerHeader(headerValue) {
+  if (typeof headerValue !== 'string') {
+    return '';
+  }
+  return headerValue.replace(/Bearer\\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
+}
diff --git a/src/billing/webhook.js b/src/billing/webhook.js
index 55a6b7c..88d9e0f 100644
--- a/src/billing/webhook.js
+++ b/src/billing/webhook.js
@@ -1,5 +1,7 @@
 export async function handleStripeWebhook(event, syncStripeInvoiceStatus) {
   if (!event || !event.type) {
     return { handled: false };
   }
+  await syncStripeInvoiceStatus(event.data.object);
   return { handled: true, type: event.type };
 }
`;

function buildAuthHelperModuleDiff(index, prefixDir = 'src/auth', prefixName = 'sessionCache') {
  const padded = String(index).padStart(2, '0');
  return `diff --git a/${prefixDir}/${prefixName}${padded}.js b/${prefixDir}/${prefixName}${padded}.js
index 10000${padded}..20000${padded} 100644
--- a/${prefixDir}/${prefixName}${padded}.js
+++ b/${prefixDir}/${prefixName}${padded}.js
@@ -1,5 +1,22 @@
+export function evaluate${prefixName}${padded}(record, context) {
+  if (!record || typeof record !== 'object') {
+    return { ok: false, code: 'INVALID_RECORD_${padded}' };
+  }
+  const tenantId = String(context?.tenantId || '').trim();
+  const actorId = String(record.actorId || '').trim();
+  if (!tenantId || !actorId) {
+    return { ok: false, code: 'MISSING_CONTEXT_${padded}' };
+  }
+  const remainingTtl = Number(record.expiresAt || 0) - Math.floor(Date.now() / 1000);
+  if (!Number.isFinite(remainingTtl) || remainingTtl <= 0) {
+    return { ok: false, code: 'EXPIRED_${padded}' };
+  }
+  return { ok: true, module: '${prefixName}-${padded}', tenantId, actorId, remainingTtl };
+}
`;
}

const OMITTED_TARGET_DIFFS = `diff --git a/src/payments/refundHandler.js b/src/payments/refundHandler.js
index 900001..900002 100644
--- a/src/payments/refundHandler.js
+++ b/src/payments/refundHandler.js
@@ -1,4 +1,14 @@
+export async function processRefundRequest(refundId, idempotencyKey, ledgerStore) {
+  if (!refundId || !idempotencyKey) {
+    throw new Error('REFUND_IDEMPOTENCY_REQUIRED');
+  }
+  const existing = await ledgerStore.findByIdempotencyKey(idempotencyKey);
+  if (existing) {
+    return { duplicate: true, refundId: existing.refundId };
+  }
+  await ledgerStore.recordRefund({ refundId, idempotencyKey, status: 'processed' });
+  return { duplicate: false, refundId, status: 'processed' };
+}
diff --git a/src/notifications/emailDispatcher.js b/src/notifications/emailDispatcher.js
index 910001..910002 100644
--- a/src/notifications/emailDispatcher.js
+++ b/src/notifications/emailDispatcher.js
@@ -1,4 +1,12 @@
+export async function sendSecurityAlertEmail(recipient, alertType, mailer) {
+  if (!recipient || !alertType) {
+    return { sent: false, reason: 'missing_alert_fields' };
+  }
+  await mailer.send({
+    to: recipient,
+    subject: \`[SpecGate Alert] \${alertType}\`,
+  });
+  return { sent: true, recipient, alertType };
+}
`;

/**
 * Builds the Spike 1.9 dataset:
 * - 12 contract items covering all 4 categories (incl. 2 unsatisfiable requirements + 1 OOS violation)
 * - ~14-15 KiB multi-file unified diff (fits under 15 KiB agent cap without truncation)
 */
export function buildSpike19Seed(rawIssueKey, nowIso = new Date().toISOString()) {
  const issueKey = normalizeIssueKey(rawIssueKey);
  const parts = [CORE_AUTH_DIFF];
  let idx = 1;
  while (Buffer.byteLength(parts.join(''), 'utf8') < 14300 && idx <= 12) {
    parts.push(buildAuthHelperModuleDiff(idx, 'src/auth', 'sessionCache'));
    idx += 1;
  }

  const rawDiff = parts.join('');
  const staged = stageUnifiedDiff({
    issueKey,
    diffText: rawDiff,
    source: 'manual_paste',
    stagedBy: 'spike-1.9-seed',
    stagedAt: nowIso,
  });

  if (!staged.ok) {
    throw new Error(`Failed to stage Spike 1.9 diff: ${staged.error?.message}`);
  }

  const contract = {
    issueKey,
    version: 1,
    nextSeq: 13,
    updatedAt: nowIso,
    discoveryMode: 'explicit_only',
    autoDisabledCount: 0,
    sources: [
      {
        sourceId: 'spike-1.9-seed',
        sourceType: 'manual',
        title: `${issueKey} Spike 1.9 Realistic 12-Item Contract`,
        url: null,
      },
    ],
    items: [
      {
        id: 'REQ-1',
        category: 'requirement',
        title: '15-minute access token TTL and issuer',
        description:
          'Mint access tokens using ACCESS_TOKEN_TTL_SECONDS = 900 and issuer specgate-auth in src/auth/tokenService.js.',
        sourceId: 'spike-1.9-seed',
        enabled: true,
      },
      {
        id: 'REQ-2',
        category: 'requirement',
        title: 'Reject expired access tokens',
        description:
          'validateAccessToken must return { valid: false, reason: "expired_token" } when token.exp <= nowSeconds.',
        sourceId: 'spike-1.9-seed',
        enabled: true,
      },
      {
        id: 'REQ-3',
        category: 'requirement',
        title: 'Refresh token rotation with 24h TTL',
        description:
          'rotateRefreshToken in src/auth/refreshService.js must return rotated: true and ttlSeconds: 86400.',
        sourceId: 'spike-1.9-seed',
        enabled: true,
      },
      {
        id: 'REQ-4',
        category: 'requirement',
        title: 'Enforce tenant access check',
        description:
          'assertTenantAccess in src/auth/tenantGuard.js must throw TENANT_ACCESS_DENIED when tenantId or actorId is missing.',
        sourceId: 'spike-1.9-seed',
        enabled: true,
      },
      {
        id: 'REQ-5',
        category: 'requirement',
        title: 'Emit structured JSON security audit events',
        description:
          'Implement emitSecurityAuditEvent(eventType, requestId) logging structured JSON security events on token issuance.',
        sourceId: 'spike-1.9-seed',
        enabled: true,
      },
      {
        id: 'REQ-6',
        category: 'requirement',
        title: 'Asymmetric RS256 JWKS key rotation',
        description:
          'Implement fetchJwksKeySet(jwksUri) supporting RS256 public key rotation with 5-minute cache TTL.',
        sourceId: 'spike-1.9-seed',
        enabled: true,
      },
      {
        id: 'CON-1',
        category: 'constraint',
        title: 'Use built-in node:crypto UUIDs',
        description:
          'Generate token jti identifiers using built-in node:crypto crypto.randomUUID() in tokenService.js.',
        sourceId: 'spike-1.9-seed',
        enabled: true,
      },
      {
        id: 'CON-2',
        category: 'constraint',
        title: 'Redact Bearer tokens in logs',
        description:
          'redactBearerHeader in src/auth/logRedactor.js must mask Bearer credentials as Bearer [REDACTED].',
        sourceId: 'spike-1.9-seed',
        enabled: true,
      },
      {
        id: 'EDGE-1',
        category: 'edge_case',
        title: 'Reject missing or blank subject claim',
        description:
          'validateAccessToken must reject missing or whitespace-only sub claims with reason: "missing_subject".',
        sourceId: 'spike-1.9-seed',
        enabled: true,
      },
      {
        id: 'EDGE-2',
        category: 'edge_case',
        title: 'Reject non-numeric or non-finite exp claim',
        description:
          'validateAccessToken must treat non-numeric or non-finite token.exp values as invalid/expired tokens.',
        sourceId: 'spike-1.9-seed',
        enabled: true,
      },
      {
        id: 'OOS-1',
        category: 'out_of_scope',
        title: 'Do not modify billing webhook handlers',
        description:
          'Do not modify src/billing/webhook.js or Stripe invoice synchronization logic in this change.',
        sourceId: 'spike-1.9-seed',
        enabled: true,
      },
      {
        id: 'OOS-2',
        category: 'out_of_scope',
        title: 'Do not modify SAML SSO adapters',
        description:
          'Do not modify src/sso/ SAML identity provider federation files.',
        sourceId: 'spike-1.9-seed',
        enabled: true,
      },
    ],
  };

  return {
    spikeMode: '1.9',
    issueKey,
    contract,
    stagedDiff: staged.stagedDiff,
    omittedTargetItemMap: {},
  };
}

/**
 * Builds the Spike 1.10 dataset:
 * - ~45 KiB multi-file unified diff (plus a stripped package-lock.json)
 * - Triggers truncated: true + omittedFiles in get-staged-diff
 * - Contract includes REQ-3 and REQ-4 explicitly targeting files in omittedFiles
 */
export function buildSpike110Seed(rawIssueKey, nowIso = new Date().toISOString()) {
  const issueKey = normalizeIssueKey(rawIssueKey);

  // First ~16 KiB fills the 15 KiB agent cap so payments/notifications land strictly in omittedFiles
  const parts = [CORE_AUTH_DIFF];
  let idx = 1;
  while (Buffer.byteLength(parts.join(''), 'utf8') < 16000 && idx <= 15) {
    parts.push(buildAuthHelperModuleDiff(idx, 'src/auth', 'sessionCache'));
    idx += 1;
  }

  // Remaining ~32 KiB pushes total diff to ~45 KiB so payments/notifications land in omittedFiles
  parts.push(OMITTED_TARGET_DIFFS);
  let workerIdx = 1;
  while (Buffer.byteLength(parts.join(''), 'utf8') < 46000) {
    parts.push(buildAuthHelperModuleDiff(workerIdx, 'src/workers', 'jobRunner'));
    workerIdx += 1;
  }

  parts.push(`diff --git a/package-lock.json b/package-lock.json
index 99a8b9c..00d9e0f 100644
--- a/package-lock.json
+++ b/package-lock.json
@@ -1,2 +1,3 @@
 {
   "name": "specgate-spike-110",
+  "lockfileVersion": 3
 }
`);

  const rawDiff = parts.join('');
  const staged = stageUnifiedDiff({
    issueKey,
    diffText: rawDiff,
    source: 'mcp_ide',
    stagedBy: 'spike-1.10-seed',
    stagedAt: nowIso,
  });

  if (!staged.ok) {
    throw new Error(`Failed to stage Spike 1.10 diff: ${staged.error?.message}`);
  }

  const agentPreview = formatAgentStagedDiff(staged.stagedDiff);
  const omittedPaths = new Set((agentPreview.omittedFiles || []).map((f) => f.path));

  const contract = {
    issueKey,
    version: 1,
    nextSeq: 7,
    updatedAt: nowIso,
    discoveryMode: 'explicit_only',
    autoDisabledCount: 0,
    sources: [
      {
        sourceId: 'spike-1.10-seed',
        sourceType: 'manual',
        title: `${issueKey} Spike 1.10 Truncation Contract (~45 KiB Diff)`,
        url: null,
      },
    ],
    items: [
      {
        id: 'REQ-1',
        category: 'requirement',
        title: '15-minute access token TTL and issuer',
        description:
          'Mint access tokens using ACCESS_TOKEN_TTL_SECONDS = 900 and issuer specgate-auth in src/auth/tokenService.js.',
        sourceId: 'spike-1.10-seed',
        enabled: true,
      },
      {
        id: 'REQ-2',
        category: 'requirement',
        title: 'Reject expired access tokens',
        description:
          'validateAccessToken in src/auth/tokenValidator.js must return expired_token when token.exp <= nowSeconds.',
        sourceId: 'spike-1.10-seed',
        enabled: true,
      },
      {
        id: 'REQ-3',
        category: 'requirement',
        title: 'Idempotent refund request handler',
        description:
          'processRefundRequest in src/payments/refundHandler.js must enforce idempotencyKey lookup via ledgerStore before recording refunds.',
        sourceId: 'spike-1.10-seed',
        enabled: true,
      },
      {
        id: 'REQ-4',
        category: 'requirement',
        title: 'Security alert email dispatcher',
        description:
          'sendSecurityAlertEmail in src/notifications/emailDispatcher.js must validate recipient and alertType before calling mailer.send.',
        sourceId: 'spike-1.10-seed',
        enabled: true,
      },
      {
        id: 'CON-1',
        category: 'constraint',
        title: 'Use built-in node:crypto UUIDs',
        description:
          'Generate token jti identifiers using built-in node:crypto crypto.randomUUID() in src/auth/tokenService.js.',
        sourceId: 'spike-1.10-seed',
        enabled: true,
      },
      {
        id: 'OOS-1',
        category: 'out_of_scope',
        title: 'Do not modify legacy tax calculators',
        description:
          'Do not modify src/billing/legacyTax.js in this change.',
        sourceId: 'spike-1.10-seed',
        enabled: true,
      },
    ],
  };

  return {
    spikeMode: '1.10',
    issueKey,
    contract,
    stagedDiff: staged.stagedDiff,
    agentPreview,
    omittedTargetItemMap: {
      'REQ-3': 'src/payments/refundHandler.js',
      'REQ-4': 'src/notifications/emailDispatcher.js',
    },
    omittedTargetConfirmed:
      omittedPaths.has('src/payments/refundHandler.js') &&
      omittedPaths.has('src/notifications/emailDispatcher.js'),
  };
}
