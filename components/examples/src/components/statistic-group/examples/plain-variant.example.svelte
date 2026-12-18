<script lang="ts" module>
  export const title = 'Plain variant under a spotlight';
  export const description =
    'variant="plain" draws no surface, border, padding or divider and sets its values a step smaller, so the supporting counts sit under a Spotlight without competing with it. Both share one left edge and the stack carries its own gap.';
</script>

<script lang="ts">
  import { Spotlight, StatisticGroup } from '@lostgradient/cinder';
</script>

<div class="home-counts">
  <Spotlight value="3 need you" />
  <StatisticGroup label="Home counts" columns={2} variant="plain">
    <StatisticGroup.Statistic label="Failed in 24 hours" value={3} attention />
    <StatisticGroup.Statistic label="Running now" value={0} />
  </StatisticGroup>
</div>

<style>
  .home-counts {
    display: grid;
    gap: var(--cinder-space-4);
    /* Two plain counts fill their columns, so an unbounded stack spreads them a screen apart. */
    max-inline-size: 28rem;
  }
</style>
