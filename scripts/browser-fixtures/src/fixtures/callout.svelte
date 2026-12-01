<script lang="ts">
  import { Button, Callout } from '@lostgradient/cinder';

  const showTitleSnippet = new URLSearchParams(globalThis.location.search).has('titleSnippet');
  const updateId = '7c7d308f-81ed-40d5-abfc-626c1a9e87a2';
  const longUpdateId = 'a13f6e9c750d42beac019b53e86f247d'.repeat(4);
</script>

<Callout variant="info" title="Note">
  This setting applies to all projects in your organization and cannot be overridden per-project.
</Callout>

<!-- COR-2445 AC3: neutral callouts with actions, measured at 360, 768 and 1280 px. -->
<div class="callout-actions-layout gap-4 margin-block-start-4" data-testid="callout-actions">
  <Callout variant="neutral" title="Run paused" data-testid="callout-action-inline">
    The nightly backup is waiting for a person to approve the retention change.
    {#snippet action()}<Button size="sm" variant="secondary" label="Open run" />{/snippet}
  </Callout>
  <Callout
    variant="neutral"
    title="Two actions"
    actionLayout="stacked"
    data-testid="callout-action-stacked"
  >
    Both actions stay in the callout and keep their labels on one line.
    {#snippet action()}
      <Button size="sm" variant="ghost" label="Dismiss for now" />
      <Button size="sm" variant="secondary" label="Open run" />
    {/snippet}
  </Callout>
</div>

{#if showTitleSnippet}
  <div class="callout-actions-layout gap-4 margin-block-start-4">
    <Callout titleText={`Update ${updateId}`}>
      {#snippet title()}Update <code>{updateId}</code>{/snippet}
      The update is waiting for a worker.
    </Callout>
    <Callout variant="warning" titleText={`Update ${longUpdateId}`}>
      {#snippet title()}Update <code>{longUpdateId}</code>{/snippet}
      The worker stopped polling for this update.
    </Callout>
  </div>
{/if}

<style>
  .callout-actions-layout {
    display: grid;
  }
</style>
