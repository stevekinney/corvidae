<script lang="ts" module>
  export const title = 'Scrub every series';
  export const description = 'One slider reads every series at the current month and selects it.';
</script>

<script lang="ts">
  import { LineChart } from '@lostgradient/cinder';

  const months = ['Jan', 'Feb', 'Mar', 'Apr'];
  const monthly = (values: (number | null)[]) =>
    months.map((x, index) => ({ x, y: values[index]! }));
  const series = [
    { id: 'signups', label: 'Signups', data: monthly([84, 96, 112, 130]) },
    { id: 'activated', label: 'Activated', data: monthly([42, 58, null, 91]) },
  ];
  let selectedX = $state<string | number | Date | undefined>('Feb');
</script>

<LineChart label="Activation funnel" {series} interactionMode="scrub" bind:selectedX tooltip />
<p>Selected month: {String(selectedX ?? 'none')}</p>
