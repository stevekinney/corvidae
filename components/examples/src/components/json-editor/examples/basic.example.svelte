<script lang="ts" module>
  export const title = 'Controlled JSON editor';
  export const description =
    'A controlled JSON editor with line numbers, folding, inline errors, and a Format action.';
</script>

<script lang="ts">
  import { JsonEditor } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-payload`);
  let value = $state('{\n  "region": "us-west-2",\n  "dryRun": true\n}');
</script>

<div style="max-inline-size: 36rem;">
  <JsonEditor
    id={fieldId}
    label="Request payload"
    description="Enter the JSON body sent with the request."
    {value}
    onValueChange={(nextValue) => (value = nextValue)}
  />
</div>
