import React, { useMemo, useState } from 'react';
import {
  Badge,
  Box,
  Button,
  Code,
  Heading,
  Inline,
  Label,
  Lozenge,
  RadioGroup,
  SectionMessage,
  Stack,
  Strong,
  Text,
  TextArea,
} from '@forge/react';

import { computeAuditOverviewSummary } from '../../core/auditOverview.mjs';

const DECISION_OPTIONS = [
  { name: 'decision', value: 'approved', label: 'Approved — Verified and ready to proceed' },
  {
    name: 'decision',
    value: 'changes_requested',
    label: 'Changes Requested — Spec drift or conflicts require fixes',
  },
];

const cardBoxStyle = {
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border',
  borderRadius: 'border.radius',
  padding: 'space.150',
  backgroundColor: 'elevation.surface.raised',
};

const summaryBoxStyle = {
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

export const SignOffSection = ({
  issueKey,
  stagedDiff,
  auditReport,
  signOff,
  staleStatus,
  verificationReceipt,
  isSubmitting,
  onSubmitSignOff,
}) => {
  const [decision, setDecision] = useState('approved');
  const [note, setNote] = useState('');
  const [localError, setLocalError] = useState(null);
  const [signOffSuccess, setSignOffSuccess] = useState(null);
  const [showReceipt, setShowReceipt] = useState(false);

  const hasSubmittedAudit =
    Boolean(auditReport) && (auditReport.submittedItemIds?.length ?? 0) > 0;
  const auditIsStale = Boolean(staleStatus?.auditStale);

  const overview = useMemo(
    () => (auditReport ? computeAuditOverviewSummary(auditReport, staleStatus) : null),
    [auditReport, staleStatus]
  );

  const noteRequired = Boolean(
    decision === 'approved' && overview?.requiresNoteForApproval
  );

  const displayedReceiptIsHistorical = Boolean(
    !verificationReceipt && signOff?.verificationReceipt && (staleStatus?.signOffStale || staleStatus?.auditStale)
  );
  const displayedReceipt =
    signOff && !staleStatus?.signOffStale && signOff.verificationReceipt
      ? signOff.verificationReceipt
      : verificationReceipt || signOff?.verificationReceipt || null;

  const handleSubmit = async () => {
    setLocalError(null);
    setSignOffSuccess(null);

    if (auditIsStale) {
      setLocalError(
        'The current audit report is stale. Re-run the audit before submitting Human Sign-Off.'
      );
      return;
    }

    if (noteRequired && !note.trim()) {
      setLocalError(
        'An explanatory reviewer note is required when approving with unresolved Conflicts or Unverified Evidence.'
      );
      return;
    }

    const res = await onSubmitSignOff({ decision, note });
    if (res?.ok) {
      setNote('');
      setSignOffSuccess(
        `Recorded Human Sign-Off (${res.signOff?.decision}) and posted Jira comment #${res.signOff?.jiraCommentId}.`
      );
    }
  };

  return (
    <Box xcss={cardBoxStyle}>
      <Stack space="space.150">
        <Inline space="space.100" spread="space-between" alignBlock="center" shouldWrap>
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Heading size="small">4. Human Sign-Off &amp; Jira Traceability</Heading>
            {signOff && (
              <Lozenge
                appearance={
                  staleStatus?.signOffStale
                    ? 'moved'
                    : signOff.decision === 'approved'
                      ? 'success'
                      : 'removed'
                }
              >
                {staleStatus?.signOffStale
                  ? 'STALE SIGN-OFF'
                  : signOff.decision === 'approved'
                    ? 'APPROVED'
                    : 'CHANGES REQUESTED'}
              </Lozenge>
            )}
          </Inline>
          {displayedReceipt && (
            <Button
              appearance="subtle"
              spacing="compact"
              onClick={() => setShowReceipt((prev) => !prev)}
            >
              {showReceipt ? 'Hide Verification Receipt' : 'View Verification Receipt'}
            </Button>
          )}
        </Inline>

        {staleStatus?.signOffStale && signOff && (
          <SectionMessage appearance="warning" title="Human Sign-Off is stale">
            <Text>
              {(staleStatus.signOffReasons || []).join(' ')} Review the updated audit results and
              submit a fresh Human Sign-Off. A stale approval is never treated as current.
            </Text>
          </SectionMessage>
        )}

        {signOffSuccess && (
          <SectionMessage appearance="success" title="Traceability comment posted">
            <Text>{signOffSuccess}</Text>
          </SectionMessage>
        )}

        {localError && (
          <SectionMessage appearance="error" title="Sign-Off validation">
            <Text>{localError}</Text>
          </SectionMessage>
        )}

        {!hasSubmittedAudit ? (
          <SectionMessage appearance="information" title="Audit required before Human Sign-Off">
            <Text>
              Run <Strong>Audit with SpecGate Auditor</Strong>, click{' '}
              <Strong>Load Demo Scenario</Strong>, or submit an IDE MCP verification before
              recording Human Sign-Off on {issueKey || 'this issue'}.
            </Text>
          </SectionMessage>
        ) : (
          <Stack space="space.100">
            <Box xcss={summaryBoxStyle}>
              <Stack space="space.075">
                <Heading size="xsmall">Audit Being Evaluated for Sign-Off</Heading>
                <Text>
                  <Strong>Audit Run:</Strong> <Code>{auditReport.auditId}</Code> |{' '}
                  <Strong>Origin:</Strong> <Code>{auditReport.origin}</Code> |{' '}
                  <Strong>Contract:</Strong> v{auditReport.contractVersion} |{' '}
                  <Strong>Staged Diff:</Strong> {stagedDiff?.source || 'unknown'} (
                  <Code>{auditReport.diffStagedAt}</Code>)
                </Text>
                <Inline space="space.100" shouldWrap>
                  <Inline space="space.050" alignBlock="center">
                    <Text>Satisfied:</Text>
                    <Badge appearance="added">{overview.satisfied}</Badge>
                  </Inline>
                  <Inline space="space.050" alignBlock="center">
                    <Text>Drifted:</Text>
                    <Badge appearance="important">{overview.drifted}</Badge>
                  </Inline>
                  <Inline space="space.050" alignBlock="center">
                    <Text>Conflicts:</Text>
                    <Badge appearance="removed">{overview.conflicts}</Badge>
                  </Inline>
                  <Inline space="space.050" alignBlock="center">
                    <Text>Unverified:</Text>
                    <Badge appearance="removed">{overview.unverified}</Badge>
                  </Inline>
                  <Inline space="space.050" alignBlock="center">
                    <Text>Human Confirm:</Text>
                    <Badge appearance="important">{overview.confirmationRequired}</Badge>
                  </Inline>
                </Inline>
              </Stack>
            </Box>

            {auditIsStale && (
              <SectionMessage appearance="warning" title="Sign-Off blocked: Audit is stale">
                <Text>
                  {(staleStatus.auditReasons || []).join(' ')} Re-run the audit on the latest
                  contract and diff before submitting Human Sign-Off.
                </Text>
              </SectionMessage>
            )}

            {!auditIsStale && overview.hasBlockersOrWarnings && (
              <SectionMessage
                appearance={overview.conflicts > 0 ? 'warning' : 'information'}
                title="Outstanding findings require reviewer attention"
              >
                <Text>
                  {overview.conflicts > 0 && `${overview.conflicts} Conflict(s). `}
                  {overview.drifted > 0 && `${overview.drifted} Drifted requirement(s). `}
                  {overview.unverified > 0 && `${overview.unverified} Unverified Evidence item(s). `}
                  {overview.confirmationRequired > 0 &&
                    `${overview.confirmationRequired} item(s) awaiting manual human confirmation. `}
                  {noteRequired
                    ? 'An explanatory reviewer note is required to submit Approved.'
                    : 'Document your confirmation rationale below.'}
                </Text>
              </SectionMessage>
            )}

            <Text>
              <Strong>Gate Decision</Strong>
            </Text>
            <RadioGroup
              name="signoff-decision"
              options={DECISION_OPTIONS}
              value={decision}
              onChange={(e) => {
                setLocalError(null);
                const next = readEventText(e);
                if (next === 'approved' || next === 'changes_requested') {
                  setDecision(next);
                }
              }}
            />

            <Label labelFor="signoff-note">
              {noteRequired
                ? 'Reviewer Note (REQUIRED for approval with unresolved conflicts or unverified findings)'
                : 'Reviewer Note (optional)'}
            </Label>
            <TextArea
              id="signoff-note"
              minimumRows={2}
              placeholder={
                noteRequired
                  ? 'Required: explain why approval is acceptable despite unresolved Conflict / Unverified Evidence findings...'
                  : 'e.g., Confirmed absence-based Drifted item CON-1 is tracked in follow-up ticket.'
              }
              value={note}
              onChange={(e) => {
                setLocalError(null);
                setNote(readEventText(e));
              }}
            />

            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Button
                appearance="primary"
                onClick={handleSubmit}
                isDisabled={isSubmitting || !hasSubmittedAudit || auditIsStale}
              >
                {isSubmitting ? 'Submitting Sign-Off...' : 'Submit Human Sign-Off'}
              </Button>
              <Text>
                Reviewer identity is derived strictly from your Forge session context (never client
                input) and written back as a Jira REST v3 ADF traceability comment.
              </Text>
            </Inline>
          </Stack>
        )}

        {signOff && (
          <SectionMessage
            appearance={
              staleStatus?.signOffStale
                ? 'warning'
                : signOff.decision === 'approved'
                  ? 'success'
                  : 'error'
            }
            title={`Latest Sign-Off${staleStatus?.signOffStale ? ' (STALE)' : ''}: ${
              signOff.decision === 'approved' ? 'APPROVED' : 'CHANGES REQUESTED'
            }`}
          >
            <Stack space="space.050">
              <Text>
                <Strong>Reviewer:</Strong>{' '}
                {signOff.signedOffByDisplayName
                  ? `${signOff.signedOffByDisplayName} (${signOff.signedOffBy})`
                  : signOff.signedOffBy}{' '}
                | <Strong>At:</Strong> {signOff.signedOffAt}
              </Text>
              <Text>
                <Strong>Audit Run:</Strong> <Code>{signOff.auditId}</Code> (origin:{' '}
                <Code>{signOff.auditOrigin}</Code>) | <Strong>Contract:</Strong> v
                {signOff.contractVersion} | <Strong>Diff:</Strong> <Code>{signOff.diffStagedAt}</Code>
              </Text>
              {signOff.jiraCommentId && (
                <Text>
                  <Strong>Jira Comment ID:</Strong> <Code>{signOff.jiraCommentId}</Code>
                </Text>
              )}
              {signOff.note && (
                <Text>
                  <Strong>Note:</Strong> {signOff.note}
                </Text>
              )}
            </Stack>
          </SectionMessage>
        )}

        {showReceipt && displayedReceipt && (
          <Box xcss={summaryBoxStyle}>
            <Stack space="space.075">
              <Inline space="space.100" alignBlock="center" shouldWrap>
                <Heading size="xsmall">
                  Verification Receipt{displayedReceiptIsHistorical ? ' (STALE / HISTORICAL)' : ''}
                </Heading>
                <Lozenge appearance={displayedReceiptIsHistorical ? 'moved' : 'default'}>
                  {displayedReceipt.validatorVersion || 'specgate-validator-v1'}
                </Lozenge>
              </Inline>
              <Text>
                <Strong>Audit Run ID:</Strong> <Code>{displayedReceipt.auditId}</Code> |{' '}
                <Strong>Origin:</Strong> <Code>{displayedReceipt.auditOrigin}</Code> |{' '}
                <Strong>Contract:</Strong> v{displayedReceipt.contractVersion}
              </Text>
              <Text>
                <Strong>Contract SHA-256:</Strong> <Code>{displayedReceipt.contractSha256}</Code>
              </Text>
              <Text>
                <Strong>Staged Diff SHA-256:</Strong> <Code>{displayedReceipt.diffSha256}</Code>
              </Text>
              <Text>
                <Strong>Audited At:</Strong> <Code>{displayedReceipt.auditedAt}</Code> |{' '}
                <Strong>Counts:</Strong> Satisfied {displayedReceipt.counts?.Satisfied ?? 0},
                Drifted {displayedReceipt.counts?.Drifted ?? 0}, Conflict{' '}
                {displayedReceipt.counts?.Conflict ?? 0}, Unverified{' '}
                {displayedReceipt.counts?.['Unverified Evidence'] ?? 0}
              </Text>
              {displayedReceipt.signOff && (
                <Text>
                  <Strong>Sign-Off:</Strong> {displayedReceipt.signOff.decision} by{' '}
                  {displayedReceipt.signOff.signedOffByDisplayName ||
                    displayedReceipt.signOff.signedOffBy}{' '}
                  at <Code>{displayedReceipt.signOff.signedOffAt}</Code>
                </Text>
              )}
              <Text>
                {displayedReceipt.disclaimer ||
                  'SHA-256 fingerprints are traceability aids comparing contract and diff snapshots; they do not constitute an immutable or tamper-proof ledger.'}
              </Text>
            </Stack>
          </Box>
        )}
      </Stack>
    </Box>
  );
};
