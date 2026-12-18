<script lang="ts" module>
  export const title = 'Basic phone input';
  export const description = 'Country selector plus national number with E.164 emission.';
  export const component = 'phone-input';
</script>

<script lang="ts">
  import { PhoneInput } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-field`);

  let phone = $state('');
</script>

<PhoneInput id={fieldId} bind:value={phone} label="Phone number" />

{#if phone}
  <p
    style="margin: 0.75rem 0 0; color: var(--cinder-text-muted); font-size: var(--cinder-text-xs);"
  >
    E.164: {phone}
  </p>
{/if}
