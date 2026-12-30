<script lang="ts">
  import { tick } from 'svelte';
  import {
    Button,
    CommandItem,
    CommandPalette,
    ConfirmDialog,
    Drawer,
    Dropdown,
    Input,
    Modal,
    Popover,
    trackInputModality,
  } from '@lostgradient/cinder';

  // As an application does once, so focus the page moves shows its ring only after the keyboard.
  $effect(() => trackInputModality());

  // COR-3639: one Escape closes one layer. `host` is the dialog around the layers, and `focus` is
  // the Popover's focusManagement.
  const query = new URLSearchParams(globalThis.location.search);
  const host = query.get('host') ?? 'modal';
  const focusManagement = query.get('focus') === 'panel' ? 'panel' : 'preserve';

  let hostOpen = $state(false);
  let popoverOpen = $state(false);
  let innerOpen = $state(false);
  let innerPopoverOpen = $state(false);
  let typed = $state('');

  // COR-3639: a dialog whose opening button is gone when it closes.
  let rows = $state(['Alpha', 'Beta', 'Gamma']);
  let deleting = $state<string>();
  let deleteOpen = $state(false);

  // `?dialog=drawer`, `drawer-nonmodal` or `confirm` asks in that instead, and `&mounted` mounts
  // the dialog only as it opens. A row can also go while the dialog is open, in the press that
  // opens it, or stay with its button disabled.
  const asksIn = query.get('dialog') ?? 'modal';
  const mounted = query.has('mounted');
  let opener = $state<HTMLElement | null>(null);
  let disabledRow = $state<string>();
  let againOpen = $state(false);

  function removeRow() {
    rows = rows.filter((row) => row !== deleting);
  }

  // `?page-focus=tick` or `frame`: once the dialog has closed, the page names its own heading, and
  // only if focus was dropped. `query`: confirming changes the query and hash of the same page, and
  // focus goes to the body, as a router does.
  const pageFocus = query.get('page-focus');
  let heading = $state<HTMLElement>();
  function nameFocus() {
    const choose = () => {
      if (document.activeElement === document.body) heading?.focus();
    };
    if (pageFocus === 'tick') void tick().then(choose);
    else if (pageFocus === 'frame') requestAnimationFrame(choose);
  }

  function focusBody() {
    document.body.tabIndex = -1;
    document.body.focus({ preventScroll: true });
    document.body.removeAttribute('tabindex');
  }

  function remove() {
    removeRow();
    deleteOpen = false;
    if (pageFocus === 'query') {
      history.pushState({}, '', `${location.pathname}${location.search}&selected=1#row`);
      void tick().then(focusBody);
    }
    // A dialog unmounted as it closes reports no exit.
    if (mounted) nameFocus();
  }

  // A command palette opened by its shortcut, with no control of its own.
  let paletteOpen = $state(false);
  function openPalette(event: KeyboardEvent) {
    if (!event.ctrlKey || event.key !== 'k') return;
    event.preventDefault();
    paletteOpen = true;
  }

  // Two dialogs that close together, with both openers gone.
  function removeAndCloseBoth() {
    remove();
    againOpen = false;
  }
</script>

