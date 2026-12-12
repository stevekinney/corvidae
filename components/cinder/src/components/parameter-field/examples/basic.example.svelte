<script lang="ts" module>
  export const title = 'Parameter override';
  export const description = 'Show an inherited value with a local override.';
</script>

<script lang="ts">
  import { ParameterField } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let timeoutId = $derived(`${mountIdPrefix ?? uid}-timeout`);
</script>

<ParameterField id={timeoutId} label="Timeout" base={30} unit="seconds" />
