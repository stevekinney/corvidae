<script lang="ts">
  import { Container } from '@lostgradient/cinder';
  import { WorkerList } from '@lostgradient/execution-controls/workers';

  // Before the first Worker connects.
  let events = $state<string[]>([]);
</script>

<Container maxWidth="narrow" padded={false}>
  <WorkerList
    label="Workers"
    workers={[]}
    emptyDescription="Start a worker and it appears here"
    emptyAction={{ label: 'Add a worker', onclick: () => (events = [...events, 'add']) }}
  />
  <output data-testid="events">{events.join('; ')}</output>
</Container>
