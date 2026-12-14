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

  const savedAudit = status?.savedAudit ?? null;
  const stagedDiff = status?.stagedDiff ?? null;
  const verdicts = Array.isArray(savedAudit?.verdicts) ? savedAudit.verdicts : [];
  const diffPreview = typeof stagedDiff?.diff === 'string'
    ? stagedDiff.diff.split(/\r?\n/).filter(Boolean).slice(0, 2).join(' | ').slice(0, 160)
    : '';

  return (
    <Stack space="space.150">
      <Heading size="medium">SpecGate (Spike 1.3)</Heading>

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
