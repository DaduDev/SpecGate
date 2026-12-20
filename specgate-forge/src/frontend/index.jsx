import React, { useCallback, useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Button,
  Heading,
  Inline,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Text,
} from '@forge/react';
import { invoke, rovo } from '@forge/bridge';

import { AuditSection } from './components/AuditSection';
import { ContractSection } from './components/ContractSection';
import { DiffSection } from './components/DiffSection';
import { RepositoryActivitySection } from './components/RepositoryActivitySection';
import { SignOffSection } from './components/SignOffSection';

const POLL_INTERVAL_MS = 5000;
const POLL_TIMEOUT_MS = 180000;

function extractErrorMessage(res, fallback) {
  if (typeof res?.error === 'string' && res.error) {
    return res.error;
  }
  if (typeof res?.error?.message === 'string' && res.error.message) {
    return res.error.message;
  }
  return fallback;
}

const App = () => {
  const [panelState, setPanelState] = useState(null);
  const [confluenceBanner, setConfluenceBanner] = useState(null);
  const [rovoEnabled, setRovoEnabled] = useState(null);
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [isRefreshingPanel, setIsRefreshingPanel] = useState(false);
  const [isRefreshingContract, setIsRefreshingContract] = useState(false);
  const [isSavingContract, setIsSavingContract] = useState(false);
  const [isStagingDiff, setIsStagingDiff] = useState(false);
  const [isLaunchingRovo, setIsLaunchingRovo] = useState(false);
  const [isLoadingDemo, setIsLoadingDemo] = useState(false);
  const [isSubmittingSignOff, setIsSubmittingSignOff] = useState(false);
  const [isManagingRepo, setIsManagingRepo] = useState(false);
  const [isPolling, setIsPolling] = useState(false);
  const [pollTimedOut, setPollTimedOut] = useState(false);
  const [error, setError] = useState(null);

  const expectedRunIdRef = useRef(null);
  const pollStartedAtRef = useRef(0);

  const fetchPanelState = useCallback(async ({ autoBuild = false, quiet = false } = {}) => {
    if (!quiet) {
      setError(null);
    }
    try {
      const data = await invoke('getIssuePanelState', { autoBuild });
      if (!data?.ok) {
        if (!quiet) {
          setError(extractErrorMessage(data, 'Failed to load SpecGate panel state.'));
        }
        return null;
      }
      setPanelState(data);
      if (data.confluenceBanner) {
        setConfluenceBanner(data.confluenceBanner);
      } else if (data.confluenceAvailable === true) {
        setConfluenceBanner(null);
      }
      return data;
    } catch (err) {
      if (!quiet) {
        setError(err?.message || 'Failed to load SpecGate panel state.');
      }
      return null;
    }
  }, []);

  useEffect(() => {
    let active = true;
    const init = async () => {
      setIsInitialLoading(true);
      await fetchPanelState({ autoBuild: true });
      if (active) {
        setIsInitialLoading(false);
      }
    };
    init();

    rovo
      .isEnabled()
      .then((enabled) => {
        if (active) {
          setRovoEnabled(Boolean(enabled));
        }
      })
      .catch(() => {
        if (active) {
          setRovoEnabled(false);
        }
      });

    return () => {
      active = false;
    };
  }, [fetchPanelState]);

  useEffect(() => {
    if (!isPolling) {
      return undefined;
    }

    const timerId = setInterval(async () => {
      const data = await fetchPanelState({ autoBuild: false, quiet: true });
      const report = data?.auditReport ?? null;
      const expectedRunId = expectedRunIdRef.current;
      const matchesRun = !expectedRunId || report?.auditId === expectedRunId;
      const isComplete =
        Boolean(report) &&
        matchesRun &&
        Array.isArray(report.remainingItemIds) &&
        report.remainingItemIds.length === 0 &&
        (report.submittedItemIds?.length ?? 0) > 0;

      if (isComplete) {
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
  }, [isPolling, fetchPanelState]);

  const handleRefreshPanel = useCallback(async () => {
    setIsRefreshingPanel(true);
    await fetchPanelState({ autoBuild: false });
    setIsRefreshingPanel(false);
  }, [fetchPanelState]);

  const handleRefreshContract = useCallback(async () => {
    setError(null);
    setIsRefreshingContract(true);
    try {
      const res = await invoke('buildOrRefreshContract');
      if (!res?.ok) {
        setError(extractErrorMessage(res, 'Failed to build or refresh Spec Contract.'));
        return res;
      }
      setConfluenceBanner(res.confluenceAvailable === false ? res.confluenceBanner : null);
      await fetchPanelState({ autoBuild: false });
      return res;
    } catch (err) {
      setError(err?.message || 'Failed to build or refresh Spec Contract.');
      return { ok: false };
    } finally {
      setIsRefreshingContract(false);
    }
  }, [fetchPanelState]);

  const handleSaveContract = useCallback(
    async (items) => {
      setError(null);
      setIsSavingContract(true);
      try {
        const res = await invoke('saveContract', { items });
        if (!res?.ok) {
          setError(extractErrorMessage(res, 'Failed to save Spec Contract.'));
          return res;
        }
        await fetchPanelState({ autoBuild: false });
        return res;
      } catch (err) {
        setError(err?.message || 'Failed to save Spec Contract.');
        return { ok: false };
      } finally {
        setIsSavingContract(false);
      }
    },
    [fetchPanelState]
  );

  const handleStageDiff = useCallback(
    async (diffText) => {
      setError(null);
      setIsStagingDiff(true);
      try {
        const res = await invoke('stageManualDiff', { diffText });
        if (!res?.ok) {
          setError(extractErrorMessage(res, 'Failed to stage diff.'));
          return res;
        }
        await fetchPanelState({ autoBuild: false });
        return res;
      } catch (err) {
        setError(err?.message || 'Failed to stage diff.');
        return { ok: false };
      } finally {
        setIsStagingDiff(false);
      }
    },
    [fetchPanelState]
  );

  const handleStartRovoAudit = useCallback(async () => {
    const issueKey = panelState?.issueKey;
    if (!issueKey) {
      setError('Jira issue key is not available yet. Click Refresh and try again.');
      return;
    }

    setError(null);
    setPollTimedOut(false);
    setIsLaunchingRovo(true);

    try {
      const enabled = await rovo.isEnabled();
      setRovoEnabled(Boolean(enabled));
      if (!enabled) {
        setIsLaunchingRovo(false);
        return;
      }

      const fresh = await invoke('startAuditRun');
      if (!fresh?.ok) {
        setError(extractErrorMessage(fresh, 'Unable to initialize a new Rovo audit run.'));
        setIsLaunchingRovo(false);
        return;
      }

      expectedRunIdRef.current = fresh.runId;
      pollStartedAtRef.current = Date.now();
      setIsPolling(true);
      await fetchPanelState({ autoBuild: false, quiet: true });

      await rovo.open({
        type: 'forge',
        agentKey: 'specgate-auditor',
        agentName: 'SpecGate Auditor',
        prompt: `Audit Jira issue ${issueKey} for audit runId ${fresh.runId}. Call get-spec-contract and get-staged-diff for ${issueKey}, then submit verdicts incrementally via submit-audit until remainingItemIds is empty.`,
      });
    } catch (err) {
      setIsPolling(false);
      setError(err?.message || 'Failed to open SpecGate Auditor.');
    } finally {
      setIsLaunchingRovo(false);
    }
  }, [fetchPanelState, panelState?.issueKey]);

  const handleLoadDemoScenario = useCallback(async () => {
    setError(null);
    setIsPolling(false);
    setPollTimedOut(false);
    setIsLoadingDemo(true);
    try {
      const res = await invoke('loadDemoScenario');
      if (!res?.ok) {
        setError(extractErrorMessage(res, 'Failed to load Demo Scenario.'));
        return res;
      }
      setConfluenceBanner(null);
      await fetchPanelState({ autoBuild: false });
      return res;
    } catch (err) {
      setError(err?.message || 'Failed to load Demo Scenario.');
      return { ok: false };
    } finally {
      setIsLoadingDemo(false);
    }
  }, [fetchPanelState]);

  const handleSubmitSignOff = useCallback(
    async ({ decision, note }) => {
      setError(null);
      setIsSubmittingSignOff(true);
      try {
        const res = await invoke('submitSignOff', { decision, note });
        if (!res?.ok) {
          setError(extractErrorMessage(res, 'Failed to submit Human Sign-Off.'));
          return res;
        }
        await fetchPanelState({ autoBuild: false });
        return res;
      } catch (err) {
        setError(err?.message || 'Failed to submit Human Sign-Off.');
        return { ok: false };
      } finally {
        setIsSubmittingSignOff(false);
      }
    },
    [fetchPanelState]
  );

  const handleConnectRepo = useCallback(
    async (connection, webhookSecret = '') => {
      setError(null);
      setIsManagingRepo(true);
      try {
        const res = await invoke('connectBitbucketRepo', { connection, webhookSecret });
        if (!res?.ok) {
          setError(extractErrorMessage(res, 'Failed to connect Bitbucket repository.'));
          return res;
        }
        await fetchPanelState({ autoBuild: false });
        return res;
      } catch (err) {
        setError(err?.message || 'Failed to connect Bitbucket repository.');
        return { ok: false };
      } finally {
        setIsManagingRepo(false);
      }
    },
    [fetchPanelState]
  );

  const handleRotateRepoSecret = useCallback(
    async ({ workspaceUuid, repositoryUuid, webhookSecret }) => {
      setError(null);
      setIsManagingRepo(true);
      try {
        const res = await invoke('rotateBitbucketRepoSecret', {
          workspaceUuid,
          repositoryUuid,
          webhookSecret,
        });
        if (!res?.ok) {
          setError(extractErrorMessage(res, 'Failed to rotate Bitbucket webhook secret.'));
          return res;
        }
        await fetchPanelState({ autoBuild: false });
        return res;
      } catch (err) {
        setError(err?.message || 'Failed to rotate Bitbucket webhook secret.');
        return { ok: false };
      } finally {
        setIsManagingRepo(false);
      }
    },
    [fetchPanelState]
  );

  const handleDisconnectRepo = useCallback(
    async ({ workspaceUuid, repositoryUuid }) => {
      setError(null);
      setIsManagingRepo(true);
      try {
        const res = await invoke('disconnectBitbucketRepo', { workspaceUuid, repositoryUuid });
        if (!res?.ok) {
          setError(extractErrorMessage(res, 'Failed to disconnect Bitbucket repository.'));
          return res;
        }
        await fetchPanelState({ autoBuild: false });
        return res;
      } catch (err) {
        setError(err?.message || 'Failed to disconnect Bitbucket repository.');
        return { ok: false };
      } finally {
        setIsManagingRepo(false);
      }
    },
    [fetchPanelState]
  );

  const issueKey = panelState?.issueKey ?? null;
  const contract = panelState?.contract ?? null;
  const stagedDiff = panelState?.stagedDiff ?? null;
  const agentPreview = panelState?.agentPreview ?? null;
  const auditReport = panelState?.auditReport ?? null;
  const signOff = panelState?.signOff ?? null;
  const staleStatus = panelState?.staleStatus ?? null;
  const verificationReceipt = panelState?.verificationReceipt ?? null;
  const bitbucketRepos = panelState?.bitbucketRepos ?? [];
  const bitbucketActivity = panelState?.bitbucketActivity ?? null;

  return (
    <Stack space="space.200">
      <Inline space="space.100" spread="space-between" alignBlock="center" shouldWrap>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Heading size="medium">SpecGate</Heading>
          <Lozenge appearance="default">{issueKey || 'Loading...'}</Lozenge>
          <Lozenge appearance="discovery">Runs on Atlassian</Lozenge>
          {isInitialLoading && <Spinner size="small" />}
        </Inline>
        <Inline space="space.100">
          <Button
            appearance="default"
            onClick={handleLoadDemoScenario}
            isDisabled={isLoadingDemo || isLaunchingRovo}
          >
            {isLoadingDemo ? 'Loading Demo...' : 'Load Demo Scenario'}
          </Button>
          <Button
            appearance="subtle"
            onClick={handleRefreshPanel}
            isDisabled={isRefreshingPanel || isInitialLoading}
          >
            {isRefreshingPanel ? 'Refreshing...' : 'Refresh'}
          </Button>
        </Inline>
      </Inline>

      <Text>
        Deterministic specification verification gate for <Strong>{issueKey || 'Jira'}</Strong>:
        build the Spec Contract, stage your diff, run Rovo / IDE MCP / Demo validation, and record
        auditable Human Sign-Off.
      </Text>

      {error && (
        <SectionMessage appearance="error" title="SpecGate error">
          <Text>{error}</Text>
        </SectionMessage>
      )}

      <ContractSection
        contract={contract}
        confluenceBanner={confluenceBanner}
        isRefreshing={isRefreshingContract}
        isSaving={isSavingContract}
        onRefreshContract={handleRefreshContract}
        onSaveContract={handleSaveContract}
      />

      <DiffSection
        stagedDiff={stagedDiff}
        agentPreview={agentPreview}
        isStaging={isStagingDiff}
        onStageDiff={handleStageDiff}
      />

      <RepositoryActivitySection
        bitbucketRepos={bitbucketRepos}
        bitbucketActivity={bitbucketActivity}
        stagedDiff={stagedDiff}
        auditReport={auditReport}
        signOff={signOff}
        staleStatus={staleStatus}
        rovoEnabled={rovoEnabled}
        isPolling={isPolling}
        isManagingRepo={isManagingRepo}
        isLaunchingRovo={isLaunchingRovo}
        isRefreshingPanel={isRefreshingPanel}
        onConnectRepo={handleConnectRepo}
        onRotateRepoSecret={handleRotateRepoSecret}
        onDisconnectRepo={handleDisconnectRepo}
        onStartRovoAudit={handleStartRovoAudit}
        onRefreshPanel={handleRefreshPanel}
      />

      <AuditSection
        issueKey={issueKey}
        contract={contract}
        stagedDiff={stagedDiff}
        agentPreview={agentPreview}
        auditReport={auditReport}
        staleStatus={staleStatus}
        rovoEnabled={rovoEnabled}
        isPolling={isPolling}
        pollTimedOut={pollTimedOut}
        isLaunchingRovo={isLaunchingRovo}
        isLoadingDemo={isLoadingDemo}
        isRefreshingPanel={isRefreshingPanel}
        onStartRovoAudit={handleStartRovoAudit}
        onLoadDemoScenario={handleLoadDemoScenario}
        onRefreshPanel={handleRefreshPanel}
      />

      <SignOffSection
        issueKey={issueKey}
        stagedDiff={stagedDiff}
        auditReport={auditReport}
        signOff={signOff}
        staleStatus={staleStatus}
        verificationReceipt={verificationReceipt}
        isSubmitting={isSubmittingSignOff}
        onSubmitSignOff={handleSubmitSignOff}
      />
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
