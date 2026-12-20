<script lang="ts">
  import { default as StatisticGroup } from '@lostgradient/statistic/components/statistic-group/index.ts';
</script>

<StatisticGroup id="statistic-display-default" label="Default" columns={3} variant="plain">
  <StatisticGroup.Statistic label="Projects completed" value="400+" />
  <StatisticGroup.Statistic label="Client satisfaction" value="98%" />
  <StatisticGroup.Statistic label="Years in business" value={12} />
</StatisticGroup>

<StatisticGroup
  id="statistic-display-band"
  label="Display"
  columns={3}
  variant="plain"
  size="display"
>
  <StatisticGroup.Statistic label="Projects completed" value="400+" />
  <StatisticGroup.Statistic label="Client satisfaction" value="98%" />
  <StatisticGroup.Statistic label="Years in business" value={12} />
</StatisticGroup>

<StatisticGroup
  id="statistic-display-trend"
  label="Display with a trend"
  columns={2}
  variant="plain"
  size="display"
>
  <StatisticGroup.Statistic
    label="Revenue"
    value="$48,250"
    trend={[31, 34, 33, 38, 41, 44, 48]}
    change={{ value: '4.75%', direction: 'up' }}
  />
  <StatisticGroup.Statistic label="Members" value={18} />
</StatisticGroup>
