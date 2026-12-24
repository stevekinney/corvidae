<script lang="ts" module>
  export const title = 'YAML';
  export const description = 'A YAML source field with an error marked at its line.';
</script>

<script lang="ts">
  import { CodeEditor } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-yaml`);
  let value = $state('name: nightly-digest\nschedule: "0 7 * * *"\nagent: release-helper\n');
</script>

<div style="max-inline-size: 36rem;">
  <CodeEditor
    id={fieldId}
    name="workflow"
    label="Workflow"
    language="yaml"
    diagnostics={[
      { line: 3, message: 'No agent with the ID release-helper is available.', severity: 'error' },
    ]}
    bind:value
  />
</div>
