<script lang="ts">
  import { default as StatisticGroup } from '@lostgradient/statistic/components/statistic-group/index.ts';
  import { default as Statistic } from '@lostgradient/statistic/components/statistic/index.ts';
</script>

<div id="statistic-trend-free">
  <Statistic
    label="Revenue"
    value="$48,250"
    trend={[31, 34, 33, 38, 41, 44, 48]}
    change={{ value: '4.75%', direction: 'up' }}
    caption="Rising for seven weeks"
  />
</div>

<StatisticGroup id="statistic-trend-group" label="Trend cells" variant="cards" columns={2}>
  <StatisticGroup.Statistic
    label="Revenue"
    value="$48,250"
    trend={[31, 34, 33, 38, 41, 44, 48]}
    change={{ value: '4.75%', direction: 'up' }}
    caption="Rising for seven weeks"
  />
  <StatisticGroup.Statistic
    label="Members"
    value={18}
    change={{ value: '2', direction: 'up' }}
    caption="Two joined this week"
  />
</StatisticGroup>

<div id="statistic-trend-flex" class="fixture-statistic-trend-flex">
  <Statistic
    label="Revenue"
    value="$48,250"
    trend={[31, 34, 33, 38, 41, 44, 48]}
    change={{ value: '4.75%', direction: 'up' }}
  />
  <Statistic label="Members" value={18} />
</div>

<div id="statistic-trend-auto" class="fixture-statistic-trend-auto">
  <Statistic label="Churn" value="2.1%" trend={[3.4, 3.1, 3.2, 2.8, 2.6, 2.3, 2.1]} />
</div>

<style>
  .fixture-statistic-trend-flex {
    display: flex;
    gap: var(--cinder-space-4);
  }

  .fixture-statistic-trend-auto {
    display: inline-grid;
    grid-template-columns: auto;
  }
</style>
