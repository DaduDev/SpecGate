import React, { useMemo, useState } from 'react';
import {
  Box,
  Button,
  Code,
  Heading,
  Inline,
  Label,
  Link,
  Lozenge,
  SectionMessage,
  Stack,
  Strong,
  Text,
  Textfield,
} from '@forge/react';

import { computeAuditOverviewSummary } from '../../core/auditOverview.mjs';

const ACTIVITY_STATUS_META = {
  waiting: { label: 'Waiting for first push', appearance: 'default' },
  push_detected: { label: 'Push received', appearance: 'inprogress' },
  fetching_diff: { label: 'Authenticating request', appearance: 'inprogress' },
  sanitizing_diff: { label: 'Diff processing', appearance: 'inprogress' },
  diff_staged: { label: 'Diff staged', appearance: 'inprogress' },
  ready_for_audit: { label: 'Ready for audit', appearance: 'moved' },
  audit_running: { label: 'Audit running', appearance: 'inprogress' },
  audit_complete: { label: 'Audit complete', appearance: 'success' },
  audit_attention_required: { label: 'Audit requires human attention', appearance: 'removed' },
  unmatched_issue: { label: 'Unmatched push', appearance: 'moved' },
  ambiguous_issue: { label: 'Ambiguous Jira issue', appearance: 'moved' },
  permission_missing: { label: 'Repository permission/configuration issue', appearance: 'removed' },
  diff_unavailable: { label: 'Diff unavailable', appearance: 'removed' },
  duplicate_ignored: { label: 'Duplicate event ignored', appearance: 'default' },
  older_push_ignored: { label: 'Older push ignored', appearance: 'default' },
  requires_human_review: { label: 'Manual review required (force push/ordering)', appearance: 'moved' },
  invalid_signature: { label: 'Invalid signature', appearance: 'removed' },
  payload_too_large: { label: 'Oversized diff rejected', appearance: 'removed' },
  pipeline_failed: { label: 'Pipeline request failed', appearance: 'removed' },
  files_omitted: { label: 'Files omitted', appearance: 'moved' },
};

const cardBoxStyle = {
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border',
  borderRadius: 'border.radius',
  padding: 'space.150',
  backgroundColor: 'elevation.surface.raised',
};

const rowBoxStyle = {
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border',
  borderRadius: 'border.radius',
  padding: 'space.100',
  backgroundColor: 'elevation.surface',
};

function readEventText(eventOrValue) {
  if (typeof eventOrValue === 'string') {
    return eventOrValue;
  }
  if (eventOrValue && typeof eventOrValue.target?.value === 'string') {
    return eventOrValue.target.value;
  }
  return '';
}

function isSafeBitbucketUrl(url) {
  return typeof url === 'string' && /^https:\/\/bitbucket\.org\//i.test(url);
}

function deriveEffectiveActivityStatus({
  bitbucketRepos,
  bitbucketActivity,
  stagedDiff,
  auditReport,
  staleStatus,
  isPolling,
}) {
  if (isPolling) {
    return 'audit_running';
  }
  if (bitbucketActivity?.status) {
    const raw = bitbucketActivity.status;
    if (
      (raw === 'ready_for_audit' || raw === 'diff_staged') &&
      auditReport &&
      !staleStatus?.auditStale
    ) {
      const overview = computeAuditOverviewSummary(auditReport, staleStatus);
      return overview.hasBlockersOrWarnings ? 'audit_attention_required' : 'audit_complete';
    }
    return raw;
  }
  if (
    stagedDiff?.source === 'bitbucket_pipeline' ||
    stagedDiff?.source === 'bitbucket_push'
  ) {
    if (stagedDiff.truncated) {
      return 'files_omitted';
    }
    if (auditReport && !staleStatus?.auditStale) {
      const overview = computeAuditOverviewSummary(auditReport, staleStatus);
      return overview.hasBlockersOrWarnings ? 'audit_attention_required' : 'audit_complete';
    }
    return 'ready_for_audit';
  }
  const activeRepos = Array.isArray(bitbucketRepos)
    ? bitbucketRepos.filter((r) => r.status === 'connected')
    : [];
  if (activeRepos.length === 0) {
    return 'not_connected';
  }
  if (!activeRepos.some((r) => r.secretConfigured)) {
    return 'pipeline_config_required';
  }
  return 'waiting';
}

