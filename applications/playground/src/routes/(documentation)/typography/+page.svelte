<script lang="ts">
  import type { TypographyDocumentData } from '../../../native-document-data.ts';
  import ShellDocument from '../../../shell-app/shell-document.svelte';
  import Shell from '../../../shell-app/shell.svelte';
  import Typography from '../../../shell-app/typography.svelte';

  let { data }: { data: TypographyDocumentData } = $props();
</script>

<ShellDocument {data}>
  <Shell components={data.components} categories={data.categories}>
    {#snippet landing()}
      <Typography />
    {/snippet}
  </Shell>
</ShellDocument>
