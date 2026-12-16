<script lang="ts" module>
  export const title = 'A disabled option';
  export const description =
    'Keep Paused visible when people need to know it exists. The disabled idle option has a flat fill behind its text.';
</script>

<script lang="ts">
  import { Segment } from '@lostgradient/cinder';
  import { SegmentedControl } from '@lostgradient/cinder';

  let value = $state('queued');
</script>

<SegmentedControl id="job-state" selectionMode="single" bind:value label="Job state">
  <Segment value="queued">Queued</Segment>
  <Segment value="paused" disabled>Paused</Segment>
  <Segment value="done">Done</Segment>
</SegmentedControl>
