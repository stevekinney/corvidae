<script lang="ts">
  import type { GuideDocumentData } from '../../../native-document-data.ts';
  import ShellDocument from '../../../shell-app/shell-document.svelte';
  import Shell from '../../../shell-app/shell.svelte';

  let { data }: { data: GuideDocumentData } = $props();
</script>

<ShellDocument {data}>
  <Shell components={data.components} categories={data.categories} readmeHtml={data.readmeHtml} />
</ShellDocument>
