<script lang="ts">
  import { Checkbox } from './index.ts';
  import { CheckboxGroup } from '@lostgradient/checkbox-group/components/checkbox-group/index.ts';

  const longLabel =
    'Archive every receipt that arrives from the shop and file it under the quarter it was issued, so the accountant can find it without asking anyone';
</script>

<div class="checkbox-alignment">
  <div class="checkbox-alignment__column" data-testid="single-line">
    <Checkbox id="alignment-single" label="Archive receipts" />
  </div>
  <div class="checkbox-alignment__column" data-testid="long-label">
    <Checkbox id="alignment-long" label={longLabel} />
  </div>
  <div class="checkbox-alignment__column" data-testid="task-long-label">
    <Checkbox id="alignment-task" variant="task" label={longLabel} />
  </div>
  <div class="checkbox-alignment__column" data-testid="described">
    <Checkbox id="alignment-described" label={longLabel} description="Runs every night." />
  </div>
  <div class="checkbox-alignment__column" data-testid="bare">
    <Checkbox id="alignment-bare" aria-label="Select this row" />
  </div>

  <CheckboxGroup label="Task rows" data-testid="coarse-group">
    <Checkbox id="coarse-first" label="Archive completed tasks" />
    <Checkbox id="coarse-second" label="Show tasks due this week" />
  </CheckboxGroup>
</div>

<style>
  .checkbox-alignment {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-6);
    padding: var(--cinder-space-4);
  }

  .checkbox-alignment__column {
    inline-size: 16rem;
  }
</style>
