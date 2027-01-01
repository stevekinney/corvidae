<script lang="ts">
  import type { CatalogTransport } from '@lostgradient/backchannel/client';
  import { QueryClient } from '@tanstack/svelte-query';
  import ApiKeySettings from '../../src/ApiKeySettings.svelte';
  import { ApiKeySettingsProvider } from '../../src/svelte.ts';

  let { transport }: { transport: CatalogTransport } = $props();
  const cache = new QueryClient();
</script>

<ApiKeySettingsProvider scope="A" {cache} {transport}><ApiKeySettings /></ApiKeySettingsProvider>
