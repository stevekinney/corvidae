<script lang="ts">
  import { default as Checkbox } from '@lostgradient/checkbox/components/checkbox/index.ts';

  let acceptTerms = $state(false);
  let subscribed = $state(true);

  // Every state that draws a mark, opt-in by query so the default fixture and its baselines stay
  // as they are.
  const showMarks = new URLSearchParams(globalThis.location.search).has('marks');
</script>

<div class="example-layout gap-3">
  <Checkbox id="terms" label="I accept the terms of service" bind:checked={acceptTerms} />
  <Checkbox id="newsletter" label="Subscribe to the newsletter" bind:checked={subscribed} />
</div>

{#if showMarks}
  <div class="example-layout gap-3" data-testid="marks">
    <Checkbox id="mark-checked" label="Checked" checked />
    <Checkbox id="mark-indeterminate" label="Indeterminate" indeterminate />
    <Checkbox id="mark-disabled" label="Disabled checked" checked disabled />
    <Checkbox id="mark-task" label="Task" variant="task" checked />
  </div>
{/if}

<style>
  .example-layout {
    display: flex;
    flex-direction: column;
  }
</style>
