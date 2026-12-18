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
  const [isSeeding, setIsSeeding] = useState(false);
  const [isLaunching, setIsLaunching] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [isPolling, setIsPolling] = useState(false);
  const [pollTimedOut, setPollTimedOut] = useState(false);
  const [seedMessage, setSeedMessage] = useState(null);
  const [error, setError] = useState(null);

  const pollStartAuditedAtRef = useRef(null);
  const pollStartedAtRef = useRef(0);

  const loadStatus = useCallback(async () => {
    setError(null);
    try {
      const data = await invoke('getSpikeStatus');
      setStatus(data);
      return data;
    } catch (err) {
      setError(err?.message || 'Failed to load Spike 1.9/1.10 status');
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
      const report = data?.auditReport ?? null;
      const hasNewSubmission =
        report &&
        report.submittedItemIds?.length > 0 &&
        report.auditedAt !== pollStartAuditedAtRef.current;

      if (hasNewSubmission && report.remainingItemIds?.length === 0) {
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

  const handleSeed = useCallback(
    async (mode) => {
      setError(null);
      setSeedMessage(null);
      setIsPolling(false);
      setPollTimedOut(false);
      setIsSeeding(true);
      try {
        const resolverName = mode === '1.10' ? 'seedSpike110' : 'seedSpike19';
        const res = await invoke(resolverName);
        if (!res?.ok) {
          setError(res?.error || `Failed to seed Spike ${mode}`);
        } else {
          setSeedMessage(
            `Seeded Spike ${res.spikeMode} on ${res.issueKey}: ${res.contractItemCount} items, ` +
              `storedDiff=${res.storedDiffBytes} B, agentPreview=${res.agentPreviewBytes} B ` +
              `(truncated=${String(res.agentTruncated)}, omittedFiles=${res.omittedFilesCount}), runId=${res.runId}`
          );
        }
        await loadStatus();
      } catch (err) {
        setError(err?.message || `Failed to seed Spike ${mode}`);
      } finally {
        setIsSeeding(false);
      }
    },
    [loadStatus]
  );

  const handleResetRun = useCallback(async () => {
    setError(null);
    setIsPolling(false);
    setPollTimedOut(false);
    setIsResetting(true);
    try {
      const res = await invoke('startNewSpikeRun');
      if (!res?.ok) {
        setError(res?.error || 'Failed to allocate a fresh audit run');
      } else {
        setSeedMessage(`Allocated fresh audit run ${res.runId} for Spike ${res.spikeMode}.`);
      }
      await loadStatus();
    } catch (err) {
      setError(err?.message || 'Failed to reset audit run');
    } finally {
      setIsResetting(false);
    }
  }, [loadStatus]);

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

      // If previous run already has submitted items, allocate a fresh runId first so re-audits never collide.
      let activeReport = status?.auditReport ?? null;
      if (!activeReport || (activeReport.submittedItemIds?.length ?? 0) > 0) {
        const fresh = await invoke('startNewSpikeRun');
        if (!fresh?.ok) {
          setError(fresh?.error || 'Seed Spike 1.9 or 1.10 before launching Rovo.');
          setIsLaunching(false);
          return;
        }
        const refreshed = await loadStatus();
        activeReport = refreshed?.auditReport ?? null;
      }

      pollStartAuditedAtRef.current = activeReport?.auditedAt ?? null;
      pollStartedAtRef.current = Date.now();
      setIsPolling(true);

      await rovo.open({
        type: 'forge',
        agentKey: 'specgate-auditor',
        agentName: 'SpecGate Auditor',
        prompt: `Audit Jira issue ${issueKey} against its Spec Contract and staged diff using get-spec-contract, get-staged-diff, and submit-audit.`,
      });
    } catch (err) {
      setIsPolling(false);
      setError(err?.message || 'Failed to open SpecGate Auditor via rovo.open()');
    } finally {
      setIsLaunching(false);
    }
  }, [loadStatus, status]);

  const spikeMode = status?.spikeConfig?.spikeMode ?? 'none';
  const contract = status?.contract ?? null;
  const stagedDiff = status?.stagedDiff ?? null;
  const agentPreview = status?.agentPreview ?? null;
  const auditReport = status?.auditReport ?? null;
  const results = Array.isArray(auditReport?.results) ? auditReport.results : [];
  const counts = auditReport?.counts ?? null;

  return (
    <Stack space="space.150">
      <Heading size="medium">SpecGate (Spikes 1.9 &amp; 1.10 Harness)</Heading>

      <Inline space="space.100" alignBlock="center">
        <Text>
          Issue: <Strong>{status?.issueKey ?? 'Loading...'}</Strong>
        </Text>
        <Lozenge appearance={spikeMode === '1.10' ? 'moved' : spikeMode === '1.9' ? 'inprogress' : 'default'}>
          {spikeMode === 'none' ? 'No Seed' : `Spike ${spikeMode}`}
        </Lozenge>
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
            Click Refresh to inspect partial or completed KVS audit submissions.
          </Text>
        </SectionMessage>
      )}

      {seedMessage && (
        <SectionMessage appearance="information" title="Spike Seed / Run Ready">
          <Text>{seedMessage}</Text>
        </SectionMessage>
      )}

      {error && (
        <SectionMessage appearance="error" title="Error">
          <Text>{error}</Text>
        </SectionMessage>
      )}

      <Inline space="space.100">
        <Button
          appearance="default"
          onClick={() => handleSeed('1.9')}
          isDisabled={isSeeding || !status?.issueKey}
        >
          {isSeeding ? 'Seeding...' : 'Seed Spike 1.9 (12 items / ~15 KiB)'}
        </Button>
        <Button
          appearance="default"
          onClick={() => handleSeed('1.10')}
          isDisabled={isSeeding || !status?.issueKey}
        >
          {isSeeding ? 'Seeding...' : 'Seed Spike 1.10 (~45 KiB Truncated)'}
        </Button>
        <Button
          appearance="primary"
          onClick={handleLaunchRovo}
          isDisabled={isLaunching || rovoEnabled !== true || !contract || !stagedDiff}
        >
          {isLaunching ? 'Opening Rovo...' : 'Audit with SpecGate Auditor'}
        </Button>
        <Button
          appearance="default"
          onClick={handleResetRun}
          isDisabled={isResetting || !contract || !stagedDiff}
        >
          {isResetting ? 'Resetting...' : 'Reset Audit Run'}
        </Button>
        <Button appearance="subtle" onClick={loadStatus}>
          Refresh
        </Button>
      </Inline>

      <Text>
        Rovo not responding? Click Refresh after Rovo calls <Code>submit-audit</Code>, or inspect <Code>forge logs -e development</Code>.
      </Text>

      {contract && stagedDiff ? (
        <SectionMessage
          appearance={agentPreview?.truncated ? 'warning' : 'information'}
          title={`Seeded Contract (${contract.items?.length ?? 0} items) & Staged Diff`}
        >
          <Stack space="space.075">
            <Text>
              Stored Diff: <Strong>{stagedDiff.storedBytes ?? 0}</Strong> B (original {stagedDiff.originalBytes ?? 0} B) | Stripped:{' '}
              <Code>{(stagedDiff.strippedFiles || []).join(', ') || 'none'}</Code>
            </Text>
            <Text>
              Agent <Code>get-staged-diff</Code>: <Strong>{agentPreview?.diffBytes ?? 0}</Strong> B | Truncated:{' '}
              <Code>{String(Boolean(agentPreview?.truncated))}</Code> | Omitted files:{' '}
              <Strong>{agentPreview?.omittedFiles?.length ?? 0}</Strong>
            </Text>
            {agentPreview?.omittedFiles?.length > 0 && (
              <Text>
                Omitted paths:{' '}
                <Code>
                  {agentPreview.omittedFiles
                    .slice(0, 5)
                    .map((f) => `${f.path}(+${f.addedLines})`)
                    .join(', ')}
                  {agentPreview.omittedFiles.length > 5 ? ', ...' : ''}
                </Code>
              </Text>
            )}
          </Stack>
        </SectionMessage>
      ) : (
        <Text>No Spike 1.9 or 1.10 dataset seeded yet for this issue.</Text>
      )}

      {auditReport ? (
        <SectionMessage
          appearance={auditReport.remainingItemIds?.length === 0 ? 'success' : 'information'}
          title={`Audit Run ${auditReport.auditId} (calls: ${status?.callCount ?? 0})`}
        >
          <Stack space="space.075">
            <Text>
              Submitted: <Strong>{auditReport.submittedItemIds?.length ?? 0}</Strong> | Remaining:{' '}
              <Code>{(auditReport.remainingItemIds || []).join(', ') || 'none'}</Code>
            </Text>
            {counts && (
              <Text>
                Counts — Satisfied: <Strong>{counts.Satisfied ?? 0}</Strong> | Drifted:{' '}
                <Strong>{counts.Drifted ?? 0}</Strong> | Conflict: <Strong>{counts.Conflict ?? 0}</Strong> | Unverified Evidence:{' '}
                <Strong>{counts['Unverified Evidence'] ?? 0}</Strong>
              </Text>
            )}
            {results.map((item) => (
              <Text key={item.itemId}>
                <Strong>{item.itemId}</Strong> [{item.displayStatus}]
                {item.filePath ? ` (${item.filePath}${item.lineRange ? `:${item.lineRange}` : ''})` : ''}
                {item.validationError ? ` — Validation: ${item.validationError}` : item.reason ? ` — ${item.reason}` : ''}
              </Text>
            ))}
          </Stack>
        </SectionMessage>
      ) : null}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
