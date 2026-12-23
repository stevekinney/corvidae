<script lang="ts">
  import { Container } from '@lostgradient/cinder';
  import {
    WorkerList,
    type WorkerPresentation,
  } from '@lostgradient/model-connection-picker/workers';

  // The rest of the states a Worker can be in: access removed, read-only, never heard from,
  // disconnected and gone quiet. The host lists actions even where the list must draw none.
  // Every Worker here is made up.
  const lastSeenAt = Date.UTC(2026, 0, 12, 9, 41);
  const drain = { id: 'drain', label: 'Drain' };
  const forget = { id: 'forget', label: 'Forget' };

  const workers: readonly WorkerPresentation[] = [
    {
      id: 'wrk-revoked',
      name: 'Retired worker',
      status: 'revoked',
      location: { kind: 'own-server' },
      lastSeenAt,
      actions: [forget],
    },
    {
      id: 'wrk-locked',
      name: 'Shared worker',
      status: 'connected',
      eligibility: { kind: 'eligible' },
      location: { kind: 'hosted' },
      lastSeenAt,
      readOnly: true,
      actions: [drain],
    },
    {
      id: 'wrk-unknown',
      name: 'New worker',
      status: 'unknown',
      location: { kind: 'unknown' },
    },
    {
      id: 'wrk-offline',
      name: 'Nightly worker',
      status: 'offline',
      location: { kind: 'own-server' },
      lastSeenAt,
      actions: [forget],
    },
    {
      id: 'wrk-stale',
      name: 'Laptop worker',
      status: 'stale',
      location: { kind: 'this-computer' },
      lastSeenAt,
      actions: [drain],
    },
  ];

  let events = $state<string[]>([]);
</script>

<Container maxWidth="narrow" padded={false}>
  <WorkerList
    label="Workers"
    {workers}
    selectedWorkerId="wrk-locked"
    onSelect={(workerId) => {
      events = [...events, `select ${workerId}`];
    }}
    onAction={(workerId, actionId) => {
      events = [...events, `action ${workerId} ${actionId}`];
    }}
  />
  <output class="events" data-testid="events">{events.join('; ')}</output>
</Container>

<style>
  .events {
    display: block;
    margin-block-start: var(--cinder-space-4);
    overflow-wrap: anywhere;
  }
</style>
