<script lang="ts" module>
  export const title = 'Basic infinite scroll';
  export const description =
    'The sentinel auto-loads near the end of the list, and the button remains available as the manual fallback.';
</script>

<script lang="ts">
  import { LoadMore } from '@lostgradient/cinder';

  // A snapshot page holds the list still: the scroll trigger would otherwise load a different
  // number of rows by the time each width is captured. maxRetries 0 turns the trigger off.
  const autoLoad =
    typeof window === 'undefined'
      ? true
      : new URLSearchParams(window.location.search).get('snapshot') !== '1';

  let items = $state(Array.from({ length: 20 }, (_, index) => `Item ${index + 1}`));
  let loading = $state(false);
  let hasMore = $state(true);

  async function fetchNext() {
    loading = true;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    const start = items.length;
    items = [...items, ...Array.from({ length: 20 }, (_, index) => `Item ${start + index + 1}`)];
    loading = false;
    if (items.length >= 100) hasMore = false;
  }
</script>

<ul aria-busy={loading} style="margin: 0; padding-inline-start: 1.25rem;">
  {#each items as item}
    <li>{item}</li>
  {/each}
</ul>

{#if autoLoad}
  <LoadMore onLoadMore={fetchNext} bind:loading bind:hasMore />
{:else}
  <LoadMore onLoadMore={fetchNext} bind:loading bind:hasMore maxRetries={0} />
{/if}
