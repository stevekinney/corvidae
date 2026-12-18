<script lang="ts" module>
  export const title = 'Custom range';
  export const description =
    'Map the meter to a non-zero bounded range. Each bar is named by a visible label and reads its value beside it.';
</script>

<script lang="ts">
  import { Meter, Text } from '@lostgradient/cinder';
</script>

<div style="display: flex; flex-direction: column; gap: 1rem;">
  <div style="display: grid; gap: 0.25rem;">
    <div style="display: flex; justify-content: space-between; gap: 1rem;">
      <Text variant="caption" id="meter-range-intake">Intake temperature, 20 to 80 °C</Text>
      <Text variant="caption">45 °C</Text>
    </div>
    <Meter
      value={45}
      min={20}
      max={80}
      ariaLabelledby="meter-range-intake"
      ariaValueText="45 degrees Celsius"
    />
  </div>
  <div style="display: grid; gap: 0.25rem;">
    <div style="display: flex; justify-content: space-between; gap: 1rem;">
      <Text variant="caption" id="meter-range-exhaust">Exhaust temperature, 20 to 80 °C</Text>
      <Text variant="caption">73 °C</Text>
    </div>
    <Meter
      value={73}
      min={20}
      max={80}
      ariaLabelledby="meter-range-exhaust"
      ariaValueText="73 degrees Celsius"
    />
  </div>
</div>
