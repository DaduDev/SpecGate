import React, { useMemo, useState } from 'react';
import {
  Badge,
  Box,
  Button,
  Code,
  CodeBlock,
  EmptyState,
  Heading,
  Inline,
  Link,
  Lozenge,
  ProgressBar,
  SectionMessage,
  Stack,
  Strong,
  Text,
} from '@forge/react';

import { computeAuditOverviewSummary } from '../../core/auditOverview.mjs';

const ORIGIN_LABELS = {
  rovo: 'Rovo Agent (origin: rovo)',
  'ide-self-audit': 'External IDE MCP (origin: ide-self-audit)',
  sample: 'Demo Scenario (origin: sample)',
};

const ORIGIN_APPEARANCES = {
  rovo: 'inprogress',
  'ide-self-audit': 'discovery',
  sample: 'moved',
};

const VERDICT_APPEARANCES = {
  Satisfied: 'success',
  Drifted: 'moved',
  Conflict: 'removed',
  'Unverified Evidence': 'removed',
};

const CATEGORY_ORDER = ['requirement', 'constraint', 'edge_case', 'out_of_scope'];

const CATEGORY_GROUP_TITLES = {
  requirement: 'Requirements',
  constraint: 'Constraints',
  edge_case: 'Edge Cases',
  out_of_scope: 'Out of Scope',
};

const CATEGORY_APPEARANCES = {
  requirement: 'inprogress',
  constraint: 'moved',
  edge_case: 'discovery',
  out_of_scope: 'default',
};

const cardBoxStyle = {
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border',
  borderRadius: 'border.radius',
  padding: 'space.150',
  backgroundColor: 'elevation.surface.raised',
};

const metricBoxStyle = {
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border',
  borderRadius: 'border.radius',
  padding: 'space.100',
  backgroundColor: 'elevation.surface',
};

const itemRowStyle = {
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border',
  borderRadius: 'border.radius',
  padding: 'space.100',
  backgroundColor: 'elevation.surface',
};

const inspectorBoxStyle = {
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border.information',
  borderRadius: 'border.radius',
  padding: 'space.150',
  backgroundColor: 'elevation.surface.sunken',
};

const hintBoxStyle = {
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border.information',
  borderRadius: 'border.radius',
  padding: 'space.100',
  backgroundColor: 'color.background.information',
};

function isSafeWebUrl(url) {
  return (
    typeof url === 'string' &&
    /^https?:\/\//i.test(url) &&
    !/\/rest\/api\/\d+\//i.test(url)
  );
}

function getEvidenceBadge(item) {
  if (item.proposedVerdict === 'Missing') {
    return { label: 'Missing Verdict', appearance: 'removed' };
  }
  if (item.confirmationRequired) {
    return {
      label: item.verdict === 'Drifted' ? 'Absence — Confirm' : 'No Change — Confirm',
      appearance: 'moved',
    };
  }
  if (item.evidenceValid === false) {
    if (item.proposedVerdict === 'Unverified Evidence') {
      return { label: 'Unverified / Omitted', appearance: 'moved' };
    }
    return { label: 'Citation Downgraded', appearance: 'removed' };
  }
  return { label: 'Citation Verified', appearance: 'success' };
}

function getSectionOverviewTitle(auditReport, overview) {
  return `Audit Run ${auditReport.auditId} — ${overview.statusLabel}`;
}

