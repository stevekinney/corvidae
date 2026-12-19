<script lang="ts">
  import { default as MapMarker } from '@lostgradient/map-marker/components/map-marker/index.ts';
</script>

<div class="example-preview-row example-preview-row-layout">
  <MapMarker state="live" label="Live" name="Union Station Bar, happy hour live" />
  <MapMarker state="idle" label="8 pm" name="Larimer Taproom, happy hour starts 8 pm" />
  <MapMarker state="selected" label="6 pm" name="Ginger Bar, happy hour starts 6 pm" />
  <MapMarker state="cluster" label="12" name="12 places" />
</div>

<style>
  .example-preview-row-layout {
    align-items: flex-end;
  }
</style>
