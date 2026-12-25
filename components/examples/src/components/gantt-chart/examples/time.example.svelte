<script lang="ts" module>
  export const title = 'Clock time';
  export const description = 'A release across two days, read in one time zone.';
</script>

<script lang="ts">
  import { GanttChart, type GanttRow } from '@lostgradient/cinder';

  const rows: GanttRow[] = [
    {
      id: 'build',
      label: 'Build',
      bars: [
        {
          id: 'build',
          label: 'Build candidate',
          start: '2026-03-07T15:00:00-07:00',
          end: '2026-03-07T19:30:00-07:00',
          status: 'succeeded',
        },
      ],
    },
    {
      id: 'soak',
      label: 'Soak test',
      bars: [
        {
          id: 'soak',
          label: 'Overnight soak',
          start: '2026-03-07T20:00:00-07:00',
          end: '2026-03-08T09:00:00-06:00',
          status: 'succeeded',
        },
      ],
    },
    {
      id: 'ship',
      label: 'Release',
      bars: [
        {
          id: 'ship',
          label: 'Rollout',
          start: '2026-03-08T10:00:00-06:00',
          end: '2026-03-08T14:00:00-06:00',
          status: 'running',
        },
      ],
    },
  ];
</script>

<GanttChart label="Release schedule" {rows} scale="time" timeZone="America/Denver" />
