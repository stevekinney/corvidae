<script lang="ts">
  import { default as StatisticGroup } from '@lostgradient/statistic/components/statistic-group/index.ts';
</script>

<StatisticGroup label="Workspace usage" columns="auto">
  <StatisticGroup.Statistic label="Projects" value={42} />
  <StatisticGroup.Statistic label="Members" value={18} />
  <StatisticGroup.Statistic label="Storage" value="64 GB" />
  <StatisticGroup.Statistic
    label="API calls"
    value={128400}
    valueFormatOptions={{ notation: 'compact' }}
  />
</StatisticGroup>

<!-- The plain variant (COR-2329): one stat in the page flow, with no frame. -->
<StatisticGroup label="Home counts" columns={1} variant="plain" data-testid="plain-group">
  <StatisticGroup.Statistic label="Failed in 24 hours" value={3} attention />
</StatisticGroup>

<!-- The same stat while it loads (COR-2329): the placeholder is one value line tall, so nothing
     under it moves when the number arrives. -->
<StatisticGroup label="Home counts" columns={1} variant="plain" data-testid="plain-group-loading">
  <StatisticGroup.Statistic label="Failed in 24 hours" value="" loading />
</StatisticGroup>

<!-- Captioned statistics loaded and loading (cinder#1632): `loadingCaption` keeps the caption's
     line and `loadingValueWidth` sizes the value's bar, so the loading group is as tall as the loaded one. -->
<StatisticGroup label="Failure totals" columns={2} data-testid="captioned-group">
  <StatisticGroup.Statistic label="Failed calls" value="1,204" caption="Across 3 models" />
  <StatisticGroup.Statistic label="Tokens" value="5.2M" caption="Input and output" />
</StatisticGroup>
<StatisticGroup label="Failure totals" columns={2} data-testid="captioned-group-loading">
  <StatisticGroup.Statistic
    label="Failed calls"
    value=""
    loading
    loadingCaption
    loadingValueWidth="5ch"
  />
  <StatisticGroup.Statistic
    label="Tokens"
    value=""
    loading
    loadingCaption
    loadingValueWidth="4ch"
  />
</StatisticGroup>
