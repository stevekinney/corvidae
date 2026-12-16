<script lang="ts" module>
  export const title = 'Optional labels';
  export const description =
    'A standalone Label and FormField both expose Optional as real label text.';
</script>

<script lang="ts">
  import { FormField, Input, Label } from '@lostgradient/cinder';

  let timezone = $state('');
  let nickname = $state('');
</script>

<div>
  <Label for="timezone" optional>Timezone</Label>
  <Input id="timezone" bind:value={timezone} />
</div>

<FormField id="nickname" label="Nickname" optional>
  <Input id="nickname" bind:value={nickname} />
</FormField>
