<script lang="ts" module>
  export type { DropZoneProps } from './drop-zone.types.ts';

  /** An element that takes typed text, where a paste means text and not an attachment. */
  const EDITABLE_SELECTOR = 'input, textarea, [contenteditable]:not([contenteditable="false"])';

  function isEditable(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest(EDITABLE_SELECTOR) !== null;
  }
</script>

<script lang="ts">
  import { on } from 'svelte/events';

  import { classNames } from '../../utilities/class-names.ts';
  import { acceptsFile, dataTransferHasFiles } from '../file-upload/file-upload-utilities.ts';
  import type { DropZoneProps } from './drop-zone.types.ts';

  let {
    onFiles,
    accept,
    label = 'Drop files to upload',
    paste = false,
    class: customClassName,
    ...rest
  }: DropZoneProps = $props();

  // Entering a child fires `dragenter` before leaving its parent, so the drag is over the window
  // until as many `dragleave`s as `dragenter`s have fired.
  let dragDepth = $state(0);
  const active = $derived(dragDepth > 0);

  /** Hands over the files `accept` allows, and reports whether there were any. */
  function deliver(files: FileList | null | undefined): boolean {
    const accepted = Array.from(files ?? []).filter((file) => acceptsFile(file, accept));
    if (accepted.length === 0) return false;
    onFiles(accepted);
    return true;
  }

  function handleDragEnter(event: DragEvent) {
    if (!dataTransferHasFiles(event.dataTransfer)) return;
    dragDepth += 1;
  }

  function handleDragLeave(event: DragEvent) {
    // A cancelled drag can deliver a `dragleave` with no `dataTransfer`; it must still count, or
    // the overlay stays open. Only a drag that is known not to carry files is ignored.
    if (event.dataTransfer && !dataTransferHasFiles(event.dataTransfer)) return;
    dragDepth = Math.max(0, dragDepth - 1);
  }

  function handleDragOver(event: DragEvent) {
    if (!dataTransferHasFiles(event.dataTransfer)) return;
    // Cancelling `dragover` is what lets the window take the drop.
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  }

  function handleDrop(event: DragEvent) {
    dragDepth = 0;
    if (!dataTransferHasFiles(event.dataTransfer)) return;
    // A drop target nested in the page, such as a FileUpload, has already taken it.
    if (event.defaultPrevented) return;
    // Without this the browser opens the file in place of the page.
    event.preventDefault();
    deliver(event.dataTransfer?.files);
  }

  function handleDragEnd() {
    dragDepth = 0;
  }

  function handlePaste(event: ClipboardEvent) {
    if (isEditable(event.target) || isEditable(document.activeElement)) return;
    if (deliver(event.clipboardData?.files)) event.preventDefault();
  }

  $effect(() => {
    const removers = [
      on(window, 'dragenter', handleDragEnter),
      on(window, 'dragleave', handleDragLeave),
      on(window, 'dragover', handleDragOver),
      on(window, 'drop', handleDrop),
      on(window, 'dragend', handleDragEnd),
    ];
    return () => {
      for (const remove of removers) remove();
    };
  });

  $effect(() => {
    if (!paste) return;
    return on(window, 'paste', handlePaste);
  });
</script>

<div
  {...rest}
  class={classNames('cinder-drop-zone', customClassName)}
  data-cinder-active={active ? '' : undefined}
  aria-hidden="true"
>
  <p class="cinder-drop-zone__label">{label}</p>
</div>
