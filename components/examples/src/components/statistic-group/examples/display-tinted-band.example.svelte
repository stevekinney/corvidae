<script lang="ts" module>
  export const title = 'Display stat band on an accent tint';
  export const description =
    'The plain variant has no surface of its own, so the wrapper owns the faint accent tint, its radius and its padding, and the display band sits inside it.';
</script>

<script lang="ts">
  import { StatisticGroup } from '@lostgradient/cinder';
</script>

<div
  style="background: var(--cinder-accent-background); border-radius: var(--cinder-radius-surface); padding: var(--cinder-space-10);"
>
  <StatisticGroup label="Highlights" columns={3} variant="plain" size="display">
    <StatisticGroup.Statistic label="Projects completed" value="400+" />
    <StatisticGroup.Statistic label="Client satisfaction" value="98%" />
    <StatisticGroup.Statistic label="Years in business" value={12} />
  </StatisticGroup>
</div>
