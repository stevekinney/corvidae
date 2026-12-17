<script lang="ts" module>
  export const title = 'Feedback states';
  export const description =
    'Correct, incorrect, and pending states for quiz and assessment surfaces. Cell dimensions stay stable across states.';
</script>

<script lang="ts">
  import { Button, ChoiceGrid, type ChoiceGridItemState } from '@lostgradient/cinder';

  let selected = $state<string | null>(null);
  let revealed = $state(false);

  const correctAnswer = 'paris';

  function getState(value: string): ChoiceGridItemState {
    if (!revealed || selected === null) return 'neutral';
    if (value === correctAnswer) return 'correct';
    if (value === selected && value !== correctAnswer) return 'incorrect';
    return 'neutral';
  }
</script>

<p
  id="choice-grid-feedback-label"
  style="margin: 0 0 var(--cinder-space-2); font-size: var(--cinder-text-sm); font-weight: var(--cinder-font-medium);"
>
  What is the capital of France?
</p>
<ChoiceGrid ariaLabelledby="choice-grid-feedback-label" bind:value={selected}>
  <ChoiceGrid.Item value="london" state={getState('london')}>London</ChoiceGrid.Item>
  <ChoiceGrid.Item value="berlin" state={getState('berlin')}>Berlin</ChoiceGrid.Item>
  <ChoiceGrid.Item value="paris" state={getState('paris')}>Paris</ChoiceGrid.Item>
  <ChoiceGrid.Item value="madrid" state={getState('madrid')}>Madrid</ChoiceGrid.Item>
</ChoiceGrid>

<div
  style="margin-block-start: var(--cinder-space-4); display: flex; gap: var(--cinder-space-2); flex-wrap: wrap;"
>
  <Button variant="primary" onclick={() => (revealed = !revealed)}>
    {revealed ? 'Hide feedback' : 'Reveal answer'}
  </Button>
  <Button
    variant="secondary"
    onclick={() => {
      selected = null;
      revealed = false;
    }}
  >
    Reset
  </Button>
</div>
