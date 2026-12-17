<script lang="ts" module>
  export const title = 'Number plus unit';
  export const description =
    'A duration stored in milliseconds, typed as a number in the unit that fits it (here 90 seconds). A setting that always counts in one unit fixes it as text inside the frame: "15 seconds".';
</script>

<script lang="ts">
  import { DurationField } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let timeoutId = $derived(`${mountIdPrefix ?? uid}-timeout`);
  let renewId = $derived(`${mountIdPrefix ?? uid}-renew`);

  let timeout = $state<number | null>(90_000);
  let renew = $state<number | null>(15_000);
</script>

<div style="display: grid; gap: var(--cinder-space-4); max-inline-size: 22rem;">
  <DurationField
    id={timeoutId}
    label="Timeout"
    description={`Stored as ${timeout ?? 'nothing'} ms.`}
    bind:value={timeout}
  />
  <DurationField
    id={renewId}
    label="Renew interval"
    description={`Stored as ${renew ?? 'nothing'} ms.`}
    unit="s"
    unitSelectable={false}
    bind:value={renew}
  />
</div>
