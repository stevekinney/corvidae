<script lang="ts" module>
  export const title = 'Display stat band under a section intro';
  export const description =
    'size="display" turns the statistics into a marketing band: large bold accent values with the label beneath. Here a plain band follows a display Section header.';
</script>

<script lang="ts">
  import { Section, StatisticGroup } from '@lostgradient/cinder';
</script>

<Section
  size="display"
  align="center"
  title="Trusted by teams everywhere"
  description="A few numbers from the last decade of shipping."
>
  <StatisticGroup label="Highlights" columns={3} variant="plain" size="display">
    <StatisticGroup.Statistic label="Projects completed" value="400+" />
    <StatisticGroup.Statistic label="Client satisfaction" value="98%" />
    <StatisticGroup.Statistic label="Years in business" value={12} />
  </StatisticGroup>
</Section>
