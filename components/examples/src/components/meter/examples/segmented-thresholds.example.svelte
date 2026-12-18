<script lang="ts" module>
  export const title = 'Segmented thresholds';
  export const description =
    'Render low, optimal, and high regions while preserving meter semantics for assistive technology. The state is also written out beside the value, so the coloured bands are never the only cue.';
</script>

<script lang="ts">
  import { Meter, Text } from '@lostgradient/cinder';
</script>

<div style="display: flex; flex-direction: column; gap: 1rem;">
  <div style="display: grid; gap: 0.25rem;">
    <div style="display: flex; justify-content: space-between; gap: 1rem;">
      <Text variant="caption" id="meter-bands-busy">CPU utilization, primary server</Text>
      <Text variant="caption">82%</Text>
    </div>
    <Meter
      value={82}
      low={30}
      high={70}
      optimum={50}
      ariaLabelledby="meter-bands-busy"
      ariaValueText="82 percent, above the recommended range"
    />
    <Text variant="caption">Above the recommended range</Text>
  </div>
  <div style="display: grid; gap: 0.25rem;">
    <div style="display: flex; justify-content: space-between; gap: 1rem;">
      <Text variant="caption" id="meter-bands-calm">CPU utilization, replica</Text>
      <Text variant="caption">48%</Text>
    </div>
    <Meter
      value={48}
      low={30}
      high={70}
      optimum={50}
      ariaLabelledby="meter-bands-calm"
      ariaValueText="48 percent, in the recommended range"
    />
    <Text variant="caption">In the recommended range</Text>
  </div>
</div>
