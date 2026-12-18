<script lang="ts" module>
  export const title = 'Basic single-select';
  export const description =
    'A simple quiz question with four answer options and roving keyboard focus.';
</script>

<script lang="ts">
  import { ChoiceGrid } from '@lostgradient/cinder';

  let selected = $state<string | null>(null);

  // A per-mount prefix, so the page can show this example twice without repeating an id.
  const uid = $props.id();
</script>

<p
  id="{uid}-choice-grid-basic-label"
  style="margin: 0 0 var(--cinder-space-2); font-size: var(--cinder-text-sm); font-weight: var(--cinder-font-medium);"
>
  What is the capital of France?
</p>
<ChoiceGrid ariaLabelledby="{uid}-choice-grid-basic-label" bind:value={selected}>
  <ChoiceGrid.Item value="london">London</ChoiceGrid.Item>
  <ChoiceGrid.Item value="berlin">Berlin</ChoiceGrid.Item>
  <ChoiceGrid.Item value="paris">Paris</ChoiceGrid.Item>
  <ChoiceGrid.Item value="madrid">Madrid</ChoiceGrid.Item>
</ChoiceGrid>

{#if selected}
  <p style="margin-top: 1rem; color: var(--cinder-text-muted); font-size: var(--cinder-text-sm);">
    Selected: {selected}
  </p>
{/if}
