<script lang="ts">
  import { default as ActionRow } from '@lostgradient/action-row/components/action-row/index.ts';

  let selectedRun = $state('run-2');

  const runs = [
    { id: 'run-1', title: 'Morning sync', status: 'Queued', time: '09:00' },
    { id: 'run-2', title: 'Webhook replay', status: 'Running', time: '09:12' },
    { id: 'run-3', title: 'Cleanup sweep', status: 'Finished', time: '09:18' },
  ];
</script>

<div class="example-frame gap-1">
  {#each runs as run (run.id)}
    <ActionRow
      selected={selectedRun === run.id}
      onclick={() => {
        selectedRun = run.id;
      }}
    >
      {#snippet title()}{run.title}{/snippet}
      {#snippet description()}{run.status}{/snippet}
      {#snippet meta()}Run {run.id}{/snippet}
      {#snippet trailing()}{run.time}{/snippet}
    </ActionRow>
  {/each}
</div>

<style>
  .example-frame {
    display: grid;
    max-inline-size: 28rem;
  }
</style>
