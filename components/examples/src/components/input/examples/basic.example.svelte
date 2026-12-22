<script lang="ts" module>
  export const title = 'Basic input';
  export const description =
    'Text input with a label, a bound value, and a 44px minimum height on touch. The input keeps this touch minimum when paired with an addon.';
</script>

<script lang="ts">
  import { Input } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-field`);

  let name = $state('');
</script>

<div style="max-inline-size: 28rem;">
  <Input id={fieldId} bind:value={name} label="Full name" placeholder="e.g. Jane Smith" />
  {#if name}
    <p style="margin-top: 0.5rem; color: var(--cinder-text-muted);">Hello, {name}!</p>
  {/if}
</div>
