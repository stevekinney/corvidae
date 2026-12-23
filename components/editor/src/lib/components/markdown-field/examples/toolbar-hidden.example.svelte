<script lang="ts" module>
  export const title = 'Markdown field with the toolbar hidden';
  export const description =
    'The formatting toolbar starts hidden. The person can show it again with the "Show formatting" button, and the field reports the choice through a bindable prop.';
</script>

<script lang="ts">
  import { MarkdownField } from '@lostgradient/editor';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-field`);

  let note = $state('Keep it **short**.');
  let toolbarVisible = $state(false);
</script>

<MarkdownField id={fieldId} bind:value={note} bind:toolbarVisible label="Quick note" rows={3} />
