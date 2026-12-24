<script lang="ts" module>
  export const title = 'JavaScript';
  export const description = 'A JavaScript source field with Tab indentation.';
</script>

<script lang="ts">
  import { CodeEditor } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-javascript`);
  let value = $state(
    "// Runs when a review arrives.\nexport async function handle(review) {\n  if (review.status === 'open') {\n    await notify(review.owner);\n  }\n}\n",
  );
</script>

<div style="max-inline-size: 36rem;">
  <CodeEditor
    id={fieldId}
    name="handler"
    label="Handler"
    description="Press Escape, then Tab, to leave the editor."
    language="javascript"
    tabIndents
    bind:value
  />
</div>
