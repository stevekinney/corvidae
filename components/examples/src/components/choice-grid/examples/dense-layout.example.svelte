<script lang="ts" module>
  export const title = 'Dense phone layout';
  export const description =
    'Fixed 2-column grid with compact cells — suitable for narrow mobile viewports.';
</script>

<script lang="ts">
  import { ChoiceGrid } from '@lostgradient/cinder';

  let selected = $state<string | null>('medium');
</script>

<div style="max-width: 20rem;">
  <p
    id="choice-grid-difficulty-label"
    style="margin: 0 0 var(--cinder-space-2); font-size: var(--cinder-text-sm); font-weight: var(--cinder-font-medium);"
  >
    Choose a difficulty
  </p>
  <ChoiceGrid ariaLabelledby="choice-grid-difficulty-label" bind:value={selected} columns={2}>
    <ChoiceGrid.Item value="easy">Easy</ChoiceGrid.Item>
    <ChoiceGrid.Item value="medium">Medium</ChoiceGrid.Item>
    <ChoiceGrid.Item value="hard">Hard</ChoiceGrid.Item>
    <ChoiceGrid.Item value="expert">Expert</ChoiceGrid.Item>
  </ChoiceGrid>
</div>
