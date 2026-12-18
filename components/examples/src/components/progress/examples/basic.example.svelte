<script lang="ts" module>
  export const title = 'Determinate progress';
  export const description =
    'A progress bar with a known value out of 100. Each bar is named by a visible label and shows its value beside it.';
</script>

<script lang="ts">
  import { Progress, Text } from '@lostgradient/cinder';

  // A per-mount prefix, so the page can show this example twice without repeating an id.
  const uid = $props.id();
</script>

<div style="display: flex; flex-direction: column; gap: 1rem; max-inline-size: 32rem;">
  <div style="display: grid; gap: 0.25rem;">
    <div style="display: flex; justify-content: space-between; gap: 1rem;">
      <Text variant="caption" id="{uid}-progress-basic-photos">Photos</Text>
      <Text variant="caption">50%</Text>
    </div>
    <Progress value={50} ariaLabelledby="{uid}-progress-basic-photos" />
  </div>
  <div style="display: grid; gap: 0.25rem;">
    <div style="display: flex; justify-content: space-between; gap: 1rem;">
      <Text variant="caption" id="{uid}-progress-basic-documents">Documents</Text>
      <Text variant="caption">75%</Text>
    </div>
    <Progress value={75} ariaLabelledby="{uid}-progress-basic-documents" />
  </div>
  <div style="display: grid; gap: 0.25rem;">
    <div style="display: flex; justify-content: space-between; gap: 1rem;">
      <Text variant="caption" id="{uid}-progress-basic-videos">Videos</Text>
      <Text variant="caption">100%</Text>
    </div>
    <Progress value={100} ariaLabelledby="{uid}-progress-basic-videos" />
  </div>
</div>
