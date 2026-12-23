<script lang="ts">
  import type { LandingDocumentData } from '../../native-document-data.ts';
  import Landing from '../../shell-app/landing.svelte';
  import ShellDocument from '../../shell-app/shell-document.svelte';
  import Shell from '../../shell-app/shell.svelte';

  let { data }: { data: LandingDocumentData } = $props();
</script>

<ShellDocument {data}>
  <Shell components={data.components} categories={data.categories}>
    {#snippet landing()}
      <Landing looks={data.looks} />
    {/snippet}
  </Shell>
</ShellDocument>
