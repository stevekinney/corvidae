<script lang="ts" module>
  export type { AlertDialogProps } from './alert-dialog.types.ts';
</script>

<script lang="ts">
  import type { AlertDialogProps } from './alert-dialog.types.ts';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import Modal from '@lostgradient/modal/components/modal/modal.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import './alert-dialog.css';

  const descriptionId = $props.id();

  let {
    open = $bindable(false),
    title,
    description,
    acknowledgeLabel = 'OK',
    cancelLabel,
    destructive = false,
    onOpenChange,
    onAcknowledge,
    onCancel,
    triggerRef = null,
    class: className,
  }: AlertDialogProps = $props();

  function setOpen(nextOpen: boolean): void {
    if (open === nextOpen) return;
    open = nextOpen;
    onOpenChange?.(nextOpen);
  }

  function handleAcknowledge() {
    setOpen(false);
    onAcknowledge();
  }

  function handleCancel() {
    setOpen(false);
    onCancel?.();
  }

  // Marked, never `autofocus`: a cross-origin frame blocks that attribute (COR-3353).
  const cancelTakesFocus = $derived(Boolean(destructive && cancelLabel));
</script>

<Modal
  bind:open={() => open, setOpen}
  {title}
  {triggerRef}
  role="alertdialog"
  dismissOnBackdropClick={false}
  dismissOnEscape={false}
  closeButtonVisible={false}
  describedById={descriptionId}
  class={classNames('cinder-alert-dialog', className)}
>
  <p id={descriptionId} class="cinder-alert-dialog__description">{description}</p>

  {#snippet footer()}
    {#if cancelLabel}
      <Button
        variant="secondary"
        data-cinder-initial-focus={cancelTakesFocus ? '' : undefined}
        onclick={handleCancel}
      >
        {cancelLabel}
      </Button>
    {/if}
    <Button
      variant={destructive ? 'danger' : 'primary'}
      data-cinder-initial-focus={cancelTakesFocus ? undefined : ''}
      onclick={handleAcknowledge}
    >
      {acknowledgeLabel}
    </Button>
  {/snippet}
</Modal>
