<script lang="ts" module>
  export const title = 'Single series radar chart';
  export const description =
    'One series plotted across six axes with the default maximum and rings.';
</script>

<script lang="ts">
  import { RadarChart } from '@lostgradient/cinder';

  const axes = [
    { id: 'speed', label: 'Speed' },
    { id: 'reliability', label: 'Reliability' },
    { id: 'comfort', label: 'Comfort' },
    { id: 'safety', label: 'Safety' },
    { id: 'efficiency', label: 'Efficiency' },
    { id: 'design', label: 'Design' },
  ];
  const series = [
    {
      id: 'team-a',
      label: 'Team A',
      values: { speed: 72, reliability: 88, comfort: 64, safety: 92, efficiency: 58, design: 76 },
    },
  ];
</script>

<RadarChart label="Team A scorecard" {axes} {series} />
