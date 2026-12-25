<script lang="ts" module>
  export const title = 'Plain observations';
  export const description = 'Every observation in each category, with equal values side by side.';
</script>

<script lang="ts">
  import { DotPlot } from '@lostgradient/cinder';

  const values = {
    Small: [12, 14, 14, 14, 17, 21],
    Medium: [18, 22, 22, 25, 31],
    Large: [27, 34, 34, 41, 46, 52],
  };
  const categories = Object.keys(values);
  const series = [
    {
      id: 'build',
      label: 'Build time (seconds)',
      observations: Object.entries(values).flatMap(([category, list]) =>
        list.map((value) => ({ category, value })),
      ),
    },
  ];
</script>

<DotPlot label="Build time by project size" {categories} {series} yAxis={{ label: 'Seconds' }} />