{#snippet layers()}
  <Popover bind:open={popoverOpen} label="Details" {focusManagement}>
    {#snippet trigger()}
      <Button label="Open popover" onclick={() => (popoverOpen = !popoverOpen)} />
    {/snippet}
    <Input id="layer-note" label="Note" bind:value={typed} />
    <Dropdown id="popover-menu">
      <Dropdown.Trigger>Menu in popover</Dropdown.Trigger>
      <Dropdown.Menu>
        <Dropdown.Item>Copy link</Dropdown.Item>
      </Dropdown.Menu>
    </Dropdown>
  </Popover>

  <Dropdown id="host-menu">
    <Dropdown.Trigger>Menu in dialog</Dropdown.Trigger>
    <Dropdown.Menu>
      <Dropdown.Item>Duplicate</Dropdown.Item>
    </Dropdown.Menu>
  </Dropdown>

  <Button label="Open inner dialog" onclick={() => (innerOpen = true)} />
  <Modal bind:open={innerOpen} title="Inner dialog">
    <Popover bind:open={innerPopoverOpen} label="Inner details" {focusManagement}>
      {#snippet trigger()}
        <Button label="Open inner popover" onclick={() => (innerPopoverOpen = !innerPopoverOpen)} />
      {/snippet}
      <p>Inner popover content.</p>
    </Popover>
  </Modal>
{/snippet}

<Button label="Open host" onclick={() => (hostOpen = true)} />

{#if host === 'modal'}
  <Modal bind:open={hostOpen} title="Host dialog">{@render layers()}</Modal>
{:else}
  <Drawer bind:open={hostOpen} title="Host dialog" modal={host === 'drawer'}>
    {@render layers()}
  </Drawer>
{/if}

<!-- `main` is the last resort for focus, so a nearer place has to win over it. -->
<main>
  <section aria-label="Rows">
    {#if pageFocus}<h2 tabindex="-1" bind:this={heading}>Rows</h2>{/if}
    <ul data-testid="rows">
      {#each rows as row (row)}
        <li>
          {row}
          <Button
            label={`Delete ${row}`}
            variant="danger"
            disabled={row === disabledRow}
            onclick={(event: MouseEvent) => {
              opener = event.currentTarget as HTMLElement;
              deleting = row;
              deleteOpen = true;
            }}
          />
          <Button
            label={`Archive ${row}`}
            onclick={() => {
              deleting = row;
              removeRow();
              deleteOpen = true;
            }}
          />
        </li>
      {/each}
    </ul>
    <!-- A menu item that opens a dialog, and is put away with its menu before the dialog closes. -->
    <Dropdown id="rows-menu">
      <Dropdown.Trigger>Row actions</Dropdown.Trigger>
      <Dropdown.Menu>
        <Dropdown.Item onclick={() => (deleteOpen = true)}>Review rows</Dropdown.Item>
      </Dropdown.Menu>
    </Dropdown>
  </section>
</main>

{#snippet question()}
  <Button label="Confirm delete" variant="danger" onclick={remove} />
  <Button label="Keep" onclick={() => (deleteOpen = false)} />
  <Button label="Remove row" onclick={removeRow} />
  <Button label="Disable row" onclick={() => (disabledRow = deleting)} />
  {#if rows.includes(deleting ?? '')}
    <Button label="Ask again" onclick={() => (againOpen = true)} />
  {/if}
  <Modal bind:open={againOpen} title="Sure">
    <Button label="Remove and close both" variant="danger" onclick={removeAndCloseBoth} />
  </Modal>
{/snippet}

{#snippet ask()}
  {@const triggerRef = mounted ? opener : null}
  {#if asksIn === 'confirm'}
    <ConfirmDialog
      bind:open={deleteOpen}
      title="Delete row"
      confirmLabel="Confirm delete"
      cancelLabel="Keep"
      onConfirm={remove}
      {triggerRef}
      onExitComplete={nameFocus}
    />
  {:else if asksIn === 'modal'}
    <Modal bind:open={deleteOpen} title="Delete row" {triggerRef} onExitComplete={nameFocus}
      >{@render question()}</Modal
    >
  {:else}
    <Drawer
      bind:open={deleteOpen}
      title="Delete row"
      modal={asksIn === 'drawer'}
      {triggerRef}
      onExitComplete={nameFocus}>{@render question()}</Drawer
    >
  {/if}
{/snippet}

{#if !mounted || deleteOpen}{@render ask()}{/if}

<svelte:window onkeydown={openPalette} />
<CommandPalette bind:open={paletteOpen} label="Commands">
  {#snippet items()}
    <CommandItem value="go" onSelect={() => {}}>Go home</CommandItem>
  {/snippet}
</CommandPalette>
