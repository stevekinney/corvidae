<script lang="ts" module>
  export const title = 'Basic meter';
  export const description =
    'Bounded measurement for a fluctuating value. Each bar is named by a visible label and reads its value beside it, so a column of bars can be told apart.';
</script>

<script lang="ts">
  import { Meter, Text } from '@lostgradient/cinder';
</script>

<div style="display: flex; flex-direction: column; gap: 1rem;">
  <div style="display: grid; gap: 0.25rem;">
    <div style="display: flex; justify-content: space-between; gap: 1rem;">
      <Text variant="caption" id="meter-basic-battery">Battery level</Text>
      <Text variant="caption">32%</Text>
    </div>
    <Meter value={32} ariaLabelledby="meter-basic-battery" ariaValueText="32 percent" />
  </div>
  <div style="display: grid; gap: 0.25rem;">
    <div style="display: flex; justify-content: space-between; gap: 1rem;">
      <Text variant="caption" id="meter-basic-memory">Memory usage</Text>
      <Text variant="caption">68%</Text>
    </div>
    <Meter value={68} ariaLabelledby="meter-basic-memory" ariaValueText="68 percent" />
  </div>
  <div style="display: grid; gap: 0.25rem;">
    <Text variant="caption" id="meter-basic-cost">Cost estimate</Text>
    <Meter
      verdict={{ level: 'unknown', label: 'Awaiting estimate' }}
      ariaLabelledby="meter-basic-cost"
    />
  </div>
</div>
