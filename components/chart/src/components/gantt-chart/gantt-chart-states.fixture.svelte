<!--
  GanttChart's states for the browser suite: both scales, every status, bars on both sides of the
  icon threshold, long row labels and no rows. It reads no browser global, so
  `dot-plot-gantt.playwright.ts` also renders it on the server and serves the HTML without scripts.
-->
<script lang="ts">
  import type { GanttRow } from '../chart.types.ts';
  import GanttChart from './gantt-chart.svelte';

  const pipeline: GanttRow[] = [
    {
      id: 'checks',
      label: 'Checks',
      bars: [
        { id: 'lint', label: 'Lint', start: 0, end: 40_000, status: 'succeeded' },
        { id: 'types', label: 'Type check', start: 10_000, end: 70_000, status: 'failed' },
        { id: 'format', label: 'Format', start: 70_000, end: 70_000, status: 'skipped' },
      ],
    },
    {
      id: 'test',
      label: 'Test',
      bars: [
        { id: 'unit', label: 'Unit tests', start: 40_000, end: 90_000, status: 'running' },
        { id: 'sliver', label: 'Sliver', start: 95_000, end: 96_000, status: 'succeeded' },
      ],
    },
    {
      id: 'deploy',
      label: 'Deploy',
      bars: [{ id: 'deploy', label: 'Deploy', start: 100_000, end: 120_000, status: 'pending' }],
    },
  ];
  const long: GanttRow[] = [
    {
      id: 'a',
      label: 'Internationalization and localization of every customer-facing message',
      bars: [
        {
          id: 'a',
          label: 'Extract',
          start: '2026-03-07T22:00:00Z',
          end: '2026-03-08T11:00:00Z',
          status: 'succeeded',
        },
      ],
    },
    {
      id: 'b',
      label: 'Accessibilityconformanceverificationandcertification',
      bars: [
        {
          id: 'b',
          label: 'Audit',
          start: '2026-03-08T10:00:00Z',
          end: '2026-03-09T02:00:00Z',
          status: 'running',
        },
      ],
    },
  ];
  const clock = (id: string, start: string, end: string, status: 'succeeded' | 'failed') => ({
    id,
    label: id,
    start: `2026-11-01T${start}Z`,
    end: `2026-11-01T${end}Z`,
    status,
  });
  // New York's clocks show 1:00 to 2:00 twice on this night.
  const repeated: GanttRow[] = [
    {
      id: 'backup',
      label: 'Backup',
      bars: [clock('first-pass', '05:05', '05:50', 'succeeded')],
    },
    {
      id: 'report',
      label: 'Report',
      bars: [clock('second-pass', '06:10', '06:55', 'succeeded')],
    },
    // Ten seconds and no time at all: a failed instant beside bars with room for its icon.
    {
      id: 'alerts',
      label: 'Alerts',
      bars: [
        clock('page', '05:20', '05:20', 'failed'),
        clock('retry', '06:30:00', '06:30:10', 'failed'),
      ],
    },
  ];
</script>

<div class="gantt-states">
  <div data-testid="pipeline">
    <GanttChart label="Pipeline" rows={pipeline} scale="elapsed" />
  </div>
  <div data-testid="long">
    <GanttChart
      label="Release"
      rows={long}
      scale="time"
      timeZone="America/New_York"
      xAxis={{ label: 'New York time' }}
    />
  </div>
  <div data-testid="repeated-hour">
    <GanttChart
      label="The repeated hour"
      rows={repeated}
      scale="time"
      timeZone="America/New_York"
    />
  </div>
  <!-- Ticks with seconds: the longest labels that cannot break. -->
  <div data-testid="seconds">
    <GanttChart
      label="Seconds"
      rows={[
        {
          id: 'probe',
          label: 'Probe',
          bars: [clock('request', '17:00:05', '17:00:45', 'succeeded')],
        },
      ]}
      scale="time"
    />
  </div>
  <div data-testid="loading">
    <GanttChart label="Loading" rows={[]} scale="elapsed" loading />
  </div>
  <div data-testid="empty">
    <GanttChart label="No data" rows={[]} scale="elapsed" />
  </div>
</div>

<style>
  .gantt-states {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cinder-space-8);
  }
</style>
