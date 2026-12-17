<script lang="ts" module>
  export const title = 'Indeterminate progress';
  export const description =
    'When value is omitted the bar loops, drawn with diagonal stripes so it never reads as a partial value; reduced-motion users see a static striped bar. Each is named by a visible label.';
</script>

<script lang="ts">
  import { Progress, Text } from '@lostgradient/cinder';
</script>

<div style="display: flex; flex-direction: column; gap: 1rem;">
  <div style="display: grid; gap: 0.25rem;">
    <Text variant="caption" id="progress-indeterminate-bar">Syncing your library</Text>
    <Progress ariaLabelledby="progress-indeterminate-bar" />
  </div>
  <div style="display: flex; align-items: center; gap: 0.75rem;">
    <Progress variant="ring" size="lg" ariaLabelledby="progress-indeterminate-ring" />
    <Text variant="caption" id="progress-indeterminate-ring">Checking for updates</Text>
  </div>
</div>
