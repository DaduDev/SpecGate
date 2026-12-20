import React, { useState } from 'react';
import {
  Box,
  Button,
  Code,
  DynamicTable,
  Heading,
  Inline,
  Label,
  Lozenge,
  SectionMessage,
  Stack,
  Strong,
  Text,
  TextArea,
} from '@forge/react';

const DIFF_SOURCE_LABELS = {
  manual_paste: 'Manual Paste',
  demo_scenario: 'Demo Scenario',
  mcp_ide: 'External IDE (MCP)',
  bitbucket_push: 'Bitbucket Push',
  bitbucket_pipeline: 'Bitbucket Pipelines',
};

const cardBoxStyle = {
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border',
  borderRadius: 'border.radius',
  padding: 'space.150',
  backgroundColor: 'elevation.surface.raised',
};

const fileTableHead = {
  cells: [
    { key: 'filePath', content: 'File Path', isSortable: false },
    { key: 'added', content: 'Added (+)', isSortable: false },
    { key: 'removed', content: 'Removed (-)', isSortable: false },
  ],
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

export const DiffSection = ({
  stagedDiff,
  agentPreview,
  isStaging,
  onStageDiff,
}) => {
  const [rawDiffText, setRawDiffText] = useState('');
  const [showPasteForm, setShowPasteForm] = useState(false);
  const [localError, setLocalError] = useState(null);
  const [stageNotice, setStageNotice] = useState(null);

  const files = Array.isArray(stagedDiff?.files) ? stagedDiff.files : [];
  const strippedFiles = Array.isArray(stagedDiff?.strippedFiles) ? stagedDiff.strippedFiles : [];
  const omittedFiles = Array.isArray(agentPreview?.omittedFiles) ? agentPreview.omittedFiles : [];

  const fileRows = files.map((file, idx) => ({
    key: `${file.filePath}-${idx}`,
    cells: [
      { key: 'filePath', content: <Code>{file.filePath}</Code> },
      { key: 'added', content: <Lozenge appearance="success">+{file.addedLineCount ?? 0}</Lozenge> },
      { key: 'removed', content: <Lozenge appearance="removed">-{file.removedLineCount ?? 0}</Lozenge> },
    ],
  }));

  const handleSubmitDiff = async () => {
    if (!rawDiffText.trim()) {
      setLocalError('Paste a unified git diff before staging.');
      return;
    }
    setLocalError(null);
    setStageNotice(null);
    const res = await onStageDiff(rawDiffText);
    if (res?.ok) {
      setStageNotice(
        `Staged ${res.summary?.files?.length ?? 0} file(s) (${res.summary?.storedBytes ?? 0} UTF-8 B).`
      );
      setRawDiffText('');
      setShowPasteForm(false);
    }
  };

  return (
    <Box xcss={cardBoxStyle}>
      <Stack space="space.150">
        <Inline space="space.100" spread="space-between" alignBlock="center" shouldWrap>
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Heading size="small">2. Staged Diff</Heading>
            {stagedDiff ? (
              <Lozenge appearance="success">
                {DIFF_SOURCE_LABELS[stagedDiff.source] || stagedDiff.source}
              </Lozenge>
            ) : (
              <Lozenge appearance="default">None staged</Lozenge>
            )}
            {stagedDiff?.truncated && <Lozenge appearance="warning">Truncated (180 KiB cap)</Lozenge>}
          </Inline>
          <Button
            appearance="default"
            onClick={() => {
              setLocalError(null);
              setShowPasteForm((prev) => !prev);
            }}
            isDisabled={isStaging}
          >
            {showPasteForm ? 'Hide Paste Form' : 'Paste Unified Diff'}
          </Button>
        </Inline>

        {stagedDiff?.truncated && (
          <SectionMessage
            appearance="warning"
            title="Staged diff truncated to 180 KiB KVS storage cap"
          >
            <Text>
              Sanitized diff exceeded 184,320 UTF-8 bytes and was cleanly truncated from{' '}
              <Strong>{stagedDiff.originalBytes ?? 0}</Strong> B to{' '}
              <Strong>{stagedDiff.storedBytes ?? 0}</Strong> B.
            </Text>
          </SectionMessage>
        )}

        {agentPreview?.truncated && (
          <SectionMessage
            appearance="information"
            title={`Agent single-shot diff view capped (${omittedFiles.length} file(s) omitted)`}
          >
            <Text>
              Rovo receives a compact lockfile-stripped view ({agentPreview.diffBytes ?? 0} B).
              Omitted files:{' '}
              <Code>
                {omittedFiles
                  .slice(0, 6)
                  .map((f) => `${f.path} (+${f.addedLines})`)
                  .join(', ')}
                {omittedFiles.length > 6 ? ', ...' : ''}
              </Code>
              . Items depending on omitted files are marked Unverified Evidence rather than Drifted.
            </Text>
          </SectionMessage>
        )}

        {stageNotice && (
          <SectionMessage appearance="success" title="Diff staged">
            <Text>{stageNotice}</Text>
          </SectionMessage>
        )}

        {localError && (
          <SectionMessage appearance="error" title="Diff input error">
            <Text>{localError}</Text>
          </SectionMessage>
        )}

        {stagedDiff ? (
          <Stack space="space.100">
            <Text>
              <Strong>Staged At:</Strong> {stagedDiff.stagedAt} | <Strong>Files:</Strong>{' '}
              {files.length} | <Strong>Stored Size:</Strong> {stagedDiff.storedBytes ?? 0} B
              (original {stagedDiff.originalBytes ?? 0} B)
            </Text>
            {strippedFiles.length > 0 && (
              <Text>
                <Strong>Stripped lockfiles/binaries/bloat:</Strong>{' '}
                <Code>{strippedFiles.join(', ')}</Code>
              </Text>
            )}
            {fileRows.length > 0 && (
              <DynamicTable
                head={fileTableHead}
                rows={fileRows}
                rowsPerPage={6}
                isFixedSize
                label="Staged diff file summary"
              />
            )}
          </Stack>
        ) : (
          <Text>
            No diff staged yet. Paste a unified git diff, push from your IDE via MCP{' '}
            <Code>stage-diff</Code>, or click Load Demo Scenario below.
          </Text>
        )}

        {(showPasteForm || !stagedDiff) && (
          <Stack space="space.100">
            <Label labelFor="manual-diff-textarea">Unified Git Diff (Manual Paste)</Label>
            <TextArea
              id="manual-diff-textarea"
              isMonospaced
              minimumRows={6}
              placeholder={'diff --git a/src/example.js b/src/example.js\n--- a/src/example.js\n+++ b/src/example.js\n@@ -1,2 +1,3 @@\n+const ttlSeconds = 900;'}
              value={rawDiffText}
              onChange={(e) => setRawDiffText(readEventText(e))}
            />
            <Inline space="space.100">
              <Button
                appearance="primary"
                onClick={handleSubmitDiff}
                isDisabled={isStaging || !rawDiffText.trim()}
              >
                {isStaging ? 'Staging Diff...' : 'Stage Diff'}
              </Button>
              {rawDiffText && (
                <Button appearance="subtle" onClick={() => setRawDiffText('')}>
                  Clear
                </Button>
              )}
            </Inline>
          </Stack>
        )}
      </Stack>
    </Box>
  );
};