export const AuditSection = ({
  issueKey,
  contract,
  stagedDiff,
  agentPreview,
  auditReport,
  staleStatus,
  rovoEnabled,
  isPolling,
  pollTimedOut,
  isLaunchingRovo,
  isLoadingDemo,
  isRefreshingPanel,
  onStartRovoAudit,
  onLoadDemoScenario,
  onRefreshPanel,
}) => {
  const [expandedIds, setExpandedIds] = useState({});
  const [filterMode, setFilterMode] = useState('all');

  const contractItemsById = useMemo(() => {
    const map = {};
    for (const item of contract?.items || []) {
      if (item?.id) {
        map[item.id] = item;
      }
    }
    return map;
  }, [contract]);

  const sourcesById = useMemo(() => {
    const map = {};
    for (const src of contract?.sources || []) {
      if (src?.sourceId) {
        map[src.sourceId] = src;
      }
    }
    return map;
  }, [contract]);

  const enabledItemsCount = Array.isArray(contract?.items)
    ? contract.items.filter((item) => item && item.enabled !== false).length
    : 0;
  const canLaunchRovo =
    rovoEnabled === true &&
    enabledItemsCount > 0 &&
    Boolean(stagedDiff) &&
    !isLaunchingRovo &&
    !isLoadingDemo;

  const results = Array.isArray(auditReport?.results) ? auditReport.results : [];
  const remainingItemIds = Array.isArray(auditReport?.remainingItemIds)
    ? auditReport.remainingItemIds
    : [];
  const omittedFiles = Array.isArray(agentPreview?.omittedFiles) ? agentPreview.omittedFiles : [];

  const overview = useMemo(
    () => (auditReport ? computeAuditOverviewSummary(auditReport, staleStatus) : null),
    [auditReport, staleStatus]
  );

  const filteredResults = useMemo(() => {
    if (filterMode === 'attention') {
      return results.filter(
        (r) =>
          r.verdict !== 'Satisfied' ||
          r.confirmationRequired === true ||
          r.evidenceValid === false
      );
    }
    if (filterMode === 'satisfied') {
      return results.filter((r) => r.verdict === 'Satisfied' && !r.confirmationRequired);
    }
    return results;
  }, [results, filterMode]);

  const groupedResults = useMemo(() => {
    const groups = [];
    for (const category of CATEGORY_ORDER) {
      const items = filteredResults.filter((r) => r.category === category);
      if (items.length > 0) {
        groups.push({
          category,
          title: CATEGORY_GROUP_TITLES[category] || category,
          items,
        });
      }
    }
    const known = new Set(CATEGORY_ORDER);
    const other = filteredResults.filter((r) => !known.has(r.category));
    if (other.length > 0) {
      groups.push({ category: 'other', title: 'Other Items', items: other });
    }
    return groups;
  }, [filteredResults]);

  const toggleExpand = (itemId) => {
    setExpandedIds((prev) => ({
      ...prev,
      [itemId]: !prev[itemId],
    }));
  };

  const handleExpandAll = () => {
    const next = {};
    for (const item of filteredResults) {
      next[item.itemId] = true;
    }
    setExpandedIds(next);
  };

  const handleCollapseAll = () => {
    setExpandedIds({});
  };

  const completionRatio =
    overview && overview.totalCount > 0
      ? Math.min(1, overview.submittedCount / overview.totalCount)
      : 0;

  return (
    <Box xcss={cardBoxStyle}>
      <Stack space="space.150">
        <Inline space="space.100" spread="space-between" alignBlock="center" shouldWrap>
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Heading size="small">3. Deterministic Audit &amp; Coverage Matrix</Heading>
            <Lozenge
              appearance={
                rovoEnabled === true
                  ? 'success'
                  : rovoEnabled === false
                    ? 'removed'
                    : 'inprogress'
              }
            >
              {rovoEnabled === null
                ? 'Checking Rovo'
                : rovoEnabled
                  ? 'Rovo Enabled'
                  : 'Rovo Disabled'}
            </Lozenge>
            {isPolling && <Lozenge appearance="inprogress">Polling KVS (5s)</Lozenge>}
          </Inline>
          <Inline space="space.100" shouldWrap>
            <Button
              appearance="primary"
              onClick={onStartRovoAudit}
              isDisabled={!canLaunchRovo}
            >
              {isLaunchingRovo ? 'Opening Rovo...' : 'Audit with SpecGate Auditor'}
            </Button>
            <Button
              appearance="default"
              onClick={onLoadDemoScenario}
              isDisabled={isLoadingDemo || isLaunchingRovo}
            >
              {isLoadingDemo ? 'Loading Demo...' : 'Load Demo Scenario'}
            </Button>
            <Button
              appearance="subtle"
              onClick={onRefreshPanel}
              isDisabled={isRefreshingPanel}
            >
              {isRefreshingPanel ? 'Refreshing...' : 'Refresh'}
            </Button>
          </Inline>
        </Inline>

        {rovoEnabled === false && (
          <SectionMessage appearance="warning" title="Rovo Agent is unavailable on this site">
            <Text>
              <Code>rovo.isEnabled()</Code> returned false, so SpecGate Auditor cannot be launched
              here. Use <Strong>Load Demo Scenario</Strong> or submit verified findings from an
              external IDE via Forge MCP (<Code>submit-verification</Code>).
            </Text>
          </SectionMessage>
        )}

        {pollTimedOut && (
          <SectionMessage appearance="information" title="Polling stopped after 3 minutes">
            <Text>
              Background polling timed out waiting for all items. Click <Strong>Refresh</Strong> to
              inspect partial or late Rovo submissions.
            </Text>
          </SectionMessage>
        )}

        {staleStatus?.auditStale && (
          <SectionMessage appearance="warning" title="Audit report is stale">
            <Text>
              {(staleStatus.auditReasons || []).join(' ')} Re-run{' '}
              <Strong>Audit with SpecGate Auditor</Strong>, click{' '}
              <Strong>Load Demo Scenario</Strong>, or push an updated IDE verification via MCP.
            </Text>
          </SectionMessage>
        )}

        {rovoEnabled !== false && (
          <Box xcss={hintBoxStyle}>
            <Text>
              <Strong>Rovo not responding?</Strong> Click <Strong>Load Demo Scenario</Strong> to
              run an instant end-to-end deterministic audit on {issueKey || 'this issue'}, or push a
              diff and call <Code>submit-verification</Code> from your IDE via Forge MCP and click{' '}
              <Strong>Refresh</Strong>.
            </Text>
          </Box>
        )}

        {!auditReport ? (
          <EmptyState
            header="No audit report yet"
            description="Stage a unified diff and launch SpecGate Auditor, push verdicts via IDE MCP, or load the one-click Demo Scenario to inspect the Requirement Coverage Matrix."
            primaryAction={
              <Button appearance="primary" onClick={onLoadDemoScenario} isDisabled={isLoadingDemo}>
                {isLoadingDemo ? 'Loading Demo...' : 'Load Demo Scenario'}
              </Button>
            }
          />
        ) : (
          <Stack space="space.150">
            <SectionMessage
              appearance={overview.appearance}
              title={getSectionOverviewTitle(auditReport, overview)}
            >
              <Stack space="space.100">
                <Inline space="space.100" alignBlock="center" shouldWrap>
                  <Lozenge appearance={ORIGIN_APPEARANCES[auditReport.origin] || 'default'}>
                    {ORIGIN_LABELS[auditReport.origin] || auditReport.origin}
                  </Lozenge>
                  <Lozenge appearance={overview.isComplete ? 'inprogress' : 'moved'}>
                    {overview.isComplete
                      ? `Complete (${overview.submittedCount}/${overview.totalCount})`
                      : `Partial (${overview.submittedCount}/${overview.totalCount})`}
                  </Lozenge>
                  {overview.confirmationRequired > 0 && (
                    <Lozenge appearance="moved">
                      {overview.confirmationRequired} Require Human Confirm
                    </Lozenge>
                  )}
                  {overview.downgraded > 0 && (
                    <Lozenge appearance="removed">
                      {overview.downgraded} Citation(s) Downgraded
                    </Lozenge>
                  )}
                </Inline>

                <Text>
                  <Strong>Contract:</Strong> v{auditReport.contractVersion} |{' '}
                  <Strong>Diff Source:</Strong> {stagedDiff?.source || 'unknown'} (
                  <Code>{auditReport.diffStagedAt}</Code>) | <Strong>Audited:</Strong>{' '}
                  <Code>{auditReport.auditedAt}</Code>
                </Text>

                {auditReport.summary && <Text>{auditReport.summary}</Text>}

                <Stack space="space.050">
                  <Text>
                    <Strong>Audit Coverage Progress:</Strong> {overview.submittedCount} of{' '}
                    {overview.totalCount} enabled requirement(s) submitted
                  </Text>
                  <ProgressBar
                    value={completionRatio}
                    ariaLabel="Audit coverage progress"
                    appearance={
                      overview.hasBlockersOrWarnings
                        ? 'default'
                        : overview.isComplete
                          ? 'success'
                          : 'default'
                    }
                  />
                </Stack>

                <Inline space="space.100" shouldWrap>
                  <Box xcss={metricBoxStyle}>
                    <Inline space="space.050" alignBlock="center">
                      <Text>Total Enabled:</Text>
                      <Badge appearance="primary">{overview.totalCount}</Badge>
                    </Inline>
                  </Box>
                  <Box xcss={metricBoxStyle}>
                    <Inline space="space.050" alignBlock="center">
                      <Text>Satisfied:</Text>
                      <Badge appearance="added">{overview.satisfied}</Badge>
                    </Inline>
                  </Box>
                  <Box xcss={metricBoxStyle}>
                    <Inline space="space.050" alignBlock="center">
                      <Text>Drifted:</Text>
                      <Badge appearance="important">{overview.drifted}</Badge>
                    </Inline>
                  </Box>
                  <Box xcss={metricBoxStyle}>
                    <Inline space="space.050" alignBlock="center">
                      <Text>Conflicts:</Text>
                      <Badge appearance="removed">{overview.conflicts}</Badge>
                    </Inline>
                  </Box>
                  <Box xcss={metricBoxStyle}>
                    <Inline space="space.050" alignBlock="center">
                      <Text>Unverified Evidence:</Text>
                      <Badge appearance="removed">{overview.unverified}</Badge>
                    </Inline>
                  </Box>
                </Inline>

                <Text>
                  <Strong>Trust boundary:</Strong> SpecGate validates that cited code snippets
                  exist verbatim on added (<Code>+</Code>) diff lines and computes line ranges on
                  the backend. A matching snippet verifies <Strong>citation integrity only</Strong>—it
                  is not proof of semantic correctness or successful test execution.
                </Text>
              </Stack>
            </SectionMessage>

            {remainingItemIds.length > 0 && (
              <SectionMessage
                appearance="warning"
                title={`${remainingItemIds.length} active item(s) missing submitted verdicts`}
              >
                <Text>
                  Items with no submitted verdict are automatically surfaced as{' '}
                  <Strong>Unverified Evidence</Strong>: <Code>{remainingItemIds.join(', ')}</Code>
                </Text>
              </SectionMessage>
            )}

            {agentPreview?.truncated && omittedFiles.length > 0 && (
              <SectionMessage
                appearance="warning"
                title={`Uninspected omitted files (${omittedFiles.length})`}
              >
                <Text>
                  The single-shot agent diff ceiling excluded these file(s) from AI inspection:{' '}
                  <Code>
                    {omittedFiles
                      .slice(0, 8)
                      .map((f) => `${f.path} (+${f.addedLines})`)
                      .join(', ')}
                    {omittedFiles.length > 8 ? `, +${omittedFiles.length - 8} more` : ''}
                  </Code>
                  . Requirements depending on omitted files are surfaced as{' '}
                  <Strong>Unverified Evidence</Strong>—never classified as <Strong>Drifted</Strong>{' '}
                  merely because the AI could not inspect them.
                </Text>
              </SectionMessage>
            )}

            <Inline space="space.100" spread="space-between" alignBlock="center" shouldWrap>
              <Inline space="space.075" alignBlock="center" shouldWrap>
                <Strong>Requirement Coverage Matrix</Strong>
                <Button
                  appearance={filterMode === 'all' ? 'primary' : 'subtle'}
                  spacing="compact"
                  onClick={() => setFilterMode('all')}
                >
                  All ({results.length})
                </Button>
                <Button
                  appearance={filterMode === 'attention' ? 'primary' : 'subtle'}
                  spacing="compact"
                  onClick={() => setFilterMode('attention')}
                >
                  Needs Attention (
                  {
                    results.filter(
                      (r) =>
                        r.verdict !== 'Satisfied' ||
                        r.confirmationRequired === true ||
                        r.evidenceValid === false
                    ).length
                  }
                  )
                </Button>
                <Button
                  appearance={filterMode === 'satisfied' ? 'primary' : 'subtle'}
                  spacing="compact"
                  onClick={() => setFilterMode('satisfied')}
                >
                  Verified Satisfied (
                  {
                    results.filter((r) => r.verdict === 'Satisfied' && !r.confirmationRequired)
                      .length
                  }
                  )
                </Button>
              </Inline>
              <Inline space="space.075">
                <Button appearance="subtle" spacing="compact" onClick={handleExpandAll}>
                  Expand All
                </Button>
                <Button appearance="subtle" spacing="compact" onClick={handleCollapseAll}>
                  Collapse All
                </Button>
              </Inline>
            </Inline>

            {groupedResults.length === 0 ? (
              <Text>No requirements match the selected filter.</Text>
            ) : (
              <Stack space="space.150">
                {groupedResults.map((group) => (
                  <Stack key={group.category} space="space.075">
                    <Inline space="space.075" alignBlock="center">
                      <Heading size="xsmall">{group.title}</Heading>
                      <Lozenge appearance={CATEGORY_APPEARANCES[group.category] || 'default'}>
                        {group.items.length}
                      </Lozenge>
                    </Inline>

                    <Stack space="space.075">
                      {group.items.map((item) => {
                        const contractItem = contractItemsById[item.itemId] || null;
                        const source = contractItem?.sourceId
                          ? sourcesById[contractItem.sourceId] || null
                          : null;
                        const evidenceBadge = getEvidenceBadge(item);
                        const isExpanded = Boolean(expandedIds[item.itemId]);
                        const proposedDiffers =
                          item.proposedVerdict &&
                          item.proposedVerdict !== item.verdict &&
                          item.proposedVerdict !== 'Missing';
                        const location = item.filePath
                          ? `${item.filePath}${item.lineRange ? `:${item.lineRange}` : ''}`
                          : null;

                        return (
                          <Box key={item.itemId} xcss={itemRowStyle}>
                            <Stack space="space.100">
                              <Inline
                                space="space.100"
                                spread="space-between"
                                alignBlock="center"
                                shouldWrap
                              >
                                <Inline space="space.075" alignBlock="center" shouldWrap>
                                  <Strong>{item.itemId}</Strong>
                                  <Lozenge
                                    appearance={VERDICT_APPEARANCES[item.verdict] || 'default'}
                                  >
                                    {item.displayStatus || item.verdict}
                                  </Lozenge>
                                  <Lozenge appearance={evidenceBadge.appearance}>
                                    {evidenceBadge.label}
                                  </Lozenge>
                                  {item.confirmationRequired && (
                                    <Lozenge appearance="moved">Human Confirm Required</Lozenge>
                                  )}
                                </Inline>
                                <Button
                                  appearance="subtle"
                                  spacing="compact"
                                  onClick={() => toggleExpand(item.itemId)}
                                >
                                  {isExpanded ? 'Hide Evidence' : 'Inspect Evidence'}
                                </Button>
                              </Inline>

                              <Inline space="space.100" alignBlock="center" shouldWrap>
                                <Strong>
                                  {contractItem?.title || item.itemId}
                                </Strong>
                                <Text>
                                  AI proposed:{' '}
                                  <Code>{item.proposedVerdict || 'Unknown'}</Code>
                                  {proposedDiffers ? ' (downgraded by backend validator)' : ''}
                                </Text>
                              </Inline>

                              {isExpanded && (
                                <Box xcss={inspectorBoxStyle}>
                                  <Stack space="space.150">
                                    <Stack space="space.050">
                                      <Heading size="xsmall">Requirement Context</Heading>
                                      <Text>
                                        {contractItem?.description ||
                                          'Original requirement description unavailable (item may have been removed from the active contract).'}
                                      </Text>
                                      <Text>
                                        <Strong>Source:</Strong>{' '}
                                        {source ? (
                                          isSafeWebUrl(source.url) ? (
                                            <Link href={source.url} openNewTab>
                                              {source.title || source.sourceId}
                                            </Link>
                                          ) : (
                                            `${source.title || source.sourceId} (${source.sourceType})`
                                          )
                                        ) : (
                                          contractItem?.sourceId || 'Unknown'
                                        )}
                                      </Text>
                                    </Stack>

                                    <Stack space="space.050">
                                      <Heading size="xsmall">1. AI Interpretation</Heading>
                                      <Text>
                                        <Strong>Proposed Verdict:</Strong>{' '}
                                        <Code>{item.proposedVerdict || 'Missing'}</Code>
                                      </Text>
                                      <Text>
                                        <Strong>Reasoning:</Strong>{' '}
                                        {item.reason ||
                                          (item.proposedVerdict === 'Missing'
                                            ? 'No verdict was submitted for this requirement yet.'
                                            : 'No rationale provided by the agent.')}
                                      </Text>
                                    </Stack>

                                    <Stack space="space.050">
                                      <Heading size="xsmall">
                                        2. Deterministic Citation Validation
                                      </Heading>
                                      <Inline space="space.075" alignBlock="center" shouldWrap>
                                        <Lozenge appearance={evidenceBadge.appearance}>
                                          {evidenceBadge.label}
                                        </Lozenge>
                                        <Text>
                                          <Strong>Final Verdict:</Strong>{' '}
                                          {item.displayStatus || item.verdict}
                                        </Text>
                                      </Inline>
                                      <Text>
                                        <Strong>File Path:</Strong>{' '}
                                        {item.filePath ? <Code>{item.filePath}</Code> : 'None cited'}
                                        {' | '}
                                        <Strong>Backend Line Range:</Strong>{' '}
                                        {item.lineRange ? (
                                          <Code>{item.lineRange}</Code>
                                        ) : (
                                          'None (not matched)'
                                        )}
                                      </Text>
                                      {location && item.snippet ? (
                                        <CodeBlock text={item.snippet} showLineNumbers={false} />
                                      ) : item.snippet ? (
                                        <Text>
                                          <Strong>Submitted Snippet:</Strong>{' '}
                                          <Code>{item.snippet}</Code>
                                        </Text>
                                      ) : null}
                                      {item.validationError && (
                                        <SectionMessage
                                          appearance={
                                            item.proposedVerdict === 'Missing'
                                              ? 'information'
                                              : 'warning'
                                          }
                                          title="Deterministic validator note"
                                        >
                                          <Text>{item.validationError}</Text>
                                        </SectionMessage>
                                      )}
                                    </Stack>

                                    <Stack space="space.050">
                                      <Heading size="xsmall">3. Human Confirmation</Heading>
                                      <Text>
                                        {item.confirmationRequired
                                          ? item.verdict === 'Drifted'
                                            ? 'Confirmation REQUIRED: No code snippet was cited because this requirement appears absent from the staged diff. Confirm manually whether it belongs in this change.'
                                            : 'Confirmation REQUIRED: No staged change touched this out-of-scope area. Confirm manually that excluded code was not indirectly affected.'
                                          : 'Citation integrity check completed deterministically. Human review is still required for semantic correctness and test verification.'}
                                      </Text>
                                    </Stack>
                                  </Stack>
                                </Box>
                              )}
                            </Stack>
                          </Box>
                        );
                      })}
                    </Stack>
                  </Stack>
                ))}
              </Stack>
            )}
          </Stack>
        )}
      </Stack>
    </Box>
  );
};
