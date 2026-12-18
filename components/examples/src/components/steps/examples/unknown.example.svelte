<script lang="ts" module>
  export const title = 'Unknown outcome';
  export const description =
    'Use an unknown step in a status list or checklist to show a neutral dashed ring. When the first unfinished step is unknown, the list has no current step or spinner. Set unknownLabel to override the visually hidden prefix.';
</script>

<script lang="ts">
  import { Steps } from '@lostgradient/cinder';
  import type { StepItem } from '@lostgradient/cinder';

  const steps: StepItem[] = [
    { id: 'sent', label: 'Sent request', done: true },
    { id: 'confirmed', label: 'Confirm update', state: 'unknown' },
  ];
</script>

<Steps {steps} variant="status" label="Update progress" unknownLabel="Could not confirm" />
