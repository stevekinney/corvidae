<script lang="ts" module>
  export const title = 'Limits, disabled and invalid';
  export const description =
    'At its minimum the decrease stepper is disabled, a disabled field disables both steppers, and an error is stated under the field.';
</script>

<script lang="ts">
  import { NumberInput } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let minimumId = $derived(`${mountIdPrefix ?? uid}-minimum`);
  let disabledId = $derived(`${mountIdPrefix ?? uid}-disabled`);
  let invalidId = $derived(`${mountIdPrefix ?? uid}-invalid`);

  let atMinimum = $state<number | null>(1);
  let invalid = $state<number | null>(120);
</script>

<div style="display: grid; gap: 1.5rem; max-inline-size: 20rem;">
  <NumberInput
    id={minimumId}
    label="Seats (at the minimum)"
    description="At least 1 seat."
    value={atMinimum}
    min={1}
    max={99}
    onValueChange={(next) => (atMinimum = next)}
  />
  <NumberInput id={disabledId} label="Seats (disabled)" value={5} min={1} max={99} disabled />
  <NumberInput
    id={invalidId}
    label="Seats (invalid)"
    value={invalid}
    min={1}
    max={99}
    error="Enter a number from 1 to 99."
    onValueChange={(next) => (invalid = next)}
  />
</div>
