<script lang="ts">
  import { Container } from '@lostgradient/cinder';
  import {
    WorkerList,
    type WorkerPresentation,
  } from '@lostgradient/model-connection-picker/workers';

  // A hosted environment view: the viewer may restart their own environment, may only look at the
  // service's, and chooses nothing. Every environment here is made up.
  const lastSeenAt = Date.UTC(2026, 0, 12, 9, 41);
  const restart = { id: 'restart', label: 'Restart' };

  const workers: readonly WorkerPresentation[] = [
    {
      id: 'env-3b2e',
      name: 'Environment',
      status: 'connected',
      eligibility: { kind: 'eligible' },
      location: { kind: 'hosted', label: 'Your environment' },
      lastSeenAt,
      capabilities: [{ id: 'chat', label: 'Chat' }],
      actions: [restart],
    },
    {
      id: 'env-9d41',
      name: 'Environment',
      status: 'connected',
      eligibility: { kind: 'eligible' },
      location: { kind: 'hosted', label: 'Shared by the service' },
      lastSeenAt,
      readOnly: true,
      actions: [restart],
    },
    {
      id: 'env-off',
      name: 'Paused environment',
      status: 'offline',
      location: { kind: 'hosted' },
      lastSeenAt,
      actions: [{ id: 'restart', label: 'Restart', disabledReason: 'Your plan is paused.' }],
    },
    {
      id: 'env-revoked',
      name: 'Removed environment',
      status: 'revoked',
      location: { kind: 'hosted' },
      actions: [restart],
    },
  ];

  let events = $state<string[]>([]);
</script>

<Container maxWidth="narrow" padded={false}>
  <WorkerList
    label="Environments"
    {workers}
    onAction={(workerId, actionId) => {
      events = [...events, `${actionId} ${workerId}`];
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
