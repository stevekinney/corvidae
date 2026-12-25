<script lang="ts" module>
  export const title = 'Elapsed time';
  export const description =
    'Pipeline stages running in parallel, timed from the start of the run.';
</script>

<script lang="ts">
  import { GanttChart, type GanttRow } from '@lostgradient/cinder';

  const rows: GanttRow[] = [
    {
      id: 'install',
      label: 'Install',
      bars: [{ id: 'install', label: 'Install', start: 0, end: 38_000, status: 'succeeded' }],
    },
    {
      id: 'checks',
      label: 'Checks',
      bars: [
        { id: 'lint', label: 'Lint', start: 38_000, end: 71_000, status: 'succeeded' },
        { id: 'types', label: 'Type check', start: 38_000, end: 96_000, status: 'failed' },
        { id: 'format', label: 'Format', start: 72_000, end: 80_000, status: 'skipped' },
      ],
    },
    {
      id: 'test',
      label: 'Test',
      bars: [{ id: 'unit', label: 'Unit tests', start: 80_000, end: 154_000, status: 'running' }],
    },
    {
      id: 'deploy',
      label: 'Deploy',
      bars: [{ id: 'deploy', label: 'Deploy', start: 154_000, end: 170_000, status: 'pending' }],
    },
  ];
</script>

<GanttChart label="Pipeline run" {rows} scale="elapsed" />
