<script lang="ts" module>
  export const title = 'Slider with formatted value text';
  export const description =
    'Use `valueText` to format the value for screen readers and `displayValue` to show the same words beside the label — percentages, currency, dates. The formatted value appears once, in the header.';
</script>

<script lang="ts">
  import { Slider } from '@lostgradient/cinder';
  let percent = $state(60);
  let price = $state(250);

  const usd = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  });
</script>

<div style="display: flex; flex-direction: column; gap: 1.5rem; max-width: 24rem;">
  <Slider
    label="Opacity"
    value={percent}
    valueText={(value) => `${value} percent`}
    displayValue={(value) => `${value}%`}
    onValueChange={(next) => {
      percent = next;
    }}
  />

  <Slider
    label="Budget"
    value={price}
    min={0}
    max={1000}
    step={25}
    valueText={(value) => usd.format(value)}
    displayValue={(value) => usd.format(value)}
    onValueChange={(next) => {
      price = next;
    }}
  />
</div>
