<script lang="ts">
  import FormField from '../form-field/form-field.svelte';
  import MarkdownEditor from './markdown-editor.svelte';

  let { initial }: { initial: string } = $props();
  // svelte-ignore state_referenced_locally
  let value = $state(initial);
</script>

<FormField id="body-field" label="Body">
  <MarkdownEditor id="body-field" bind:value />
</FormField>
<output data-testid="bound-value">{value}</output>
<button type="button" data-testid="reset" onclick={() => (value = 'reset')}>Reset</button>
