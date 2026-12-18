<script lang="ts" module>
  export const title = 'A disabled option';
  export const description =
    'Keep Paused visible when people need to know it exists, and say why it is unavailable with disabledReason, which becomes its tooltip and description.';
</script>

<script lang="ts">
  import { Segment, SegmentedControl } from '@lostgradient/cinder';

  let value = $state('queued');
</script>

<SegmentedControl id="job-state" selectionMode="single" bind:value label="Job state">
  <Segment value="queued">Queued</Segment>
  <Segment value="paused" disabled disabledReason="Resume the queue to pause it again"
    >Paused</Segment
  >
  <Segment value="done">Done</Segment>
</SegmentedControl>
