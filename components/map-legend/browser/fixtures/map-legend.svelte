<script lang="ts">
  import { default as MapLegend } from '@lostgradient/map-legend/components/map-legend/index.ts';
</script>

<MapLegend
  label="Map key"
  items={[
    { state: 'live', label: 'Happy hour now' },
    { state: 'idle', label: 'Starts later' },
    { state: 'selected', label: 'Selected' },
    { state: 'cluster', label: 'Several places' },
  ]}
/>
