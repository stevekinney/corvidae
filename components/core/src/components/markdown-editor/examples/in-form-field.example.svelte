<script lang="ts" module>
  export const title = 'Markdown editor in a form field';
  export const description =
    'The editor inside a FormField takes its label, description and error from the field.';
</script>

<script lang="ts">
  import { FormField, MarkdownEditor } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-field`);

  let body = $state('');
</script>

<FormField
  id={fieldId}
  label="Description"
  description="Markdown is supported."
  error={body.trim().length === 0 ? 'A description is required.' : undefined}
>
  <MarkdownEditor id={fieldId} bind:value={body} placeholder="What changed and why?" />
</FormField>
