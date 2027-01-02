<script lang="ts">
  import type { SidebarDocumentData } from '../../../native-document-data.ts';
  import Article from '../../../shell-app/article.svelte';
  import ShellDocument from '../../../shell-app/shell-document.svelte';
  import Shell from '../../../shell-app/shell.svelte';

  let { data }: { data: SidebarDocumentData } = $props();
</script>

<ShellDocument {data}>
  <Shell components={data.components}>
    {#snippet landing()}
      <Article />
    {/snippet}
  </Shell>
</ShellDocument>
