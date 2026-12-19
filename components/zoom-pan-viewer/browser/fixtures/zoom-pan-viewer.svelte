<script lang="ts">
  import { default as ZoomPanViewer } from '@lostgradient/zoom-pan-viewer/components/zoom-pan-viewer/index.ts';
</script>

<ZoomPanViewer ariaLabel="Architecture diagram">
  {#snippet children()}
    <div class="children-div padding-block-12 padding-inline-12 background-surface-raised">
      Architecture diagram
    </div>
  {/snippet}
</ZoomPanViewer>

<style>
  .children-div {
    min-width: 36rem;
    min-height: 12rem;
  }
</style>
