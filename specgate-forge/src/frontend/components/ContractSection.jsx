import React, { useEffect, useState } from 'react';
import {
  Badge,
  Box,
  Button,
  Heading,
  Inline,
  Label,
  Link,
  Lozenge,
  SectionMessage,
  Select,
  Stack,
  Strong,
  Text,
  TextArea,
  Textfield,
  Toggle,
} from '@forge/react';

const CATEGORY_OPTIONS = [
  { label: 'Requirement', value: 'requirement' },
  { label: 'Constraint', value: 'constraint' },
  { label: 'Edge Case', value: 'edge_case' },
  { label: 'Out of Scope', value: 'out_of_scope' },
];

const CATEGORY_PREFIXES = {
  requirement: 'REQ',
  constraint: 'CON',
  edge_case: 'EDGE',
  out_of_scope: 'OOS',
};

const CATEGORY_LABELS = {
  requirement: 'Requirement',
  constraint: 'Constraint',
  edge_case: 'Edge Case',
  out_of_scope: 'Out of Scope',
};

const CATEGORY_APPEARANCES = {
  requirement: 'inprogress',
  constraint: 'moved',
  edge_case: 'discovery',
  out_of_scope: 'default',
};

const DISCOVERY_MODE_LABELS = {
  teamwork_graph: 'Teamwork Graph',
  fallback_cql: 'Confluence CQL Fallback',
  explicit_only: 'Jira + Explicit Links',
  demo_scenario: 'Demo Scenario',
};

const cardBoxStyle = {
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border',
  borderRadius: 'border.radius',
  padding: 'space.150',
  backgroundColor: 'elevation.surface.raised',
};

