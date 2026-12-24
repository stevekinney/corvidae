<script lang="ts" module>
  export const title = 'TypeScript';
  export const description = 'A TypeScript source field with a warning marked at its line.';
</script>

<script lang="ts">
  import { CodeEditor } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-typescript`);
  let value = $state(
    'interface Review {\n  owner: string;\n  retries: number;\n}\n\nexport const limit: number = 3;\n',
  );
</script>

<div style="max-inline-size: 36rem;">
  <CodeEditor
    id={fieldId}
    name="types"
    label="Types"
    language="typescript"
    diagnostics={[{ line: 6, message: 'Nothing reads this limit yet.', severity: 'warning' }]}
    bind:value
  />
</div>
