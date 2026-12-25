<script lang="ts">
  import { default as GanttChart } from '@lostgradient/chart/components/gantt-chart/index.ts';

  const rows = [
    {
      id: 'checks',
      label: 'Checks',
      bars: [
        { id: 'lint', label: 'Lint', start: 0, end: 42_000, status: 'succeeded' as const },
        { id: 'test', label: 'Test', start: 12_000, end: 95_000, status: 'running' as const },
      ],
    },
  ];
</script>

<div id="example-mount-gantt-chart">
  <GanttChart label="Pipeline run" {rows} scale="elapsed" dataTableVisibility="visible" />
</div>
<div id="example-mount-loading">
  <GanttChart label="Loading pipeline run" loading rows={[]} scale="elapsed" />
</div>
