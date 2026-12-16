<script lang="ts" module>
  export const title = 'Filled appearance';
  export const description =
    'NumberInput passes the shared Input appearance to its grouped text field and steppers.';
</script>

<script lang="ts">
  import { NumberInput } from '@lostgradient/cinder';
</script>

<NumberInput
  id="retention"
  label="Keep for (filled)"
  value={30}
  adornment="days"
  appearance="filled"
/>
