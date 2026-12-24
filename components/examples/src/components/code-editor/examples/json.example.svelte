<script lang="ts" module>
  export const title = 'JSON';
  export const description =
    'A read-only JSON source field. JsonEditor adds validity and formatting.';
</script>

<script lang="ts">
  import { CodeEditor } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-json`);
</script>

<div style="max-inline-size: 36rem;">
  <CodeEditor
    id={fieldId}
    name="receipt"
    label="Receipt"
    language="json"
    value={'{\n  "region": "us-west-2",\n  "dryRun": true\n}'}
    readonly
  />
</div>
