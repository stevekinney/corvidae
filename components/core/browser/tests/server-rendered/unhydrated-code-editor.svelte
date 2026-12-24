<!--
  `CodeEditor` server-rendered by `unhydrated-code-editor.playwright.ts` and never hydrated
  (COR-3479). The form submits by GET, so the spec reads what was posted from the address.
-->
<script lang="ts">
  import { CodeEditor } from '@lostgradient/cinder';

  const long = `const message = '${'A very long line of source that goes on. '.repeat(8)}';`;
</script>

<form method="get" action="/server-rendered/unhydrated-code-editor/submitted">
  <CodeEditor
    id="source"
    name="source"
    label="Source"
    language="javascript"
    value={'const a = 1;'}
    rows={4}
    tabIndents
    diagnostics={[{ line: 1, message: 'Nothing reads a.', severity: 'warning' }]}
  />
  <CodeEditor id="readonly" name="readonly" label="Read only" value="kept" readonly />
  <CodeEditor id="disabled" name="disabled" label="Disabled" value="left out" disabled />
  <CodeEditor id="wrapped" name="wrapped" label="Wrapped" value={long} wrap="soft" />
  <CodeEditor id="unwrapped" name="unwrapped" label="Unwrapped" value={long} wrap="off" />
  <button type="submit">Save</button>
</form>
