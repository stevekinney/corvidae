<script lang="ts">
  import type { ProseDocumentData } from '../../../native-document-data.ts';
  import ShellDocument from '../../../shell-app/shell-document.svelte';
  import Shell from '../../../shell-app/shell.svelte';

  let { data }: { data: ProseDocumentData } = $props();
</script>

<ShellDocument {data}>
  <Shell components={data.components} prose={data.prose} />
</ShellDocument>
