<script lang="ts">
  import {
    Button,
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

  function remove() {
    rows = rows.filter((row) => row !== deleting);
    deleteOpen = false;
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

<section aria-label="Rows">
  <ul data-testid="rows">
    {#each rows as row (row)}
      <li>
        {row}
        <Button
          label={`Delete ${row}`}
          variant="danger"
          onclick={() => {
            deleting = row;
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

<Modal bind:open={deleteOpen} title="Delete row">
  <Button label="Confirm delete" variant="danger" onclick={remove} />
</Modal>
