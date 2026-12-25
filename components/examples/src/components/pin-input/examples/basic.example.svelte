<script lang="ts" module>
  export const title = 'Basic PIN input';
  export const description = 'Six-digit numeric code with auto-advance and SMS autofill.';
  export const component = 'pin-input';
</script>

<script lang="ts">
  import { PinInput } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-verification-code`);

  let code = $state('');
</script>

<PinInput id={fieldId} bind:value={code} label="Verification code" />

{#if code.length === 6}
  <p style="margin-top: 0.75rem; color: var(--cinder-text-muted);">Submitted: {code}</p>
{/if}
