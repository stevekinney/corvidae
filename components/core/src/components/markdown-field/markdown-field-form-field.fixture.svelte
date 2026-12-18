<script lang="ts">
  import FormField from '@lostgradient/form-field/components/form-field/form-field.svelte';
  import MarkdownField from './markdown-field.svelte';

  let { initial }: { initial: string } = $props();
  // svelte-ignore state_referenced_locally
  let value = $state(initial);
</script>

<FormField id="body-field" label="Body">
  <MarkdownField id="body-field" bind:value />
</FormField>
<output data-testid="bound-value">{value}</output>
<button type="button" data-testid="reset" onclick={() => (value = 'reset')}>Reset</button>
