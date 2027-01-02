<script lang="ts">
  import { default as ChoiceGrid } from '@lostgradient/choice-grid/components/choice-grid/index.ts';
  import { type ChoiceGridItemState } from '@lostgradient/choice-grid/components/choice-grid-item/index.ts';

  let selected = $state<string | null>(null);

  // COR-330: compact `size="sm"` fixtures. `compactValue` is shared by the
  // single-select and states sections below so the "states don't change
  // dimensions" test can compare a selected/correct/incorrect cell against a
  // neutral one at the same size.
  let compactValue = $state<string | null>('c');
  let compactValues = $state<string[]>(['e2']);
  const notes = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const strings = ['E2', 'A2', 'D3', 'G3', 'B3', 'E4'];

  // Every mark the grid draws, opt-in by query so the default fixture and its baselines stay as
  // they are (COR-3349).
  const params = new URLSearchParams(globalThis.location.search);
  const showMarks = params.has('marks');
  const showActions = params.has('actions');
  const actionVariants = ['card', 'row'] as const;
  let activated = $state('');
  const markGrids = [
    { key: 'tile', variant: 'tile', multiple: false },
    { key: 'tile-multiple', variant: 'tile', multiple: true },
    { key: 'card', variant: 'card', multiple: false },
    { key: 'card-multiple', variant: 'card', multiple: true },
  ] as const;

  function stateFor(value: string): ChoiceGridItemState {
    if (value === 'correct-cell') return 'correct';
    if (value === 'incorrect-cell') return 'incorrect';
    return 'neutral';
  }
</script>

{#if showMarks}
  <div class="example-layout gap-8">
    {#each markGrids as grid (grid.key)}
      <section data-testid={grid.key}>
        {#if grid.multiple}
          <ChoiceGrid multiple variant={grid.variant} ariaLabel={grid.key}>
            <ChoiceGrid.Item value="reels">Reels</ChoiceGrid.Item>
            <ChoiceGrid.Item value="stories">Stories</ChoiceGrid.Item>
          </ChoiceGrid>
        {:else}
          <ChoiceGrid variant={grid.variant} ariaLabel={grid.key}>
            <ChoiceGrid.Item value="reels">Reels</ChoiceGrid.Item>
            <ChoiceGrid.Item value="stories">Stories</ChoiceGrid.Item>
          </ChoiceGrid>
        {/if}
      </section>
    {/each}
    <section data-testid="graded">
      <ChoiceGrid ariaLabel="Graded">
        <ChoiceGrid.Item value="correct" state="correct">Right</ChoiceGrid.Item>
        <ChoiceGrid.Item value="incorrect" state="incorrect">Wrong</ChoiceGrid.Item>
        <ChoiceGrid.Item value="pending" state="pending">Waiting</ChoiceGrid.Item>
      </ChoiceGrid>
    </section>
  </div>
{/if}

{#if showActions}
  <div class="example-layout gap-8">
    {#each actionVariants as variant (variant)}
      <ChoiceGrid
        {variant}
        ariaLabel={variant}
        columns={1}
        onActivate={(value) => (activated = value)}
      >
        <ChoiceGrid.Item value={variant} description="Description">Action</ChoiceGrid.Item>
      </ChoiceGrid>
    {/each}
    <output>{activated}</output>
  </div>
{/if}

<div class="example-layout gap-8" hidden={showMarks || showActions}>
  <ChoiceGrid ariaLabel="What is the capital of France?" bind:value={selected}>
    <ChoiceGrid.Item value="london">London</ChoiceGrid.Item>
    <ChoiceGrid.Item value="berlin">Berlin</ChoiceGrid.Item>
    <ChoiceGrid.Item value="paris">Paris</ChoiceGrid.Item>
    <ChoiceGrid.Item value="madrid">Madrid</ChoiceGrid.Item>
  </ChoiceGrid>

  <section id="example-mount-compact-single" class="compact-single-layout">
    <ChoiceGrid ariaLabel="Choose a root note" size="sm" bind:value={compactValue}>
      {#each notes as note (note)}
        <ChoiceGrid.Item value={note}>{note}</ChoiceGrid.Item>
      {/each}
    </ChoiceGrid>
  </section>

  <section id="example-mount-compact-multi" class="compact-single-layout">
    <ChoiceGrid multiple ariaLabel="Choose open strings" size="sm" bind:values={compactValues}>
      {#each strings as string (string)}
        <ChoiceGrid.Item value={string}>{string}</ChoiceGrid.Item>
      {/each}
    </ChoiceGrid>
  </section>

  <section id="example-mount-compact-states" class="compact-states-layout">
    <ChoiceGrid ariaLabel="Compact states" size="sm">
      <ChoiceGrid.Item value="neutral-cell">Neutral</ChoiceGrid.Item>
      <ChoiceGrid.Item value="correct-cell" state={stateFor('correct-cell')}
        >Correct</ChoiceGrid.Item
      >
      <ChoiceGrid.Item value="incorrect-cell" state={stateFor('incorrect-cell')}
        >Incorrect</ChoiceGrid.Item
      >
      <ChoiceGrid.Item value="disabled-cell" disabled>Disabled</ChoiceGrid.Item>
    </ChoiceGrid>
  </section>

  {#if selected}
    <p class="note-layout text-muted">
      Selected: {selected}
    </p>
  {/if}
</div>

<style>
  .example-layout:not([hidden]) {
    display: flex;
    flex-direction: column;
  }

  .compact-single-layout {
    max-width: 20rem;
  }

  .compact-states-layout {
    max-width: 24rem;
  }

  .note-layout {
    font-size: var(--cinder-text-sm);
  }
</style>
