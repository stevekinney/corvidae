<script lang="ts" module>
  export const title = 'Editable override';
  export const featured = true;
  export const description =
    'With a numeric editor as its children, the field shows a boxed input. Changing the value makes it a local override: a bar marks it and a reset returns to the inherited value.';
</script>

<script lang="ts">
  import { NumberInput, ParameterField } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let retriesId = $derived(`${mountIdPrefix ?? uid}-retries`);
  let timeoutId = $derived(`${mountIdPrefix ?? uid}-timeout-override`);
  let timeoutOverride = $state<number | undefined>(120);
</script>

<div style="display: grid; gap: 1.5rem; max-inline-size: 24rem;">
  <ParameterField id={retriesId} label="Retries" base={3}>
    {#snippet children({ labelledBy, value, setOverride })}
      <NumberInput
        id={`${retriesId}-input`}
        aria-labelledby={labelledBy}
        {value}
        min={0}
        max={10}
        onValueChange={(next) => next !== null && setOverride(next)}
      />
    {/snippet}
  </ParameterField>

  <ParameterField
    id={timeoutId}
    label="Timeout"
    base={30}
    formatValue={(value) => `${value} seconds`}
    bind:override={timeoutOverride}
  >
    {#snippet children({ labelledBy, value, setOverride })}
      <NumberInput
        id={`${timeoutId}-input`}
        aria-labelledby={labelledBy}
        {value}
        min={1}
        adornment="seconds"
        onValueChange={(next) => next !== null && setOverride(next)}
      />
    {/snippet}
  </ParameterField>
</div>
