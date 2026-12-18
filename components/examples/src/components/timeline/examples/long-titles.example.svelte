<script lang="ts" module>
  export const title = 'Long titles and identifiers';
  export const description =
    'The header stays on one line with the time beside the title, which wraps in its own column; titleMonospace sets an identifier in monospace.';
</script>

<script lang="ts">
  import { Timeline } from '@lostgradient/cinder';
  import type { TimelineEntry } from '@lostgradient/cinder';

  const entries: TimelineEntry[] = [
    {
      id: 'started',
      datetime: '2026-05-23T13:00:00Z',
      timestamp: '8:00 AM',
      title: 'checkout-fulfilment-2026-05-23-warehouse-eu-west-1-attempt-3',
      titleMonospace: true,
    },
    {
      id: 'done',
      datetime: '2026-05-23T13:05:00Z',
      timestamp: '8:05 AM',
      title: 'Done',
      tone: 'success',
    },
  ];
</script>

<Timeline {entries} label="Workflow chain" />
