<script lang="ts" module>
  export const title = 'Markdown field in a form field';
  export const description =
    'The field inside a FormField takes its label, description and error from the field.';
</script>

<script lang="ts">
  import { FormField } from '@lostgradient/cinder';
  import { MarkdownField } from '@lostgradient/editor';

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
  <MarkdownField
    id={fieldId}
    bind:value={body}
    name="description"
    placeholder="What changed and why?"
  />
</FormField>
