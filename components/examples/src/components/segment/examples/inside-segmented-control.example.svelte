<script lang="ts" module>
  export const title = 'Segments inside a segmented control';
  export const description =
    'A Segment is one option of a SegmentedControl and renders only inside one. Each carries its own value, and a disabled segment stays quiet next to the chosen one.';
</script>

<script lang="ts">
  import { Segment, SegmentedControl } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let controlId = $derived(`${mountIdPrefix ?? uid}-segment-billing`);

  let period = $state('monthly');
</script>

<SegmentedControl id={controlId} selectionMode="single" bind:value={period} label="Billing period">
  <Segment value="monthly">Monthly</Segment>
  <Segment value="annual">Annual</Segment>
  <Segment value="lifetime" disabled>Lifetime</Segment>
</SegmentedControl>
