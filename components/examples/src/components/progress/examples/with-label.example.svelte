<script lang="ts" module>
  export const title = 'Progress with label';
  export const description =
    'Custom label text is exposed via aria-valuetext for screen readers; the visible label names the bar and the value reads beside it.';
</script>

<script lang="ts">
  import { Progress, Text } from '@lostgradient/cinder';
  const uid = $props.id();
</script>

<div style="display: grid; gap: 0.25rem; max-inline-size: 32rem;">
  <div style="display: flex; justify-content: space-between; gap: 1rem;">
    <Text variant="caption" id="{uid}-upload-progress-label">Uploading files (3 of 5)</Text>
    <Text variant="caption">60%</Text>
  </div>
  <Progress
    value={60}
    label="Uploading files, 60 percent complete"
    ariaLabelledby="{uid}-upload-progress-label"
  />
</div>
