<script lang="ts">
  import { Button, SectionHeading } from '../../../../core/src/index.ts';
  import DisclosureTrigger from '@lostgradient/disclosure-trigger/components/disclosure-trigger/index.ts';

  let inputOpen = $state(false);
  let edited = $state(false);
</script>

<div class="disclosure-trigger-hit-area" data-testid="disclosure-trigger-hit-area">
  <SectionHeading title="Input">
    {#snippet actions()}
      <DisclosureTrigger
        open={inputOpen}
        controls="fixture-input-schema"
        aria-label="View Input JSON Schema"
        onclick={() => (inputOpen = !inputOpen)}>I</DisclosureTrigger
      >
      <Button size="sm" variant="secondary" label="Edit input" onclick={() => (edited = true)} />
    {/snippet}
  </SectionHeading>
  <p id="fixture-input-schema" hidden={!inputOpen} data-testid="fixture-input-schema">
    Input JSON Schema is visible.
  </p>
  <p data-testid="fixture-input-edited">{edited ? 'edited' : 'not edited'}</p>
</div>

<style>
  .disclosure-trigger-hit-area {
    max-inline-size: var(--cinder-content-width-narrow);
    padding: var(--cinder-space-4);
  }
</style>
