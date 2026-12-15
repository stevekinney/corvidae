<script lang="ts" module>
  export const title = 'Basic Markdown editor';
  export const description =
    'A labelled Markdown field with Write and Preview modes and a formatting toolbar.';
</script>

<script lang="ts">
  import { MarkdownEditor } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-field`);

  let notes = $state('Write **notes** with a [link](https://example.com).\n\n- first\n- second');
</script>

<MarkdownEditor
  id={fieldId}
  bind:value={notes}
  label="Notes"
  description="Switch to Preview to see the rendered result."
/>
