<script lang="ts">
  import { Button, Drawer, Modal } from '@lostgradient/cinder';

  // COR-3598: one Drawer and one Modal, opened with or without their rules, over a body that
  // scrolls or one that fits.
  type Kind = 'bottom' | 'side' | 'beside' | 'modal';
  const kinds: Kind[] = ['bottom', 'side', 'beside', 'modal'];

  let shown = $state<Kind>();
  let divided = $state(true);
  let long = $state(true);

  function show(kind: Kind, rules: boolean, scrolls: boolean): void {
    divided = rules;
    long = scrolls;
    shown = kind;
  }

  const close = (open: boolean): void => {
    if (!open) shown = undefined;
  };
</script>

{#snippet rows()}
  {#each { length: long ? 40 : 1 }, index}
    <p>Filter option {index + 1}: open late, dogs welcome and a patio.</p>
  {/each}
{/snippet}

{#snippet actions()}
  <Button variant="secondary" label="Reset" />
  <Button label="Show places" />
{/snippet}

<div class="example-frame">
  {#each kinds as kind (kind)}
    <Button label="Open {kind}" onclick={() => show(kind, true, true)} />
    <Button label="Open {kind} undivided" onclick={() => show(kind, false, true)} />
    <Button label="Open {kind} undivided short" onclick={() => show(kind, false, false)} />
  {/each}
</div>

<Drawer
  open={shown !== undefined && shown !== 'modal'}
  onOpenChange={close}
  title="Filters"
  placement={shown === 'bottom' ? 'bottom' : 'right'}
  detents={shown === 'bottom' ? ['large'] : []}
  modal={shown !== 'beside'}
  {divided}
  children={rows}
  footer={actions}
/>

<Modal
  open={shown === 'modal'}
  onOpenChange={close}
  title="Filters"
  {divided}
  children={rows}
  footer={actions}
/>

<style>
  .example-frame {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-2);
  }
</style>
