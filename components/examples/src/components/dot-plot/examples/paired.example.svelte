<script lang="ts" module>
  export const title = 'Paired values';
  export const description = 'The same pages measured before and after, joined by a line.';
</script>

<script lang="ts">
  import { DotPlot } from '@lostgradient/cinder';

  const pages = [
    { id: 'home', before: 2.4, after: 1.3 },
    { id: 'search', before: 3.1, after: 2.2 },
    { id: 'checkout', before: 1.8, after: 1.9 },
    { id: 'account', before: 2.9, after: 1.6 },
  ];
  const series = [
    {
      id: 'load',
      label: 'Load time (seconds)',
      observations: pages.flatMap((page) => [
        { category: 'Before', value: page.before, pairId: page.id },
        { category: 'After', value: page.after, pairId: page.id },
      ]),
    },
  ];
</script>

<DotPlot label="Page load before and after" categories={['Before', 'After']} {series} />