const itemRowStyle = {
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

function readSelectValue(optionOrEvent, fallbackValue) {
  if (typeof optionOrEvent === 'string') {
    return optionOrEvent;
  }
  if (optionOrEvent && typeof optionOrEvent.value === 'string') {
    return optionOrEvent.value;
  }
  if (optionOrEvent && typeof optionOrEvent.target?.value === 'string') {
    return optionOrEvent.target.value;
  }
  return fallbackValue;
}

function buildTitleFromDescription(description) {
  const cleaned = String(description || '').trim().replace(/\s+/g, ' ');
  if (cleaned.length <= 72) {
    return cleaned;
  }
  return `${cleaned.slice(0, 69).trim()}...`;
}

export const ContractSection = ({
  contract,
  confluenceBanner,
  isRefreshing,
  isSaving,
  onRefreshContract,
  onSaveContract,
}) => {
  const [draftItems, setDraftItems] = useState([]);
  const [draftNextSeq, setDraftNextSeq] = useState(1);
  const [isDirty, setIsDirty] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newCategory, setNewCategory] = useState('requirement');
  const [newTitle, setNewTitle] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [editingItemId, setEditingItemId] = useState(null);
  const [editCategory, setEditCategory] = useState('requirement');
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [localError, setLocalError] = useState(null);
  const [saveNotice, setSaveNotice] = useState(null);

  useEffect(() => {
    const items = Array.isArray(contract?.items) ? contract.items : [];
    setDraftItems(items);
    const highestSuffix = items.reduce((max, item) => {
      const match = typeof item?.id === 'string' ? item.id.match(/-(\d+)$/) : null;
      return Math.max(max, match ? Number(match[1]) : 0);
    }, 0);
    setDraftNextSeq(Math.max(contract?.nextSeq ?? 1, highestSuffix + 1));
    setIsDirty(false);
    setEditingItemId(null);
    setLocalError(null);
  }, [contract]);

  const enabledCount = draftItems.filter((item) => item && item.enabled !== false).length;
  const totalCount = draftItems.length;
  const sources = Array.isArray(contract?.sources) ? contract.sources : [];
  const discoveryLabel =
    DISCOVERY_MODE_LABELS[contract?.discoveryMode] || contract?.discoveryMode || 'Not built';

  const handleToggleItem = (itemId) => {
    setSaveNotice(null);
    setDraftItems((prev) =>
      prev.map((item) =>
        item.id === itemId ? { ...item, enabled: item.enabled === false } : item
      )
    );
    setIsDirty(true);
  };

  const handleDeleteItem = (itemId) => {
    setSaveNotice(null);
    setDraftItems((prev) => prev.filter((item) => item.id !== itemId));
    if (editingItemId === itemId) {
      setEditingItemId(null);
    }
    setIsDirty(true);
  };

  const handleStartEdit = (item) => {
    setLocalError(null);
    setSaveNotice(null);
    setEditingItemId(item.id);
    setEditCategory(item.category || 'requirement');
    setEditTitle(item.title || '');
    setEditDescription(item.description || '');
  };

  const handleApplyEdit = () => {
    const trimmedDesc = editDescription.trim();
    if (!trimmedDesc) {
      setLocalError('Description is required when editing a Spec Contract item.');
      return;
    }
    const trimmedTitle = editTitle.trim() || buildTitleFromDescription(trimmedDesc);
    setLocalError(null);
    setDraftItems((prev) =>
      prev.map((item) =>
        item.id === editingItemId
          ? {
              ...item,
              category: editCategory,
              title: trimmedTitle,
              description: trimmedDesc,
            }
          : item
      )
    );
    setEditingItemId(null);
    setIsDirty(true);
  };

  const handleAddItem = () => {
    const trimmedDesc = newDescription.trim();
    if (!trimmedDesc) {
      setLocalError('Enter a verifiable description before adding a Spec Contract item.');
      return;
    }
    const prefix = CATEGORY_PREFIXES[newCategory] || 'REQ';
    const nextId = `${prefix}-${draftNextSeq}`;
    const trimmedTitle = newTitle.trim() || buildTitleFromDescription(trimmedDesc);

    setLocalError(null);
    setSaveNotice(null);
    setDraftItems((prev) => [
      ...prev,
      {
        id: nextId,
        category: newCategory,
        title: trimmedTitle,
        description: trimmedDesc,
        sourceId: 'manual',
        enabled: true,
      },
    ]);
    setDraftNextSeq((prev) => prev + 1);
    setNewTitle('');
    setNewDescription('');
    setShowAddForm(false);
    setIsDirty(true);
  };

  const handleSave = async () => {
    setLocalError(null);
    setSaveNotice(null);
    const res = await onSaveContract(draftItems);
    if (res?.ok) {
      setSaveNotice(`Saved Spec Contract v${res.contract?.version ?? ''}.`);
      setIsDirty(false);
    }
  };

  return (
    <Box xcss={cardBoxStyle}>
      <Stack space="space.150">
        <Inline space="space.100" spread="space-between" alignBlock="center" shouldWrap>
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Heading size="small">1. Spec Contract</Heading>
            {contract && <Lozenge appearance="inprogress">v{contract.version}</Lozenge>}
            {contract && <Lozenge appearance="default">{discoveryLabel}</Lozenge>}
            <Inline space="space.050" alignBlock="center">
              <Text>Active:</Text>
              <Badge appearance="primary">{enabledCount}</Badge>
              <Text>/ {totalCount}</Text>
            </Inline>
            {isDirty && <Lozenge appearance="moved">Unsaved edits</Lozenge>}
          </Inline>
          <Inline space="space.100" shouldWrap>
            <Button
              appearance="default"
              onClick={() => {
                setLocalError(null);
                setShowAddForm((prev) => !prev);
              }}
              isDisabled={isRefreshing || isSaving}
            >
              {showAddForm ? 'Cancel Add' : 'Add Item'}
            </Button>
            <Button
              appearance="default"
              onClick={onRefreshContract}
              isDisabled={isRefreshing || isSaving}
            >
              {isRefreshing ? 'Building...' : 'Refresh / Build Contract'}
            </Button>
            <Button
              appearance="primary"
              onClick={handleSave}
              isDisabled={!isDirty || isSaving || isRefreshing}
            >
              {isSaving ? 'Saving...' : 'Save Contract'}
            </Button>
          </Inline>
        </Inline>

        {confluenceBanner && (
          <SectionMessage
            appearance="warning"
            title="Confluence context unavailable (Jira-only mode)"
          >
            <Text>
              {confluenceBanner} Deterministic Jira-issue extraction and manual contract editing
              remain fully available.
            </Text>
          </SectionMessage>
        )}

        {!confluenceBanner &&
          contract?.discoveryDiagnostics?.confluenceAvailable === true &&
          contract?.discoveryMode === 'explicit_only' && (
            <SectionMessage
              appearance="information"
              title="Confluence connected — no matching pages found"
            >
              <Text>
                SpecGate searched Confluence via explicit links and CQL fallback, but found no
                matching specification pages for this issue. Link a PRD/ADR to this Jira issue or
                add items manually below.
              </Text>
            </SectionMessage>
          )}

        {(contract?.autoDisabledCount ?? 0) > 0 && (
          <SectionMessage
            appearance="information"
            title={`${contract.autoDisabledCount} item(s) auto-disabled`}
          >
            <Text>
              SpecGate caps initial active items at 15 and defaults ADR Consequences to disabled.
              Toggle any item on and click Save Contract to include it in the next audit.
            </Text>
          </SectionMessage>
        )}

        {saveNotice && (
          <SectionMessage appearance="success" title="Contract saved">
            <Text>{saveNotice}</Text>
          </SectionMessage>
        )}

        {localError && (
          <SectionMessage appearance="error" title="Contract input error">
            <Text>{localError}</Text>
          </SectionMessage>
        )}

        {sources.length > 0 && (
          <Text>
            <Strong>Sources:</Strong>{' '}
            {sources.map((s, idx) => (
              <React.Fragment key={s.sourceId}>
                {idx > 0 ? ' • ' : ''}
                {typeof s.url === 'string' &&
                /^https?:\/\//i.test(s.url) &&
                !/\/rest\/api\/\d+\//i.test(s.url) ? (
                  <Link href={s.url} openNewTab>
                    {s.title || s.sourceId} ({s.sourceType})
                  </Link>
                ) : (
                  `${s.title || s.sourceId} (${s.sourceType})`
                )}
              </React.Fragment>
            ))}
          </Text>
        )}

        {showAddForm && (
          <Box xcss={itemRowStyle}>
            <Stack space="space.100">
              <Heading size="xsmall">Add Spec Contract Item</Heading>
              <Label labelFor="new-item-category">Category</Label>
              <Select
                inputId="new-item-category"
                options={CATEGORY_OPTIONS}
                value={CATEGORY_OPTIONS.find((opt) => opt.value === newCategory)}
                onChange={(opt) => setNewCategory(readSelectValue(opt, 'requirement'))}
              />
              <Label labelFor="new-item-title">Title (optional)</Label>
              <Textfield
                id="new-item-title"
                placeholder="Short summary (auto-generated from description if blank)"
                value={newTitle}
                onChange={(e) => setNewTitle(readEventText(e))}
              />
              <Label labelFor="new-item-description">Verifiable Criteria</Label>
              <TextArea
                id="new-item-description"
                minimumRows={2}
                placeholder="Describe the requirement, constraint, edge case, or out-of-scope boundary..."
                value={newDescription}
                onChange={(e) => setNewDescription(readEventText(e))}
              />
              <Inline space="space.100" shouldWrap>
                <Button appearance="primary" onClick={handleAddItem}>
                  Add to Draft
                </Button>
                <Button appearance="subtle" onClick={() => setShowAddForm(false)}>
                  Cancel
                </Button>
              </Inline>
            </Stack>
          </Box>
        )}

        {draftItems.length === 0 ? (
          <Text>
            No Spec Contract items yet. Click Refresh / Build Contract, Add Item, or Load Demo
            Scenario below.
          </Text>
        ) : (
          <Stack space="space.075">
            {draftItems.map((item) => {
              const isEditing = editingItemId === item.id;
              const isEnabled = item.enabled !== false;
              return (
                <Box key={item.id} xcss={itemRowStyle}>
                  {isEditing ? (
                    <Stack space="space.100">
                      <Inline space="space.100" alignBlock="center">
                        <Strong>{item.id}</Strong>
                        <Text>Editing item</Text>
                      </Inline>
                      <Label labelFor={`edit-cat-${item.id}`}>Category</Label>
                      <Select
                        inputId={`edit-cat-${item.id}`}
                        options={CATEGORY_OPTIONS}
                        value={CATEGORY_OPTIONS.find((opt) => opt.value === editCategory)}
                        onChange={(opt) => setEditCategory(readSelectValue(opt, item.category))}
                      />
                      <Label labelFor={`edit-title-${item.id}`}>Title</Label>
                      <Textfield
                        id={`edit-title-${item.id}`}
                        value={editTitle}
                        onChange={(e) => setEditTitle(readEventText(e))}
                      />
                      <Label labelFor={`edit-desc-${item.id}`}>Description</Label>
                      <TextArea
                        id={`edit-desc-${item.id}`}
                        minimumRows={2}
                        value={editDescription}
                        onChange={(e) => setEditDescription(readEventText(e))}
                      />
                      <Inline space="space.100" shouldWrap>
                        <Button appearance="primary" onClick={handleApplyEdit}>
                          Apply Edit
                        </Button>
                        <Button appearance="subtle" onClick={() => setEditingItemId(null)}>
                          Cancel
                        </Button>
                      </Inline>
                    </Stack>
                  ) : (
                    <Stack space="space.050">
                      <Inline space="space.100" spread="space-between" alignBlock="center">
                        <Inline space="space.075" alignBlock="center">
                          <Strong>{item.id}</Strong>
                          <Lozenge appearance={CATEGORY_APPEARANCES[item.category] || 'default'}>
                            {CATEGORY_LABELS[item.category] || item.category}
                          </Lozenge>
                          <Lozenge appearance={isEnabled ? 'success' : 'default'}>
                            {isEnabled ? 'Enabled' : 'Disabled'}
                          </Lozenge>
                          <Text>{item.title}</Text>
                        </Inline>
                        <Inline space="space.075" alignBlock="center">
                          <Toggle
                            label={`Enable ${item.id}`}
                            isChecked={isEnabled}
                            onChange={() => handleToggleItem(item.id)}
                          />
                          <Button appearance="subtle" onClick={() => handleStartEdit(item)}>
                            Edit
                          </Button>
                          <Button appearance="subtle" onClick={() => handleDeleteItem(item.id)}>
                            Delete
                          </Button>
                        </Inline>
                      </Inline>
                      {item.description && item.description !== item.title && (
                        <Text>{item.description}</Text>
                      )}
                      <Text>Source: {item.sourceId || 'manual'}</Text>
                    </Stack>
                  )}
                </Box>
              );
            })}
          </Stack>
        )}
      </Stack>
    </Box>
  );
};
