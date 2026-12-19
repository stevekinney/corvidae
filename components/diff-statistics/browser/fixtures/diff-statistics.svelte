<script lang="ts">
  import { default as DiffStatistics } from '@lostgradient/diff-statistics/components/diff-statistics/index.ts';
</script>

<div class="example-grid gap-3">
  <DiffStatistics added={12} removed={4} modified={3} />
  <DiffStatistics added={12} removed={0} modified={0} variant="compact" zeroVisible={false} />
</div>

<style>
  .example-grid {
    display: grid;
  }
</style>
