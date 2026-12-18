<script lang="ts" module>
  export const title = 'Every state';
  export const description =
    'The three visible states side by side: active while the work runs, finished once it succeeds, and error when it fails. An inactive indicator draws nothing, so it never appears here. A long successDelay keeps finished on screen instead of resetting to inactive.';
</script>

<script lang="ts">
  import { InlineLoading } from '@lostgradient/cinder';
</script>

<div class="example-preview-column" style="align-items: flex-start; gap: 0.75rem;">
  <InlineLoading status="active" description="Saving changes" />
  <InlineLoading status="finished" description="Saved" successDelay={2_147_483_647} />
  <InlineLoading status="error" description="Save failed" />
</div>
