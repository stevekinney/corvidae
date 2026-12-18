<script lang="ts" module>
  export const title = 'Responsive grid';
  export const description =
    'Container-query-driven layout: the grid follows the width of its container, not the viewport. ' +
    'Below 40rem: 1 column. At 40rem: 2 columns (for columns≥2). At 60rem: 3 (for columns≥3). At 80rem: 4.';
</script>

<script lang="ts">
  import { FormField, FormSection, Input } from '@lostgradient/cinder';
  let firstName = $state('');
  let lastName = $state('');
  let email = $state('');
  let phone = $state('');
</script>

<!--
  columns=4 means up to four columns; the actual count follows the width of the container the
  section sits in, not the viewport.
-->
<div
  style="min-inline-size: 18rem; padding: var(--cinder-space-4); border: var(--cinder-border-width) solid var(--cinder-border); border-radius: var(--cinder-radius-md);"
>
  <FormSection heading="Contact information" columns={4}>
    <FormField id="first-name" label="First name">
      <Input id="first-name" bind:value={firstName} placeholder="Jane" />
    </FormField>
    <FormField id="last-name" label="Last name">
      <Input id="last-name" bind:value={lastName} placeholder="Smith" />
    </FormField>
    <FormField id="email-address" label="Email">
      <Input id="email-address" bind:value={email} type="email" placeholder="you@example.com" />
    </FormField>
    <FormField id="phone" label="Phone">
      <Input id="phone" bind:value={phone} type="tel" placeholder="+1 555 000 0000" />
    </FormField>
  </FormSection>
</div>
