<script lang="ts">
  import { Button, Input } from '@lostgradient/cinder';
</script>

<div class="column" data-testid="input-column">
  <div class="field" data-testid="plain">
    <Input
      id="workflow-name"
      value=""
      label="Workflow name"
      labelVisible={false}
      placeholder="Workflow name"
    />
    <Button size="xs" label="Next step" />
  </div>

  <div class="field" data-testid="leading">
    <Input id="amount" value="" label="Amount in dollars" labelVisible={false} placeholder="Amount">
      {#snippet leading()}<span class="addon">$</span>{/snippet}
    </Input>
    <Button size="xs" label="Next step" />
  </div>

  <div class="field" data-testid="trailing">
    <Input id="mass" value="" label="Mass in kilograms" labelVisible={false} placeholder="Mass">
      {#snippet trailing()}<span class="addon">kg</span>{/snippet}
    </Input>
    <Button size="xs" label="Next step" />
  </div>

  <div class="field" data-testid="interactive">
    <Input
      id="workflow-id"
      value=""
      label="Workflow identifier"
      labelVisible={false}
      placeholder="Workflow ID"
      trailingInteractive
    >
      {#snippet trailing()}
        <Button size="sm" variant="secondary" class="input-touch-addon-button" label="Generate" />
      {/snippet}
    </Input>
    <Button size="xs" label="Next step" />
  </div>
</div>

<style>
  .column {
    display: grid;
    inline-size: min(calc(var(--cinder-space-4) * 21.4375), 100%);
    gap: var(--cinder-space-4);
  }

  .field {
    display: grid;
    gap: var(--cinder-space-2);
    justify-items: start;
  }

  /* Keep the geometry witness independent of platform font metrics. */
  .addon {
    inline-size: var(--cinder-space-4);
  }

  .field :global(.input-touch-addon-button) {
    inline-size: calc(var(--cinder-space-2) * 9);
  }
</style>
