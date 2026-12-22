<script lang="ts" module>
  export const title = 'Basic Markdown field';
  export const description =
    'A labelled rich-text field whose value is Markdown. Bold, links and lists show formatted as they are typed, and the formatting toolbar can be hidden.';
</script>

<script lang="ts">
  import { MarkdownField } from '@lostgradient/editor';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-field`);

  let notes = $state('Write **notes** with a [link](https://example.com).\n\n- first\n- second');
</script>

<MarkdownField
  id={fieldId}
  bind:value={notes}
  label="Notes"
  description="Select text and use the toolbar, or type ** or - to format it."
/>
