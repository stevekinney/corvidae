<script lang="ts" module>
  export const title = 'Compact multi-select';
  export const description =
    'The same `size="sm"` compaction applies to multi-select — cells stay the same size whether checked, hovered, focused, or disabled.';
</script>

<script lang="ts">
  import { ChoiceGrid } from '@lostgradient/cinder';

  const strings = ['E2', 'A2', 'D3', 'G3', 'B3', 'E4'];
  let selected = $state<string[]>(['E2', 'D3']);
</script>

<div style="max-width: 20rem;">
  <p
    id="choice-grid-strings-label"
    style="margin: 0 0 var(--cinder-space-2); font-size: var(--cinder-text-sm); font-weight: var(--cinder-font-medium);"
  >
    Choose open strings
  </p>
  <ChoiceGrid multiple ariaLabelledby="choice-grid-strings-label" size="sm" bind:values={selected}>
    {#each strings as string (string)}
      <ChoiceGrid.Item value={string}>{string}</ChoiceGrid.Item>
    {/each}
  </ChoiceGrid>
</div>
