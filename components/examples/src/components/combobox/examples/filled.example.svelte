<script lang="ts" module>
  export const title = 'Filled appearance';
  export const description =
    'Use a filled combobox on a comfortable, content-first form. The explicit appearance keeps the inset field treatment outside a comfortable-density subtree too.';
</script>

<script lang="ts">
  import { Combobox } from '@lostgradient/cinder';

  const timeZones = [
    { value: 'america-denver', label: 'America/Denver' },
    { value: 'america-new-york', label: 'America/New_York' },
  ];
</script>

<div style="max-inline-size: 24rem;">
  <Combobox
    id="time-zone"
    label="Time zone"
    placeholder="Choose a time zone"
    options={timeZones}
    appearance="filled"
  />
</div>
