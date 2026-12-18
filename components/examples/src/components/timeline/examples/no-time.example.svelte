<script lang="ts" module>
  export const title = 'Entries with no time';
  export const description =
    'An empty timestamp draws no time cell, so the title leads the header.';
</script>

<script lang="ts">
  import { Timeline } from '@lostgradient/cinder';
  import type { TimelineEntry } from '@lostgradient/cinder';

  const entries: TimelineEntry[] = [
    {
      id: 'activity',
      datetime: '',
      timestamp: '',
      title: 'Activity charge-card failed',
      tone: 'error',
    },
    {
      id: 'workflow',
      datetime: '',
      timestamp: '',
      title: 'Workflow checkout failed',
      tone: 'error',
    },
  ];
</script>

<Timeline {entries} label="Failure layers" />
