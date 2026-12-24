<script lang="ts" module>
  export const title = 'Point markers';
  export const description = 'A marker names the point where two series cross.';
</script>

<script lang="ts">
  import { LineChart } from '@lostgradient/cinder';

  const series = [
    {
      id: 'before',
      label: 'Before',
      data: [
        { x: 1, y: 80 },
        { x: 2, y: 68 },
        { x: 3, y: 56 },
        { x: 4, y: 44 },
      ],
    },
    {
      id: 'after',
      label: 'After',
      data: [
        { x: 1, y: 40 },
        { x: 2, y: 46 },
        { x: 3, y: 56 },
        { x: 4, y: 70 },
      ],
    },
  ];
</script>

<LineChart
  label="Time per build"
  {series}
  markers={[{ seriesId: 'after', x: 3, label: 'Crossover' }]}
/>
