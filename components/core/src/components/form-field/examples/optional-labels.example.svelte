<script lang="ts" module>
  export const title = 'Optional labels';
  export const description =
    'A standalone Label and FormField both expose Optional as real label text.';
</script>

<script lang="ts">
  import { FormField, Input, Label } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let timezoneId = $derived(`${mountIdPrefix ?? uid}-timezone`);
  let nicknameId = $derived(`${mountIdPrefix ?? uid}-nickname`);

  let timezone = $state('');
  let nickname = $state('');
</script>

<div style="display: grid; gap: 1.25rem; max-inline-size: 30rem;">
  <div style="display: grid; gap: 0.375rem;">
    <Label for={timezoneId} optional>Timezone</Label>
    <Input id={timezoneId} bind:value={timezone} placeholder="America/Chicago" />
  </div>

  <FormField id={nicknameId} label="Nickname" optional>
    <Input id={nicknameId} bind:value={nickname} placeholder="What should we call you?" />
  </FormField>
</div>
