<script lang="ts">
  /*
   * The page for an address no route serves, and for any failure no nearer error page takes.
   * It says what happened, offers a search of the components that opens the home page's
   * component palette with the words already typed, and links back home.
   */
  import { Button, Link, SearchField } from '@lostgradient/cinder';

  type Props = { status: number; error?: { message: string } | undefined };

  let { status }: Props = $props();

  const missing = $derived(status === 404);
</script>

<svelte:head>
  <title>{missing ? 'Page not found' : 'Something went wrong'} — Cinder</title>
  <link rel="stylesheet" href="/styles/all.css" />
</svelte:head>

<main class="not-found" data-testid="error-page">
  <h1>{missing ? 'Page not found' : 'Something went wrong'}</h1>
  {#if missing}
    <p>
      Nothing lives at this address. The page may have moved, or the link that brought you here may
      be mistyped. Search the components by name, or start again from the component library.
    </p>
  {:else}
    <p>
      This page couldn’t be shown. Try it again in a moment, search the components by name, or start
      again from the component library.
    </p>
  {/if}
  <form class="not-found__search" role="search" method="get" action="/">
    <label for="not-found-search">Search the components</label>
    <div class="not-found__row">
      <SearchField id="not-found-search" name="search" placeholder="Button, Modal, Table…" />
      <Button type="submit" variant="secondary" label="Search" />
    </div>
  </form>
  <p><Link href="/" data-velveteen-reload>Go to the component library</Link></p>
</main>

<style>
  :global(*),
  :global(*::before),
  :global(*::after) {
    box-sizing: border-box;
  }

  :global(html) {
    color-scheme: light dark;
  }

  :global(body) {
    margin: 0;
    background-color: var(--cinder-surface-canvas);
    color: var(--cinder-text-default);
    font-family: var(--cinder-font-sans);
    font-size: var(--cinder-text-base);
    line-height: var(--cinder-leading-normal);
  }

  .not-found {
    display: grid;
    gap: var(--cinder-space-4);
    max-width: 36rem;
    margin: 0 auto;
    padding: var(--cinder-space-12) var(--cinder-space-4);
  }

  h1 {
    margin: 0;
    font-size: var(--cinder-text-2xl);
    font-weight: var(--cinder-font-semibold);
    line-height: var(--cinder-leading-tight);
  }

  p {
    margin: 0;
  }

  .not-found__search {
    display: grid;
    gap: var(--cinder-space-2);
  }

  label {
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-medium);
  }

  .not-found__row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-2);
  }

  .not-found__row > :global(:first-child) {
    flex: 1 1 14rem;
    min-width: 0;
  }
</style>
