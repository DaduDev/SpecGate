import React, { useCallback, useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Button,
  Code,
  Heading,
  Inline,
  Lozenge,
  SectionMessage,
  Stack,
  Strong,
  Text,
} from '@forge/react';
import { invoke, rovo } from '@forge/bridge';

const POLL_INTERVAL_MS = 5000;
const POLL_TIMEOUT_MS = 180000;

const App = () => {
  const [status, setStatus] = useState(null);
  const [rovoEnabled, setRovoEnabled] = useState(null);
  const [isLaunching, setIsLaunching] = useState(false);
  const [isPolling, setIsPolling] = useState(false);
  const [pollTimedOut, setPollTimedOut] = useState(false);
  const [isProbingConfluence, setIsProbingConfluence] = useState(false);
  const [confluenceProbe, setConfluenceProbe] = useState(null);
  const [isProbingTwg, setIsProbingTwg] = useState(false);
  const [twgProbe, setTwgProbe] = useState(null);
  const [isProbingKvs, setIsProbingKvs] = useState(false);
  const [kvsProbe, setKvsProbe] = useState(null);
  const [isProbingComment, setIsProbingComment] = useState(false);
  const [commentProbe, setCommentProbe] = useState(null);
  const [error, setError] = useState(null);

  const pollStartSavedAtRef = useRef(null);
  const pollStartedAtRef = useRef(0);

  const loadStatus = useCallback(async () => {
    setError(null);
    try {
      const data = await invoke('getSpikeStatus');
      setStatus(data);
      return data;
    } catch (err) {
      setError(err?.message || 'Failed to load Spike 1.2 status');
      return null;
    }
  }, []);

  useEffect(() => {
    loadStatus();
    rovo.isEnabled()
      .then((enabled) => setRovoEnabled(Boolean(enabled)))
      .catch((err) => {
        setRovoEnabled(false);
        setError(err?.message || 'Failed to check rovo.isEnabled()');
      });
  }, [loadStatus]);

  useEffect(() => {
    if (!isPolling) {
      return undefined;
    }

    const timerId = setInterval(async () => {
      const data = await loadStatus();
      const latestSavedAt = data?.savedAudit?.savedAt ?? null;
      if (latestSavedAt && latestSavedAt !== pollStartSavedAtRef.current) {
        setIsPolling(false);
        setPollTimedOut(false);
        return;
      }
      if (Date.now() - pollStartedAtRef.current >= POLL_TIMEOUT_MS) {
        setIsPolling(false);
        setPollTimedOut(true);
      }
    }, POLL_INTERVAL_MS);

    return () => clearInterval(timerId);
  }, [isPolling, loadStatus]);

  const handleLaunchRovo = useCallback(async () => {
    const issueKey = status?.issueKey;
    if (!issueKey || issueKey === 'UNKNOWN') {
      setError('Issue key is not available yet. Click Refresh and try again.');
      return;
    }

    setError(null);
    setIsLaunching(true);
    setPollTimedOut(false);

    try {
      const enabled = await rovo.isEnabled();
      setRovoEnabled(Boolean(enabled));
      if (!enabled) {
        setIsLaunching(false);
        return;
      }

      pollStartSavedAtRef.current = status?.savedAudit?.savedAt ?? null;
      pollStartedAtRef.current = Date.now();
      setIsPolling(true);

      await rovo.open({
        type: 'forge',
        agentKey: 'specgate-auditor',
        agentName: 'SpecGate Auditor',
        prompt: `Audit Jira issue ${issueKey}.`,
      });
    } catch (err) {
      setIsPolling(false);
      setError(err?.message || 'Failed to open SpecGate Auditor via rovo.open()');
    } finally {
      setIsLaunching(false);
    }
  }, [status]);

  const handleClear = useCallback(async () => {
    setError(null);
    setIsPolling(false);
    setPollTimedOut(false);
    try {
      await invoke('clearSpikeAudit');
      await loadStatus();
    } catch (err) {
      setError(err?.message || 'Failed to clear saved Spike 1.2 result');
    }
  }, [loadStatus]);

  const handleRunConfluenceProbe = useCallback(async () => {
    setError(null);
    setIsProbingConfluence(true);
    try {
      const probeResult = await invoke('runConfluenceProbe');
      setConfluenceProbe(probeResult);
    } catch (err) {
      setConfluenceProbe({
        ok: true,
        spike: '1.4',
        confluenceAvailable: false,
        jiraOnlyFallback: true,
        reason: err?.message || 'Confluence probe invocation failed',
      });
    } finally {
      setIsProbingConfluence(false);
    }
  }, []);

  const handleRunTwgProbe = useCallback(async () => {
    setError(null);
    setIsProbingTwg(true);
    try {
      const probeResult = await invoke('runTwgProbe');
      setTwgProbe(probeResult);
    } catch (err) {
      setTwgProbe({
        ok: true,
        spike: '1.5',
        twgAvailable: false,
        fallbackLocked: true,
        echoOk: false,
        curatedQueryName: 'jiraWorkItemHierarchy',
        nodeCount: 0,
        errors: [{ message: err?.message || 'TWG probe invocation failed' }],
      });
    } finally {
      setIsProbingTwg(false);
    }
  }, []);

  const handleRunKvsProbe = useCallback(async () => {
    setError(null);
    setIsProbingKvs(true);
    try {
      const probeResult = await invoke('runKvsProbe');
      setKvsProbe(probeResult);
    } catch (err) {
      setKvsProbe({
        ok: false,
        spike: '1.6',
        error: err?.message || 'KVS probe invocation failed',
      });
    } finally {
      setIsProbingKvs(false);
    }
  }, []);

  const handleRunCommentProbe = useCallback(async () => {
    setError(null);
    setIsProbingComment(true);
    try {
      const probeResult = await invoke('runCommentMyselfProbe');
      setCommentProbe(probeResult);
    } catch (err) {
      setCommentProbe({
        ok: false,
        spike: '1.7',
        error: err?.message || 'Spike 1.7 Comment/Myself probe invocation failed',
      });
    } finally {
      setIsProbingComment(false);
    }
  }, []);

  const savedAudit = status?.savedAudit ?? null;
  const stagedDiff = status?.stagedDiff ?? null;
  const verdicts = Array.isArray(savedAudit?.verdicts) ? savedAudit.verdicts : [];
  const diffPreview = typeof stagedDiff?.diff === 'string'
    ? stagedDiff.diff.split(/\r?\n/).filter(Boolean).slice(0, 2).join(' | ').slice(0, 160)
    : '';

  return (
    <Stack space="space.150">
      <Heading size="medium">SpecGate (Spike 1.7)</Heading>

      <Inline space="space.100" alignBlock="center">
        <Text>
          Issue: <Strong>{status?.issueKey ?? 'Loading...'}</Strong>
        </Text>
        <Lozenge appearance={rovoEnabled ? 'success' : rovoEnabled === false ? 'removed' : 'inprogress'}>
          {rovoEnabled === null ? 'Checking Rovo' : rovoEnabled ? 'Rovo Enabled' : 'Rovo Disabled'}
        </Lozenge>
        {isPolling && <Lozenge appearance="inprogress">Polling KVS (5s)</Lozenge>}
      </Inline>

      {rovoEnabled === false && (
        <SectionMessage appearance="warning" title="Rovo is disabled on this site">
          <Text>
            <Code>rovo.isEnabled()</Code> returned false, so <Code>rovo.open()</Code> is disabled.
          </Text>
        </SectionMessage>
      )}

      {pollTimedOut && (
        <SectionMessage appearance="information" title="Polling timed out (3m)">
          <Text>
            No new KVS write detected within 3 minutes. Click Refresh after the agent completes.
          </Text>
        </SectionMessage>
      )}

      {error && (
        <SectionMessage appearance="error" title="Error">
          <Text>{error}</Text>
        </SectionMessage>
      )}

      <Inline space="space.100">
        <Button
          appearance="primary"
          onClick={handleLaunchRovo}
          isDisabled={isLaunching || rovoEnabled !== true || !status?.issueKey}
        >
          {isLaunching ? 'Opening Rovo...' : 'Audit with SpecGate Auditor'}
        </Button>
        <Button
          appearance="default"
          onClick={handleRunConfluenceProbe}
          isDisabled={isProbingConfluence || !status?.issueKey}
        >
          {isProbingConfluence ? 'Probing Confluence...' : 'Run Spike 1.4 Probe'}
        </Button>
        <Button
          appearance="default"
          onClick={handleRunTwgProbe}
          isDisabled={isProbingTwg || !status?.issueKey}
        >
          {isProbingTwg ? 'Probing TWG...' : 'Run Spike 1.5 TWG Probe'}
        </Button>
        <Button
          appearance="default"
          onClick={handleRunKvsProbe}
          isDisabled={isProbingKvs || !status?.issueKey}
        >
          {isProbingKvs ? 'Probing KVS...' : 'Run Spike 1.6 KVS Probe'}
        </Button>
        <Button
          appearance="default"
          onClick={handleRunCommentProbe}
          isDisabled={isProbingComment || !status?.issueKey}
        >
          {isProbingComment ? 'Probing Comment/Myself...' : 'Run Spike 1.7 Comment/Myself Probe'}
        </Button>
        <Button appearance="default" onClick={loadStatus}>
          Refresh
        </Button>
        {savedAudit && (
          <Button appearance="subtle" onClick={handleClear}>
            Clear Saved
          </Button>
        )}
      </Inline>

      <Text>
        Rovo not responding? Check Atlassian Rovo availability or click Refresh after the agent calls submit-audit.
      </Text>

      {commentProbe && (
        <SectionMessage
          appearance={commentProbe.ok ? 'success' : 'warning'}
          title={
            commentProbe.ok
              ? 'Spike 1.7 Comment & /myself Probe Succeeded'
              : 'Spike 1.7 Comment & /myself Probe Issue'
          }
        >
          <Stack space="space.100">
            <Text>
              <Code>/myself</Code>: HTTP <Code>{commentProbe.myself?.status ?? 'n/a'}</Code> | Display Name:{' '}
              <Strong>{commentProbe.myself?.displayName || 'n/a'}</Strong> | Account ID:{' '}
              <Code>{commentProbe.myself?.accountId || 'n/a'}</Code>
            </Text>
            <Text>
              ADF Comment: HTTP <Code>{commentProbe.comment?.status ?? 'n/a'}</Code> | Comment ID:{' '}
              <Strong>{commentProbe.comment?.commentId || 'n/a'}</Strong>
            </Text>
            {commentProbe.myself?.error ? <Text>Myself error: {commentProbe.myself.error}</Text> : null}
            {commentProbe.comment?.error ? <Text>Comment error: {commentProbe.comment.error}</Text> : null}
            {commentProbe.error ? <Text>Error: {commentProbe.error}</Text> : null}
          </Stack>
        </SectionMessage>
      )}

      {kvsProbe && (
        <SectionMessage
          appearance={kvsProbe.ok ? 'success' : 'warning'}
          title={kvsProbe.ok ? 'Spike 1.6 KVS Probe Succeeded' : 'Spike 1.6 KVS Probe Issue'}
        >
          <Stack space="space.100">
            <Text>
              Key: <Code>{kvsProbe.testKey || 'n/a'}</Code> | UTF-8 bytes:{' '}
              <Strong>{kvsProbe.writtenUtf8Bytes ?? 0}</Strong> (chars:{' '}
              <Code>{kvsProbe.writtenCharLength ?? 0}</Code>)
            </Text>
            <Text>
              Read-back match: <Code>{String(Boolean(kvsProbe.readBackMatches))}</Code> | Prefix query:{' '}
              <Code>{String(Boolean(kvsProbe.prefixQueryMatched))}</Code> | Cleaned up:{' '}
              <Code>{String(Boolean(kvsProbe.cleanedUp))}</Code>
            </Text>
            <Text>
              Oversize guard ({kvsProbe.oversizeAttemptedBytes ?? 0} B):{' '}
              <Code>{String(Boolean(kvsProbe.oversizeGuardBlocked))}</Code> (
              <Code>{kvsProbe.oversizeErrorCode || 'none'}</Code>)
            </Text>
            {kvsProbe.error ? <Text>Error: {kvsProbe.error}</Text> : null}
          </Stack>
        </SectionMessage>
      )}

      {twgProbe && (
        <SectionMessage
          appearance={twgProbe.twgAvailable ? 'success' : 'warning'}
          title={
            twgProbe.twgAvailable
              ? 'Spike 1.5 TWG Probe Succeeded'
              : 'Spike 1.5 TWG Unavailable (Fallback Locked)'
          }
        >
          <Stack space="space.100">
            <Text>
              Echo OK: <Code>{String(Boolean(twgProbe.echoOk))}</Code> (HTTP{' '}
              <Code>{twgProbe.echoStatus ?? 'n/a'}</Code>) | Curated:{' '}
              <Code>{twgProbe.curatedQueryName}</Code> (HTTP{' '}
              <Code>{twgProbe.curatedStatus ?? 'n/a'}</Code>)
            </Text>
            <Text>
              ARI: <Code>{twgProbe.workItemAri || 'n/a'}</Code> | Nodes:{' '}
              <Strong>{twgProbe.nodeCount ?? 0}</Strong>
            </Text>
            {Array.isArray(twgProbe.errors) && twgProbe.errors.length > 0 && (
              <Text>
                Errors:{' '}
                <Code>
                  {twgProbe.errors
                    .map((e) => e?.message || JSON.stringify(e))
                    .join('; ')
                    .slice(0, 200)}
                </Code>
              </Text>
            )}
          </Stack>
        </SectionMessage>
      )}

      {confluenceProbe && (
        confluenceProbe.jiraOnlyFallback ? (
          <SectionMessage appearance="warning" title="Confluence unavailable (Jira-only fallback active)">
            <Stack space="space.100">
              <Text>
                Fallback: <Code>jiraOnlyFallback: true</Code> | Confluence available:{' '}
                <Code>false</Code>
              </Text>
              <Text>Reason: {confluenceProbe.reason || 'Confluence not connected or unauthorized'}</Text>
              <Text>
                Remote links: <Strong>{confluenceProbe.remoteLinkCount ?? 0}</Strong> | Extracted page IDs:{' '}
                <Code>{(confluenceProbe.extractedPageIds || []).join(', ') || 'none'}</Code>
              </Text>
            </Stack>
          </SectionMessage>
        ) : (
          <SectionMessage appearance="success" title="Spike 1.4 Confluence Probe Succeeded">
            <Stack space="space.100">
              <Text>
                Remote links: <Strong>{confluenceProbe.remoteLinkCount ?? 0}</Strong> | Extracted page IDs:{' '}
                <Code>{(confluenceProbe.extractedPageIds || []).join(', ') || 'none'}</Code>
              </Text>
              <Text>
                CQL (<Code>type=page</Code>): HTTP <Code>{confluenceProbe.cqlProbe?.status ?? 'n/a'}</Code> | Hits:{' '}
                <Strong>{confluenceProbe.cqlProbe?.cqlHitCount ?? 0}</Strong>
              </Text>
              {confluenceProbe.pageProbe ? (
                <Text>
                  Page v2 (<Code>{confluenceProbe.pageProbe.pageId}</Code>, source:{' '}
                  <Code>{confluenceProbe.pageProbe.source}</Code>): HTTP{' '}
                  <Code>{confluenceProbe.pageProbe.status ?? 'n/a'}</Code> | Storage length:{' '}
                  <Strong>{confluenceProbe.pageProbe.storageFormatLength ?? 0}</Strong> chars
                  {confluenceProbe.pageProbe.title ? ` (${confluenceProbe.pageProbe.title})` : ''}
                </Text>
              ) : (
                <Text>No Confluence page ID found in remote links or CQL results to fetch v2 body.</Text>
              )}
            </Stack>
          </SectionMessage>
        )
      )}

      {stagedDiff ? (
        <SectionMessage appearance="information" title={`Staged Diff (${stagedDiff.source})`}>
          <Stack space="space.100">
            <Text>
              Source: <Code>{stagedDiff.source}</Code> | Staged at: <Code>{stagedDiff.stagedAt}</Code> | Bytes:{' '}
              <Strong>{stagedDiff.diffBytes ?? 0}</Strong>
            </Text>
            {diffPreview ? (
              <Text>
                Preview: <Code>{diffPreview}</Code>
              </Text>
            ) : null}
          </Stack>
        </SectionMessage>
      ) : (
        <Text>No staged diff saved in KVS yet for this issue. Stage via MCP and click Refresh.</Text>
      )}

      {savedAudit ? (
        <SectionMessage appearance="success" title={`Saved KVS Audit (${savedAudit.origin})`}>
          <Stack space="space.100">
            <Text>
              Saved at: <Code>{savedAudit.savedAt}</Code> | Verdicts: <Strong>{savedAudit.verdictCount}</Strong>
            </Text>
            {savedAudit.summary ? <Text>Summary: {savedAudit.summary}</Text> : null}
            {verdicts.map((item, index) => (
              <Text key={`${item?.itemId ?? index}`}>
                <Strong>{item?.itemId ?? `ITEM-${index + 1}`}</Strong> [{item?.verdict ?? 'Unknown'}]{' '}
                {item?.filePath ? <Code>{item.filePath}</Code> : null} — {item?.reason ?? ''}
              </Text>
            ))}
          </Stack>
        </SectionMessage>
      ) : (
        <Text>No Spike 1.2 audit result saved in KVS yet for this issue.</Text>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
