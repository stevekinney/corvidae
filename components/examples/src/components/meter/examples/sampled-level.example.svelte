<script lang="ts" module>
  export const title = 'Sampled level';
  export const description =
    'The consumer supplies linear readings; the meter owns peak hold and freshness.';
</script>

<script lang="ts">
  import { Meter } from '@lostgradient/cinder';
  function subscribe(report: (value: number) => void): () => void {
    const timer = setInterval(() => report((Math.sin(performance.now() / 1000) + 1) / 2), 100);
    return () => clearInterval(timer);
  }
</script>

<Meter
  ariaLabel="Signal level"
  min={0}
  max={1}
  level={{ subscribe, formatValue: (value) => `${Math.round(value * 100)}%` }}
/>
