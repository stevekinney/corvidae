<script lang="ts">
  import { Button, ConfirmDialog, Drawer, Modal, ToolPicker } from '@lostgradient/cinder';

  // What a Modal's or a Drawer's body puts between its children when the page adds no spacing of
  // its own.
  type Shown =
    | 'copy'
    | 'quiet'
    | 'inline'
    | 'long'
    | 'actions'
    | 'confirm'
    | 'tools'
    | 'side'
    | 'sheet'
    | 'beside';
  const kinds: Shown[] = [
    'copy',
    'quiet',
    'inline',
    'long',
    'actions',
    'confirm',
    'tools',
    'side',
    'sheet',
    'beside',
  ];

  let shown = $state<Shown>();
  let chosen = $state<string[]>([]);

  const close = (open: boolean): void => {
    if (!open) shown = undefined;
  };
</script>

{#each kinds as kind (kind)}
  <Button label={`Open ${kind}`} onclick={() => (shown = kind)} />
{/each}

<Modal bind:open={() => shown === 'copy', close} title="Overwrite preset 1?">
  <p data-first>This saves the sound currently playing on the pedal.</p>
  <div data-second>
    <Button label="Cancel" />
    <Button variant="danger" label="Overwrite preset" />
  </div>
</Modal>

<Modal bind:open={() => shown === 'quiet', close} title="Screen contents">
  <div role="status"></div>
  <span class="cinder-sr-only">Only a screen reader hears this.</span>
  <p data-first>The first thing a person sees.</p>
  <div role="alert"></div>
  <p data-second>The second.</p>
</Modal>

<Modal bind:open={() => shown === 'inline', close} title="Delete it?">
  This deletes <strong data-first>order-checker</strong> and <em data-second>its history</em>.
</Modal>

<Modal bind:open={() => shown === 'long', close} title="Release checklist">
  {#each { length: 40 }, index}
    <p>Review section {index + 1}</p>
  {/each}
</Modal>

<Modal bind:open={() => shown === 'actions', close} title="Overwrite preset 1?">
  <p>This saves the sound currently playing on the pedal.</p>
  {#snippet footer()}
    <Button variant="secondary" label="Cancel" />
    <Button variant="danger" label="Overwrite preset" />
  {/snippet}
</Modal>

<ConfirmDialog
  bind:open={() => shown === 'confirm', close}
  title="Delete the agent?"
  description="Its memories go with it."
  confirmLabel="Delete"
  destructive
  onConfirm={() => {}}
>
  {#snippet options()}<p>Its chats stay.</p>{/snippet}
</ConfirmDialog>

<ToolPicker
  bind:open={() => shown === 'tools', close}
  bind:selected={chosen}
  title="Choose tools"
  items={[{ value: 'read', label: 'Read a file', group: 'Files' }]}
/>

{#snippet preset()}
  <div role="status"></div>
  <p data-first>This saves the sound currently playing on the pedal.</p>
  <div role="alert"></div>
  <div data-second>
    <Button label="Cancel" />
    <Button variant="danger" label="Overwrite preset" />
  </div>
{/snippet}

<Drawer bind:open={() => shown === 'side', close} title="Preset 1" children={preset} />
<Drawer
  bind:open={() => shown === 'sheet', close}
  title="Preset 1"
  placement="bottom"
  children={preset}
/>
<Drawer
  bind:open={() => shown === 'beside', close}
  title="Preset 1"
  modal={false}
  children={preset}
/>
