<script lang="ts">
  import { Button, Checkbox, Combobox, Drawer, Select } from '@lostgradient/cinder';
  import type { DrawerPlacement, DrawerSize } from '@lostgradient/cinder';

  let open = $state(false);
  let triggerRef: HTMLElement | null = $state(null);
  let placement = $state<DrawerPlacement>('right');
  let size = $state<DrawerSize>('md');
  let useTriggerRef = $state(true);
  const showCombobox = new URLSearchParams(globalThis.location.search).has('comboboxInside');
  let comboboxDrawerOpen = $state(false);
  const attributes = [
    { value: 'duration', label: 'Duration' },
    { value: 'namespace', label: 'Namespace' },
    { value: 'status', label: 'Status' },
    { value: 'task-queue', label: 'Task queue' },
    { value: 'workflow-id', label: 'Workflow ID' },
    { value: 'workflow-type', label: 'Workflow type' },
  ];

  const placementOptions: { value: DrawerPlacement; label: string }[] = [
    { value: 'right', label: 'right' },
    { value: 'left', label: 'left' },
    { value: 'bottom', label: 'bottom' },
  ];
  const sizeOptions: { value: DrawerSize; label: string }[] = [
    { value: 'sm', label: 'sm' },
    { value: 'md', label: 'md' },
    { value: 'lg', label: 'lg' },
    { value: 'xl', label: 'xl' },
  ];
</script>

<div class="example-frame gap-4">
  <div class="example-layout gap-4">
    <Select id="placement" bind:value={placement} options={placementOptions} label="Placement" />
    <Select id="size" bind:value={size} options={sizeOptions} label="Size" />
    <Checkbox id="use-trigger-ref" bind:checked={useTriggerRef} label="Use triggerRef" />
  </div>

  <Button
    label="Open drawer"
    onclick={(event) => {
      triggerRef = useTriggerRef ? event.currentTarget : null;
      open = true;
    }}
  />
</div>

<Drawer
  bind:open
  {placement}
  {size}
  title="Drawer panel"
  triggerRef={useTriggerRef ? triggerRef : null}
>
  <p>This is the drawer body. You can put any content here.</p>
  <p>Current settings: placement={placement}, size={size}.</p>

  {#snippet footer()}
    <div class="footer-div gap-2">
      <Button variant="secondary" label="Cancel" onclick={() => (open = false)} />
      <Button label="Confirm" onclick={() => (open = false)} />
    </div>
  {/snippet}
</Drawer>

{#if showCombobox}
  <Button label="Open filter drawer" onclick={() => (comboboxDrawerOpen = true)} />
  <Drawer
    id="combobox-drawer"
    bind:open={comboboxDrawerOpen}
    placement="bottom"
    title="Filter executions"
  >
    <Combobox id="drawer-attribute" label="Attribute" options={attributes} sheetBelow={false} />
  </Drawer>
{/if}

<style>
  .example-frame {
    display: flex;
    flex-direction: column;
    max-width: 32rem;
  }

  .example-layout {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
  }

  .footer-div {
    display: flex;
  }
</style>
