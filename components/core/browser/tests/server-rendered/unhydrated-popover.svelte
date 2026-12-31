<!--
  Popovers for `unhydrated-popover.playwright.ts` (COR-3698). `scenario` picks the page; the server
  render and the hydration take the same one.

  - `pair`: two popovers, one at each end of a row, and a link after them.
  - `anchored`: the same two with `sheetBelow={false}`.
  - `glyph`: a trigger whose words and glyph cover it.
  - `long`: a panel taller than a short screen, one in the middle of the page and one docked.
  - `options`: one that Escape leaves open and one that ignores presses on another element.
  - `modal`: popovers inside a Modal, which only a script opens.
  - `deferred`: a `lazy` popover and one without a `trigger`, which the server leaves out.

  Every popover writes what it reports to `data-reports` on the body.
-->
<script lang="ts">
  import { Button, Modal, Popover } from '@lostgradient/cinder';

  type Scenario = 'pair' | 'anchored' | 'glyph' | 'long' | 'options' | 'modal' | 'deferred';

  let { scenario = 'pair' }: { scenario?: Scenario } = $props();

  let account = $state(false);
  let help = $state(false);
  let glyph = $state(false);
  let long = $state(false);
  let kept = $state(false);
  let ignoring = $state(false);
  let lazy = $state(false);
  let shown = $state(false);
  let elsewhere = $state<HTMLElement | null>(null);
  let anchor = $state<HTMLElement | null>(null);
  let pointed = $state(false);

  const ROWS = Array.from({ length: 20 }, (_, index) => index + 1);

  function report(name: string, open: boolean): void {
    document.body.dataset['reports'] = `${document.body.dataset['reports'] ?? ''}${name}:${open} `;
  }
</script>

{#snippet pair(sheetBelow: string | false)}
  <div style="display: flex; justify-content: space-between; align-items: flex-start">
    <Popover
      bind:open={account}
      label="Account settings"
      arrowVisible
      {sheetBelow}
      onOpenChange={(open) => report('account', open)}
    >
      {#snippet trigger(attributes)}
        <Button {...attributes} label="Account" onclick={() => (account = !account)} />
      {/snippet}
      <p style="margin: 0">Edit your profile or sign out.</p>
      <button type="button">Edit profile</button>
      <button type="button">Sign out</button>
    </Popover>
    <Popover
      bind:open={help}
      label="Help"
      placement="bottom-end"
      focusManagement="preserve"
      {sheetBelow}
      onOpenChange={(open) => report('help', open)}
    >
      {#snippet trigger(attributes)}
        <Button {...attributes} label="Help" onclick={() => (help = !help)} />
      {/snippet}
      <p style="margin: 0">Where to read more.</p>
      <label>Search <input type="search" /></label>
      <button type="button">Read the guide</button>
    </Popover>
  </div>
{/snippet}

{#if scenario === 'pair' || scenario === 'anchored'}
  <h1 style="margin: 0">Project</h1>
  {@render pair(scenario === 'anchored' ? false : '640px')}
  <a href="#after" style="position: fixed; inset-block-start: 45%; inset-inline-start: 45%">
    After the popovers
  </a>
{:else if scenario === 'glyph'}
  <h1 style="margin: 0">Project</h1>
  <Popover bind:open={glyph} label="Filters">
    {#snippet trigger(attributes)}
      <Button {...attributes} onclick={() => (glyph = !glyph)}>
        <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 6h18M6 12h12M10 18h4" stroke="currentColor" />
        </svg>
        <span>Filters</span>
      </Button>
    {/snippet}
    <button type="button">Newest first</button>
    <button type="button">Oldest first</button>
  </Popover>
{:else if scenario === 'long'}
  <div style="position: fixed; top: 1rem; left: 1rem">
    <Popover bind:open={long} label="Every row" onOpenChange={(open) => report('long', open)}>
      {#snippet trigger(attributes)}
        <Button {...attributes} label="Rows" onclick={() => (long = !long)} />
      {/snippet}
      {#each ROWS as row (row)}
        <div><button type="button">Row {row}</button></div>
      {/each}
    </Popover>
  </div>
{:else if scenario === 'options'}
  <Popover
    bind:open={kept}
    label="Kept"
    closeOnEscape={false}
    sheetBelow={false}
    onOpenChange={(open) => report('kept', open)}
  >
    {#snippet trigger(attributes)}
      <Button {...attributes} label="Kept" onclick={() => (kept = !kept)} />
    {/snippet}
    <button type="button">Inside kept</button>
  </Popover>
  <div style="block-size: 10rem"></div>
  <button type="button" bind:this={elsewhere} onclick={() => (ignoring = true)}>Elsewhere</button>
  <Popover
    bind:open={ignoring}
    label="Ignoring"
    sheetBelow={false}
    outsideClickIgnoreRefs={[() => elsewhere]}
  >
    {#snippet trigger(attributes)}
      <Button {...attributes} label="Ignoring" onclick={() => (ignoring = !ignoring)} />
    {/snippet}
    <button type="button">Inside ignoring</button>
  </Popover>
{:else if scenario === 'modal'}
  <Button label="Open dialog" onclick={() => (shown = true)} />
  <Modal open={shown} onOpenChange={(next) => (shown = next)} title="Settings">
    {@render pair('640px')}
    <div style="block-size: 12rem"></div>
  </Modal>
{:else}
  <Popover bind:open={lazy} lazy label="Deferred">
    {#snippet trigger(attributes)}
      <Button {...attributes} label="Deferred" onclick={() => (lazy = !lazy)} />
    {/snippet}
    <p>Drawn only while open.</p>
  </Popover>
  <button type="button" bind:this={anchor} onclick={() => (pointed = !pointed)}>Pointed at</button>
  <Popover bind:open={pointed} triggerRef={anchor} label="Pointed">
    <p>Anchored by reference.</p>
  </Popover>
{/if}
