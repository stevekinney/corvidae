<script lang="ts" module>
  export const title = 'Plain text';
  export const description = 'Source with no highlighting, and a disabled field.';
</script>

<script lang="ts">
  import { CodeEditor } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let prefix = $derived(mountIdPrefix ?? uid);
  let value = $state('REGION=us-west-2\nRETRIES=3\n');
</script>

<div style="display: grid; gap: var(--cinder-space-4); max-inline-size: 36rem;">
  <CodeEditor id="{prefix}-text" name="environment" label="Environment" bind:value />
  <CodeEditor id="{prefix}-disabled" name="locked" label="Locked environment" {value} disabled />
</div>
