<script lang="ts">
  /** Test-only harness wrapping `QueryClientProvider` around `TimelineTab` (mirrors `overview-tab.test-harness.svelte`). */
  import { QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
  import type { ComponentProps } from 'svelte';

  import TimelineTab from './timeline-tab.svelte';

  import RunHowItRanTabs from '../runs/run-how-it-ran-tabs.svelte';

  let {
    inTabs = false,
    ...props
  }: ComponentProps<typeof TimelineTab> & {
    /** Shows the steps in the tabs of How it ran, as the run page does. */
    inTabs?: boolean;
  } = $props();

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
</script>

<QueryClientProvider client={queryClient}>
  {#if inTabs}
    <RunHowItRanTabs {steps} raw={other} />
  {:else}
    {@render steps()}
  {/if}
</QueryClientProvider>

{#snippet steps()}
  <TimelineTab {...props} />
{/snippet}

{#snippet other()}
  <p>Raw</p>
{/snippet}
