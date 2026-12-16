<script lang="ts" module>
  export const title = 'Selectable action rows';
  export const description =
    'Rows with button semantics for master-detail lists and timeline selections.';
</script>

<script lang="ts">
  import { ActionRow } from '@lostgradient/cinder';

  let selectedRun = $state('run-2');

  const runs = [
    { id: 'run-1', number: 1, title: 'Morning sync', status: 'Queued', time: '09:00' },
    { id: 'run-2', number: 2, title: 'Webhook replay', status: 'Running', time: '09:12' },
    { id: 'run-3', number: 3, title: 'Cleanup sweep', status: 'Finished', time: '09:18' },
  ];
</script>

<!-- A gap between rows keeps one row's focus ring clear of the next row's tinted face. -->
<div style="display: grid; gap: var(--cinder-space-2); max-inline-size: 28rem;">
  {#each runs as run (run.id)}
    <ActionRow
      selected={selectedRun === run.id}
      onclick={() => {
        selectedRun = run.id;
      }}
    >
      {#snippet title()}{run.title}{/snippet}
      {#snippet description()}{run.status}{/snippet}
      {#snippet meta()}Run {run.number}{/snippet}
      {#snippet trailing()}{run.time}{/snippet}
    </ActionRow>
  {/each}
</div>
