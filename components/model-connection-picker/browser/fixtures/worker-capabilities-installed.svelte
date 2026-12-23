<script lang="ts">
  import { Button, Container } from '@lostgradient/cinder';
  import {
    WorkerList,
    type WorkerPresentation,
  } from '@lostgradient/model-connection-picker/workers';

  // The installed health view: a person looking after their own Workers, who may change them.
  // Every Worker here is made up. Four rows, so one capture holds a chosen Worker, two of one
  // name, a disabled action with its reason and an untrusted long name.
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
      // The host may still call it eligible; a draining Worker is not offered all the same.
      eligibility: { kind: 'eligible' },
      location: { kind: 'own-server' },
      lastSeenAt,
      actions: [{ id: 'resume', label: 'Resume', disabledReason: 'Your plan is paused' }, drain],
    },
    {
      id: 'wrk-long-0f8e2d6c4b9a41b7a5e3c1d09f7b5a3c2e1d0f9a8b7c6d5e',
      // Markup, a right-to-left override (U+202E) and a name with nowhere to break.
      name: `<b>Deploy</b> ${String.fromCodePoint(0x202e)}gnp.exe ${'very'.repeat(24)}longworkername`,
      status: 'connected',
      eligibility: { kind: 'ineligible', reason: 'Running as much as it can' },
      location: { kind: 'own-server', label: 'arackwithaverylongnamethathasnowheretobreakatall' },
      lastSeenAt,
      capabilities: [{ id: 'deploy', label: 'Deploy' }],
    },
  ]);

  let selected = $state('wrk-7f3a');
  let pending = $state<string>();
  let events = $state<string[]>([]);

  /** A live update that only changes the order of one Worker's actions. */
  function swapActions() {
    workers = workers.map((worker) =>
      worker.id === 'wrk-drain' ? { ...worker, actions: worker.actions?.toReversed() } : worker,
    );
  }

  /** One update that reverses the rows and takes Drain off both Workers named alike. */
  function reorderAndChange() {
    workers = workers
      .map((worker) =>
        worker.name === 'Reports worker'
          ? { ...worker, actions: [{ id: 'forget', label: 'Forget' }] }
          : worker,
      )
      .toReversed();
  }

  /** What a live update does: one Worker's actions change under the person looking at them. */
  function changeActions() {
    workers = workers.map((worker) =>
      worker.id === 'wrk-91cc'
        ? { ...worker, actions: [{ id: 'forget', label: 'Forget' }] }
        : worker,
    );
  }
</script>

<Container maxWidth="narrow" padded={false}>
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
      events = [...events, `action ${workerId} ${actionId}`];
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
  <!-- The live updates the browser specs stage, below the list so a capture shows the Workers. -->
  <Button variant="secondary" size="sm" onclick={() => (workers = workers.toReversed())}>
    Reorder
  </Button>
  <Button variant="secondary" size="sm" onclick={changeActions}>Change actions</Button>
  <Button variant="secondary" size="sm" onclick={reorderAndChange}>Reorder and change</Button>
  <Button variant="secondary" size="sm" onclick={swapActions}>Swap actions</Button>
  <Button
    variant="secondary"
    size="sm"
    onclick={() => (workers = workers.filter((worker) => worker.id !== 'wrk-91cc'))}
  >
    Remove worker
  </Button>
</Container>

<style>
  .events {
    display: block;
    margin-block-start: var(--cinder-space-4);
    overflow-wrap: anywhere;
  }
</style>
