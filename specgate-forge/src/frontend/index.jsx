import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  Heading,
  Lozenge,
  SectionMessage,
  Stack,
  Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const App = () => {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);

  const loadStatus = useCallback(() => {
    setError(null);
    invoke('getSpikeStatus')
      .then(setStatus)
      .catch((err) => setError(err?.message || 'Failed to load Spike 1.1 status'));
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  return (
    <Stack space="space.150">
      <Heading size="medium">SpecGate</Heading>
      <Text>
        Platform Spike 1.1 status:{' '}
        <Lozenge appearance={status?.ok ? 'success' : 'inprogress'}>
          {status?.ok ? 'Connected' : 'Loading'}
        </Lozenge>
      </Text>
      {status && (
        <Text>
          Issue: {status.issueKey} | Spike: {status.spike}
        </Text>
      )}
      {error && (
        <SectionMessage appearance="error" title="Resolver Error">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      <Button appearance="default" onClick={loadStatus}>
        Refresh
      </Button>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
