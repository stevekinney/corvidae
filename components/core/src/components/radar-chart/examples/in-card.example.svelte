<script lang="ts" module>
  export const title = 'Radar chart in a card';
  export const description =
    'A radar chart filling the width of a Card, with axis labels that stay inside the card.';
</script>

<script lang="ts">
  import { Card, RadarChart } from '@lostgradient/cinder';

  const axes = [
    { id: 'speed', label: 'Speed' },
    { id: 'reliability', label: 'Reliability' },
    { id: 'comfort', label: 'Comfort' },
    { id: 'safety', label: 'Safety' },
    { id: 'efficiency', label: 'Efficiency' },
  ];
  const series = [
    {
      id: 'team-a',
      label: 'Team A',
      values: { speed: 72, reliability: 88, comfort: 64, safety: 92, efficiency: 58 },
    },
  ];
</script>

<Card title="Team scorecard" description="Scores out of 100 across five quality areas.">
  <RadarChart
    label="Team A scorecard"
    description="Team A scores highest on safety and reliability."
    {axes}
    {series}
    max={100}
    dataTableVisibility="screen-reader-only"
  />
</Card>
