<script lang="ts">
  import { tick } from 'svelte';
  import {
    Button,
    CommandItem,
    CommandPalette,
    Drawer,
    Input,
    Modal,
    Sidebar,
    SideNavigation,
    trackInputModality,
  } from '@lostgradient/cinder';

  $effect(() => trackInputModality());

  // Overlays whose opener goes away because the page changes under them. `dialog` picks the kind,
  // `order` when the link inside it navigates, and `page-owned` draws the dialog as part of the
  // first page, so leaving takes it away.
  const query = new URLSearchParams(globalThis.location.search);
  const asksIn = query.get('dialog') ?? 'modal';
  const order = query.get('order') ?? 'navigate-close';
  const pageOwned = query.has('page-owned');

  let page = $state<'one' | 'two'>('one');
  let search = $state('');
  let linksOpen = $state(false);
  let paletteOpen = $state(false);
  let sidebarCollapsed = $state(false);

  // As a client router does: a new path, the new page, and then focus on the body.
  function navigate() {
    // `query-only`: the next page is the same path with another query, and is still rebuilt.
    const address = query.has('query-only')
      ? `${location.pathname}${location.search}&tool=1`
      : `${location.pathname}/next${location.search}`;
    history.pushState({}, '', address);
    page = 'two';
    void tick().then(() => {
      document.body.tabIndex = -1;
      document.body.focus({ preventScroll: true });
      document.body.removeAttribute('tabindex');
      return undefined;
    });
  }

  function follow(event: Event) {
    event.preventDefault();
    if (order === 'navigate-close') {
      navigate();
      linksOpen = false;
    } else if (order === 'close-navigate') {
      linksOpen = false;
      navigate();
    } else if (order === 'close-then-frame') {
      linksOpen = false;
      requestAnimationFrame(navigate);
    } else if (order === 'leave') {
      navigate();
    } else {
      linksOpen = false;
    }
  }

  function afterExit() {
    if (order === 'after-exit' && page === 'one') navigate();
  }

  function openPalette(event: KeyboardEvent) {
    if (!event.ctrlKey || event.key !== 'k') return;
    event.preventDefault();
    paletteOpen = true;
  }
</script>

{#snippet links()}
  <a href="next" onclick={follow}>Next page</a>
{/snippet}

{#snippet dialog()}
  {#if asksIn === 'modal'}
    <Modal bind:open={linksOpen} title="Links" onExitComplete={afterExit}>{@render links()}</Modal>
  {:else}
    <Drawer
      bind:open={linksOpen}
      title="Links"
      modal={asksIn === 'drawer'}
      onExitComplete={afterExit}>{@render links()}</Drawer
    >
  {/if}
{/snippet}

<button type="button" popovertarget="navigation-drawer">Menu</button>
<Sidebar id="navigation-drawer" label="Pages" bind:collapsed={sidebarCollapsed}>
  {#snippet navigation()}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div
      onclick={(event) => {
        event.preventDefault();
        navigate();
        sidebarCollapsed = true;
      }}
    >
      <SideNavigation ariaLabel="Primary navigation">
        <SideNavigation.Item href="/next">Reports</SideNavigation.Item>
      </SideNavigation>
    </div>
  {/snippet}
</Sidebar>

<main>
  {#if page === 'one'}
    <section aria-label="First page">
      <Input id="navigation-search" label="Search this page" bind:value={search} />
      <Button label="Refresh" />
      <Button label="Open links" onclick={() => (linksOpen = true)} />
      {#if pageOwned}{@render dialog()}{/if}
    </section>
  {:else}
    <section aria-label="Second page">
      <h2>Second page</h2>
      <Button label="Reload" />
    </section>
  {/if}
</main>

{#if !pageOwned}{@render dialog()}{/if}

<svelte:window onkeydown={openPalette} onpopstate={() => (page = 'one')} />
<CommandPalette bind:open={paletteOpen} label="Commands">
  {#snippet items()}
    <CommandItem
      value="next"
      onSelect={() => {
        navigate();
        paletteOpen = false;
      }}>Go to next page</CommandItem
    >
  {/snippet}
</CommandPalette>
