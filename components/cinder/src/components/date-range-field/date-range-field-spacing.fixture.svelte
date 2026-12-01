<script lang="ts">
  import DateRangeField from './date-range-field.svelte';
</script>

<!-- One field with its description alone and one with an error on its row, so the spacing is
     measured with and without an error line. -->
<div data-testid="plain">
  <DateRangeField
    id="spacing-plain"
    label="Backfill window"
    description="Runs inside this window are started again."
    presetsVisible={false}
  />
</div>
<div data-testid="invalid">
  <DateRangeField
    id="spacing-invalid"
    label="Backfill window"
    description="Runs inside this window are started again."
    error="The end date comes before the start date."
    presetsVisible={false}
  />
</div>