export const RepositoryActivitySection = ({
  bitbucketRepos = [],
  bitbucketActivity,
  stagedDiff,
  auditReport,
  signOff,
  staleStatus,
  rovoEnabled,
  isPolling,
  isManagingRepo,
  isLaunchingRovo,
  isRefreshingPanel,
  onConnectRepo,
  onRotateRepoSecret,
  onDisconnectRepo,
  onStartRovoAudit,
  onRefreshPanel,
}) => {
  const [showConnectForm, setShowConnectForm] = useState(false);
  const [workspaceUuid, setWorkspaceUuid] = useState('');
  const [workspaceSlug, setWorkspaceSlug] = useState('');
  const [repositoryUuid, setRepositoryUuid] = useState('');
  const [repositorySlug, setRepositorySlug] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [repoUrl, setRepoUrl] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [rotatingKey, setRotatingKey] = useState(null);
  const [rotatedSecret, setRotatedSecret] = useState('');
  const [localError, setLocalError] = useState(null);
  const [connectNotice, setConnectNotice] = useState(null);

  const repos = Array.isArray(bitbucketRepos) ? bitbucketRepos : [];
  const connectedRepos = repos.filter((r) => r.status === 'connected');
  const connectedCount = connectedRepos.length;

  const provenance =
    bitbucketActivity?.provenance || stagedDiff?.bitbucketProvenance || null;
  const diffSummary = bitbucketActivity?.diffSummary || null;

  const effectiveStatusKey = useMemo(
    () =>
      deriveEffectiveActivityStatus({
        bitbucketRepos: repos,
        bitbucketActivity,
        stagedDiff,
        auditReport,
        staleStatus,
        isPolling,
      }),
    [repos, bitbucketActivity, stagedDiff, auditReport, staleStatus, isPolling]
  );

  const statusMeta =
    effectiveStatusKey === 'not_connected'
      ? { label: 'Repository not connected', appearance: 'default' }
      : effectiveStatusKey === 'pipeline_config_required'
        ? { label: 'Pipeline configuration required', appearance: 'moved' }
        : ACTIVITY_STATUS_META[effectiveStatusKey] || ACTIVITY_STATUS_META.waiting;

  const isPipelineStaged =
    stagedDiff?.source === 'bitbucket_pipeline' ||
    bitbucketActivity?.source === 'bitbucket_pipeline';
  const showNewPushBanner =
    Boolean(provenance) &&
    isPipelineStaged &&
    (staleStatus?.auditStale || staleStatus?.signOffStale || !auditReport);

  const canAuditLatestPush =
    rovoEnabled === true &&
    Boolean(stagedDiff) &&
    !isLaunchingRovo;

  const handleConnectSubmit = async () => {
    setLocalError(null);
    setConnectNotice(null);
    if (!workspaceUuid.trim() || !repositoryUuid.trim() || !repositorySlug.trim()) {
      setLocalError('Workspace UUID, Repository UUID, and Repository Slug are required.');
      return;
    }
    if (webhookSecret.trim() && webhookSecret.trim().length < 32) {
      setLocalError('Webhook HMAC secret must be at least 32 characters (e.g., openssl rand -hex 32).');
      return;
    }
    const res = await onConnectRepo(
      {
        workspaceUuid: workspaceUuid.trim(),
        workspaceSlug: workspaceSlug.trim() || null,
        repositoryUuid: repositoryUuid.trim(),
        repositorySlug: repositorySlug.trim(),
        displayName: displayName.trim() || repositorySlug.trim(),
        url: repoUrl.trim() || null,
      },
      webhookSecret.trim()
    );
    if (res?.ok) {
      setConnectNotice(
        `Connected repository ${res.connection?.displayName || repositorySlug}.${
          res.connection?.secretConfigured ? ' Encrypted HMAC secret saved.' : ' Add a webhook secret to enable Pipeline ingestion.'
        }`
      );
      setWorkspaceUuid('');
      setWorkspaceSlug('');
      setRepositoryUuid('');
      setRepositorySlug('');
      setDisplayName('');
      setRepoUrl('');
      setWebhookSecret('');
      setShowConnectForm(false);
    }
  };

  const handleRotateSubmit = async (repo) => {
    setLocalError(null);
    setConnectNotice(null);
    if (rotatedSecret.trim().length < 32) {
      setLocalError('New webhook HMAC secret must be at least 32 characters.');
      return;
    }
    const res = await onRotateRepoSecret({
      workspaceUuid: repo.workspaceUuid,
      repositoryUuid: repo.repositoryUuid,
      webhookSecret: rotatedSecret.trim(),
    });
    if (res?.ok) {
      setConnectNotice(`Rotated encrypted HMAC secret for ${repo.displayName || repo.repositorySlug}.`);
      setRotatedSecret('');
      setRotatingKey(null);
    }
  };

  return (
    <Box xcss={cardBoxStyle}>
      <Stack space="space.150">
        <Inline space="space.100" spread="space-between" alignBlock="center" shouldWrap>
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Heading size="small">Repository Activity (Bitbucket Pipelines)</Heading>
            <Lozenge appearance={statusMeta.appearance}>{statusMeta.label}</Lozenge>
            <Lozenge appearance={connectedCount > 0 ? 'inprogress' : 'default'}>
              {connectedCount} Repo(s) Connected
            </Lozenge>
          </Inline>
          <Inline space="space.100" shouldWrap>
            <Button
              appearance="default"
              spacing="compact"
              onClick={() => {
                setLocalError(null);
                setShowConnectForm((prev) => !prev);
              }}
              isDisabled={isManagingRepo}
            >
              {showConnectForm ? 'Cancel' : 'Connect Repository'}
            </Button>
            <Button
              appearance="subtle"
              spacing="compact"
              onClick={onRefreshPanel}
              isDisabled={isRefreshingPanel}
            >
              {isRefreshingPanel ? 'Refreshing...' : 'Refresh'}
            </Button>
          </Inline>
        </Inline>

        <SectionMessage
          appearance="information"
          title="Stage 1: Bitbucket Pipelines → Static Forge Web Trigger"
        >
          <Text>
            SpecGate accepts signed cumulative <Code>feature/*</Code> diffs pushed from Bitbucket
            Cloud Pipelines to its <Strong>static</Strong> Forge Web Trigger (zero external
            backends or egress). Native <Code>avi:bitbucket:push:repository</Code> triggers remain
            inactive. Configure <Code>SPECGATE_WEBTRIGGER_URL</Code> and{' '}
            <Code>SPECGATE_WEBTRIGGER_SECRET</Code> as secured Bitbucket repository variables (see{' '}
            <Code>docs/bitbucket-pipelines-setup.md</Code>). Admin privileges are verified
            server-side.
          </Text>
        </SectionMessage>

        {showNewPushBanner && (
          <SectionMessage
            appearance="warning"
            title="New push detected — re-audit required"
          >
            <Text>
              A newer diff from <Code>{provenance.branch}</Code> was staged via Bitbucket
              Pipelines. Any prior audit and Human Sign-Off are now stale until you click{' '}
              <Strong>Audit Latest Push</Strong>.
            </Text>
          </SectionMessage>
        )}

        {connectNotice && (
          <SectionMessage appearance="success" title="Repository updated">
            <Text>{connectNotice}</Text>
          </SectionMessage>
        )}

        {localError && (
          <SectionMessage appearance="error" title="Repository connection error">
            <Text>{localError}</Text>
          </SectionMessage>
        )}

        {showConnectForm && (
          <Box xcss={rowBoxStyle}>
            <Stack space="space.100">
              <Heading size="xsmall">Connect Bitbucket Cloud Repository (Admin Only)</Heading>
              <Label labelFor="bb-ws-uuid">Workspace UUID (required)</Label>
              <Textfield
                id="bb-ws-uuid"
                placeholder="{4c16a397-8e48-479c-8ca2-442e46c90570}"
                value={workspaceUuid}
                onChange={(e) => setWorkspaceUuid(readEventText(e))}
              />
              <Label labelFor="bb-ws-slug">Workspace Slug (optional)</Label>
              <Textfield
                id="bb-ws-slug"
                placeholder="my-team-workspace"
                value={workspaceSlug}
                onChange={(e) => setWorkspaceSlug(readEventText(e))}
              />
              <Label labelFor="bb-repo-uuid">Repository UUID (required)</Label>
              <Textfield
                id="bb-repo-uuid"
                placeholder="{15a31549-1cff-45dc-9d0d-310114c5038b}"
                value={repositoryUuid}
                onChange={(e) => setRepositoryUuid(readEventText(e))}
              />
              <Label labelFor="bb-repo-slug">Repository Slug (required)</Label>
              <Textfield
                id="bb-repo-slug"
                placeholder="specgate-service"
                value={repositorySlug}
                onChange={(e) => setRepositorySlug(readEventText(e))}
              />
              <Label labelFor="bb-display-name">Display Name (optional)</Label>
              <Textfield
                id="bb-display-name"
                placeholder="SpecGate Service"
                value={displayName}
                onChange={(e) => setDisplayName(readEventText(e))}
              />
              <Label labelFor="bb-repo-url">Repository URL (optional)</Label>
              <Textfield
                id="bb-repo-url"
                placeholder="https://bitbucket.org/my-team/specgate-service"
                value={repoUrl}
                onChange={(e) => setRepoUrl(readEventText(e))}
              />
              <Label labelFor="bb-webhook-secret">
                Webhook HMAC Secret (one-time entry, min 32 chars — stored encrypted in KVS Secret Store)
              </Label>
              <Textfield
                id="bb-webhook-secret"
                type="password"
                placeholder="Paste output of: openssl rand -hex 32"
                value={webhookSecret}
                onChange={(e) => setWebhookSecret(readEventText(e))}
              />
              <Inline space="space.100">
                <Button
                  appearance="primary"
                  onClick={handleConnectSubmit}
                  isDisabled={isManagingRepo}
                >
                  {isManagingRepo ? 'Saving...' : 'Save Repository Connection'}
                </Button>
                <Button appearance="subtle" onClick={() => setShowConnectForm(false)}>
                  Cancel
                </Button>
              </Inline>
            </Stack>
          </Box>
        )}

        {repos.length > 0 && (
          <Stack space="space.075">
            {repos.map((repo) => {
              const repoKey = `${repo.workspaceUuid}:${repo.repositoryUuid}`;
              const isRotating = rotatingKey === repoKey;
              return (
                <Box key={repoKey} xcss={rowBoxStyle}>
                  <Stack space="space.075">
                    <Inline space="space.100" spread="space-between" alignBlock="center" shouldWrap>
                      <Stack space="space.025">
                        <Inline space="space.075" alignBlock="center" shouldWrap>
                          <Strong>{repo.displayName || repo.repositorySlug}</Strong>
                          <Lozenge
                            appearance={
                              repo.status === 'connected'
                                ? 'inprogress'
                                : repo.status === 'permission_missing'
                                  ? 'removed'
                                  : 'default'
                            }
                          >
                            {repo.status}
                          </Lozenge>
                          <Lozenge appearance={repo.secretConfigured ? 'success' : 'moved'}>
                            {repo.secretConfigured ? 'Secret Configured' : 'Secret Missing'}
                          </Lozenge>
                        </Inline>
                        <Text>
                          <Code>{repo.repositorySlug}</Code> ({repo.repositoryUuid})
                          {isSafeBitbucketUrl(repo.url) && (
                            <>
                              {' | '}
                              <Link href={repo.url} openNewTab>
                                Open repository
                              </Link>
                            </>
                          )}
                        </Text>
                      </Stack>
                      {repo.status !== 'disconnected' && (
                        <Inline space="space.075">
                          <Button
                            appearance="default"
                            spacing="compact"
                            onClick={() => {
                              setLocalError(null);
                              setRotatedSecret('');
                              setRotatingKey(isRotating ? null : repoKey);
                            }}
                            isDisabled={isManagingRepo}
                          >
                            {isRotating ? 'Cancel' : 'Rotate Secret'}
                          </Button>
                          <Button
                            appearance="subtle"
                            spacing="compact"
                            onClick={() =>
                              onDisconnectRepo({
                                workspaceUuid: repo.workspaceUuid,
                                repositoryUuid: repo.repositoryUuid,
                              })
                            }
                            isDisabled={isManagingRepo}
                          >
                            Disconnect
                          </Button>
                        </Inline>
                      )}
                    </Inline>
                    {isRotating && (
                      <Inline space="space.100" alignBlock="end" shouldWrap>
                        <Textfield
                          id={`bb-rotate-${repo.repositoryUuid}`}
                          type="password"
                          placeholder="New secret (min 32 chars)"
                          value={rotatedSecret}
                          onChange={(e) => setRotatedSecret(readEventText(e))}
                        />
                        <Button
                          appearance="primary"
                          spacing="compact"
                          onClick={() => handleRotateSubmit(repo)}
                          isDisabled={isManagingRepo}
                        >
                          Save New Secret
                        </Button>
                      </Inline>
                    )}
                  </Stack>
                </Box>
              );
            })}
          </Stack>
        )}

        {provenance ? (
          <Box xcss={rowBoxStyle}>
            <Stack space="space.075">
              <Inline space="space.075" alignBlock="center" shouldWrap>
                <Strong>{provenance.repositoryDisplayName || provenance.repositorySlug}</Strong>
                <Lozenge appearance="default">{provenance.branch}</Lozenge>
                {provenance.afterSha && <Code>{provenance.afterSha.slice(0, 12)}</Code>}
                {isPipelineStaged && <Lozenge appearance="inprogress">bitbucket_pipeline</Lozenge>}
                {provenance.forced && <Lozenge appearance="moved">Forced Push</Lozenge>}
                {provenance.rebased && <Lozenge appearance="moved">Rebased</Lozenge>}
                {provenance.truncatedCommits && <Lozenge appearance="moved">Commits Truncated</Lozenge>}
              </Inline>

              {provenance.commitMessages?.length > 0 && (
                <Text>
                  <Strong>Latest Commit:</Strong> {provenance.commitMessages[0]}
                </Text>
              )}

              <Text>
                <Strong>Author:</Strong> {provenance.actor || 'Unknown'} |{' '}
                <Strong>Committed At:</Strong> <Code>{provenance.pushTimestamp || 'N/A'}</Code> |{' '}
                <Strong>Commits in Snapshot:</Strong>{' '}
                {provenance.commitCount ?? provenance.commitHashes?.length ?? 0}
              </Text>

              {diffSummary && (
                <Text>
                  <Strong>Files Changed:</Strong> {diffSummary.filesCount ?? 0} |{' '}
                  <Strong>Lines:</Strong> +{diffSummary.addedLines ?? 0} / -
                  {diffSummary.removedLines ?? 0} | <Strong>Truncated:</Strong>{' '}
                  {diffSummary.truncated ? 'Yes (180 KiB cap)' : 'No'}
                </Text>
              )}

              {bitbucketActivity?.message && (
                <Text>{bitbucketActivity.message}</Text>
              )}

              <Text>
                <Strong>Audit Status:</Strong>{' '}
                {auditReport
                  ? staleStatus?.auditStale
                    ? 'Stale (re-audit required)'
                    : `${auditReport.auditId} (${auditReport.origin})`
                  : 'Not yet audited'}{' '}
                | <Strong>Sign-Off Status:</Strong>{' '}
                {signOff
                  ? staleStatus?.signOffStale
                    ? 'Stale'
                    : signOff.decision.toUpperCase()
                  : 'None'}
              </Text>

              <Inline space="space.100" alignBlock="center" shouldWrap>
                {isSafeBitbucketUrl(provenance.commitUrl) && (
                  <Text>
                    <Link href={provenance.commitUrl} openNewTab>
                      View commit in Bitbucket
                    </Link>
                  </Text>
                )}
                <Button
                  appearance="primary"
                  spacing="compact"
                  onClick={onStartRovoAudit}
                  isDisabled={!canAuditLatestPush}
                >
                  Audit Latest Push
                </Button>
                <Text>
                  Incoming pushes auto-stage diffs only—AI auditing and Human Sign-Off always
                  require explicit user action.
                </Text>
              </Inline>
            </Stack>
          </Box>
        ) : (
          <Text>
            No Bitbucket pipeline activity recorded for this issue yet. Use one Jira issue key per
            feature branch (e.g., <Code>feature/KAN-123-user-auth</Code>).
          </Text>
        )}
      </Stack>
    </Box>
  );
};
