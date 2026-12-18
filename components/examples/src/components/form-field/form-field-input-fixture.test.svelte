<script lang="ts">
  import FormField from '@lostgradient/form-field/components/form-field/form-field.svelte';
  import Input from '@lostgradient/cinder/components/input/input.svelte';

  let { error, description, note }: { error?: string; description?: string; note?: string } =
    $props();
  let value = $state('');
</script>

<FormField
  id="server-url"
  label="Server URL"
  {...error ? { error } : {}}
  {...description ? { description } : {}}
  {...note ? { note } : {}}
>
  <Input id="server-url" bind:value />
</FormField>
