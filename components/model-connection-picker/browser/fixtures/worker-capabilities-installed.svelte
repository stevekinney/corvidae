<script lang="ts">
  import { Button, Container } from '@lostgradient/cinder';
  import {
    WorkerList,
    type WorkerPresentation,
  } from '@lostgradient/model-connection-picker/workers';

  // The installed health view: a person looking after their own Workers, who may change them.
  // Every Worker here is made up.
  const lastSeenAt = Date.UTC(2026, 0, 12, 9, 41);
  const drain = { id: 'drain', label: 'Drain' };

  let workers = $state<readonly WorkerPresentation[]>([
    {
      id: 'wrk-7f3a',
      name: 'Reports worker',
      status: 'connected',
      eligibility: { kind: 'eligible' },
      location: { kind: 'this-computer', label: 'Studio desktop' },
      lastSeenAt,
      capabilities: [
        { id: 'reports', label: 'Reports' },
        { id: 'release-notes', label: 'Release notes' },
      ],
      actions: [drain],
    },
    {
      id: 'wrk-91cc',
      name: 'Reports worker',
      status: 'connected',
      eligibility: { kind: 'eligible' },
      location: { kind: 'own-server' },
      lastSeenAt,
      capabilities: [],
      actions: [drain],
    },
    {
      id: 'wrk-drain',
      name: 'Indexing worker',
      status: 'draining',
      location: { kind: 'own-server' },
      lastSeenAt,
      actions: [{ id: 'resume', label: 'Resume' }],
    },
    {
      id: 'wrk-offline',
      name: 'Nightly worker',
      status: 'offline',
      location: { kind: 'own-server' },
      lastSeenAt,
      actions: [{ id: 'forget', label: 'Forget' }],
    },
    {
      id: 'wrk-stale',
      name: 'Laptop worker',
      status: 'stale',
      location: { kind: 'this-computer' },
      lastSeenAt,
      actions: [drain],
    },
    {
      id: 'wrk-unknown',
      name: 'New worker',
      status: 'unknown',
      location: { kind: 'unknown' },
    },
    {
      id: 'wrk-revoked',
      name: 'Retired worker',
      status: 'revoked',
      location: { kind: 'own-server' },
      lastSeenAt,
      actions: [{ id: 'forget', label: 'Forget' }],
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
      id: 'wrk-long-0f8e2d6c4b9a41b7a5e3c1d09f7b5a3c2e1d0f9a8b7c6d5e',
      // Markup, a right-to-left override (U+202E) and a name with nowhere to break.
      name: `<b>Deploy</b> ${String.fromCodePoint(0x202e)}gnp.exe ${'very'.repeat(12)}longworkername`,
      status: 'connected',
      eligibility: { kind: 'ineligible', reason: 'It is running as much as it can.' },
      location: { kind: 'own-server', label: 'arackwithaverylongnamethathasnowheretobreakatall' },
      lastSeenAt,
      capabilities: [{ id: 'deploy', label: 'Deploy' }],
    },
  ]);

  let selected = $state<string>();
  let pending = $state<string>();
  let events = $state<string[]>([]);
</script>

<Container maxWidth="narrow" padded={false}>
  <Button variant="secondary" size="sm" onclick={() => (workers = workers.toReversed())}>
    Reorder
  </Button>
  <WorkerList
    label="Workers"
    {workers}
    selectedWorkerId={selected}
    onSelect={(workerId) => {
      selected = workerId;
      events = [...events, `select ${workerId}`];
    }}
    onAction={(workerId, actionId) => {
      pending = `${actionId} ${workerId}`;
    }}
  />
  <!-- The application's confirmation: it holds the identifier it was given, not a position. -->
  {#if pending !== undefined}
    <Button
      variant="primary"
      size="sm"
      onclick={() => {
        events = [...events, `confirm ${pending}`];
        pending = undefined;
      }}
    >
      Confirm {pending}
    </Button>
  {/if}
  <output class="events" data-testid="events">{events.join('; ')}</output>
</Container>

<style>
  .events {
    display: block;
    margin-block-start: var(--cinder-space-4);
    overflow-wrap: anywhere;
  }
</style>
