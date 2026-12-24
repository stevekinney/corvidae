<script lang="ts" module>
  export const title = 'Markdown';
  export const description = 'A Markdown source field whose long lines wrap.';
</script>

<script lang="ts">
  import { CodeEditor } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-markdown`);
  let value = $state(
    '# Release helper\n\nSummarize the changes since the last release, then ask before posting.\n\n- Read the **changelog**.\n- Link each [pull request](https://example.com/pulls).\n',
  );
</script>

<div style="max-inline-size: 36rem;">
  <CodeEditor
    id={fieldId}
    name="instructions"
    label="Instructions"
    language="markdown"
    wrap="soft"
    rows={10}
    bind:value
  />
</div>
