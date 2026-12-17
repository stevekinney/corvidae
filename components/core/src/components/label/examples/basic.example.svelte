<script lang="ts" module>
  export const title = 'Label for a hand-built field';
  export const description =
    'A standalone Label names a control it does not wrap. It carries the required and optional markers and the disabled treatment, so a hand-built field matches the form components.';
</script>

<script lang="ts">
  import { Input, Label, Stack } from '@lostgradient/cinder';

  const uid = $props.id();
  let name = $state('');
  let nickname = $state('');
  let locked = $state('4021 8830 1127');
</script>

<Stack gap="var(--cinder-space-4)">
  <div>
    <Label for="{uid}-name" required>Full name</Label>
    <Input id="{uid}-name" bind:value={name} />
  </div>
  <div>
    <Label for="{uid}-nickname" optional>Nickname</Label>
    <Input id="{uid}-nickname" bind:value={nickname} />
  </div>
  <div>
    <Label for="{uid}-locked" disabled>Account number</Label>
    <Input id="{uid}-locked" bind:value={locked} disabled />
  </div>
</Stack>
