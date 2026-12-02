<script lang="ts">
  import { StatisticGroup } from '@lostgradient/cinder';
</script>

<StatisticGroup id="statistic-group-fixed-three" label="Fixed three" variant="default" columns={3}>
  <StatisticGroup.Statistic label="Projects" value={42} />
  <StatisticGroup.Statistic label="Members" value={18} />
  <StatisticGroup.Statistic label="Storage" value="64 GB" />
</StatisticGroup>

<StatisticGroup
  id="statistic-group-fixed-three-of-four"
  label="Fixed three, four statistics"
  variant="default"
  columns={3}
>
  <StatisticGroup.Statistic label="Projects" value={42} />
  <StatisticGroup.Statistic label="Members" value={18} />
  <StatisticGroup.Statistic label="Storage" value="64 GB" />
  <StatisticGroup.Statistic label="Builds" value={310} />
</StatisticGroup>

<StatisticGroup id="statistic-group-fixed-four" label="Fixed four" variant="default" columns={4}>
  <StatisticGroup.Statistic label="Projects" value={42} />
  <StatisticGroup.Statistic label="Members" value={18} />
  <StatisticGroup.Statistic label="Storage" value="64 GB" />
  <StatisticGroup.Statistic label="Builds" value={310} />
</StatisticGroup>

<StatisticGroup id="statistic-group-fixed-one" label="Fixed one" variant="default" columns={1}>
  <StatisticGroup.Statistic label="Projects" value={42} />
  <StatisticGroup.Statistic label="Members" value={18} />
  <StatisticGroup.Statistic label="Storage" value="64 GB" />
</StatisticGroup>

<StatisticGroup id="statistic-group-auto-three" label="Automatic three" variant="default">
  <StatisticGroup.Statistic label="Projects" value={42} />
  <StatisticGroup.Statistic label="Members" value={18} />
  <StatisticGroup.Statistic label="Storage" value="64 GB" />
</StatisticGroup>

<StatisticGroup id="statistic-group-auto-four" label="Automatic four" variant="default">
  <StatisticGroup.Statistic label="Projects" value={42} />
  <StatisticGroup.Statistic label="Members" value={18} />
  <StatisticGroup.Statistic label="Storage" value="64 GB" />
  <StatisticGroup.Statistic label="Builds" value={310} />
</StatisticGroup>
