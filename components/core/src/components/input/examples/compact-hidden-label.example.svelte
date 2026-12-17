<script lang="ts" module>
  export const title = 'Placeholder as a hint beside a visible label';
  export const description =
    'A placeholder shows an example value only; the visible label names the field, so it still has a name once someone has typed into it.';
</script>

<script lang="ts">
  import { Input } from '@lostgradient/cinder';

  let token = $state('');
</script>

<div style="max-inline-size: 28rem;">
  <Input
    id="demo-token"
    bind:value={token}
    label="Demo token"
    autocomplete="off"
    placeholder="e.g. demo_1234abcd"
  />
</div>
