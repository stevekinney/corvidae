<script lang="ts" module>
  export const title = 'With a unit';
  export const description =
    'A number and its unit in one field: the menu at the end picks the unit and leaves the number alone.';
</script>

<script lang="ts">
  import { Input } from '@lostgradient/cinder';

  let blur = $state('4');
  let unit = $state('px');
</script>

<div style="max-inline-size: 12rem;">
  <Input
    id="blur"
    label="Blur"
    inputmode="decimal"
    bind:value={blur}
    units={[{ value: 'px' }, { value: 'rem' }]}
    bind:unit
  />
</div>
