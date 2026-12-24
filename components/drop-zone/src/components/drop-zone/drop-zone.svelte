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

  import {
    captureDroppedSources,
    walkDroppedSources,
    type DroppedSource,
  } from '@lostgradient/foundation/_internal/dropped-entries.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import { useAnnouncer } from '@lostgradient/foundation/utilities/use-announcer.svelte.ts';
  import {
    acceptsFile,
    dataTransferHasFiles,
  } from '@lostgradient/file-upload/components/file-upload/file-upload-utilities.ts';
  import type {
    FileWithPath,
    RejectedFile,
  } from '@lostgradient/file-upload/components/file-upload/file-upload.types.ts';
  import type { DropZoneProps } from './drop-zone.types.ts';
  import './drop-zone.css';

  let {
    onFilesAccepted,
    onFilesWithPaths,
    onReject,
    foldersAllowed = false,
    accept,
    label = 'Drop files to add them',
    paste = false,
    disabled = false,
    class: customClassName,
    ...rest
  }: DropZoneProps = $props();

  // Entering a child fires `dragenter` before leaving its parent, so the drag is over the window
  // until as many `dragleave`s as `dragenter`s have fired.
  let dragDepth = $state(0);
  const active = $derived(dragDepth > 0);
  const announcer = useAnnouncer({ clearDelay: 5000 });

  // Raised by each drop and by the listeners coming off: a folder read that started under an
  // earlier number stops, and calls nothing.
  let readGeneration = 0;
  let reading = $state(false);

  /** Sorts what one drop or paste brought into what `accept` allows and what is refused. */
  function createSelection() {
    const accepted: FileWithPath[] = [];
    const rejected: RejectedFile[] = [];
    return {
      add(file: File, path: string) {
        if (acceptsFile(file, accept)) accepted.push({ file, path });
        else {
          rejected.push({
            file,
            path,
            reason: 'wrong-type',
            message: `${path} is not an accepted file type`,
          });
        }
      },
      refuse(reason: 'folder' | 'unreadable', path: string) {
        const why =
          reason === 'folder' ? 'is a folder; folders are not accepted' : 'could not be read';
        rejected.push({ path, reason, message: `${path} ${why}` });
      },
      /**
       * Hands over what was allowed and reports what was refused, then says whether any file was
       * allowed. No callback is called with an empty list.
       */
      deliver(): boolean {
        if (accepted.length > 0) {
          onFilesAccepted(accepted.map((item) => item.file));
          onFilesWithPaths?.(accepted);
        }
        if (rejected.length > 0) onReject?.(rejected);
        return accepted.length > 0;
      },
    };
  }

  function cancelReading() {
    readGeneration += 1;
    reading = false;
  }

  /** Reads dropped folders, then delivers once, unless something replaced this drop meanwhile. */
  async function readFolders(sources: DroppedSource[]) {
    const generation = readGeneration;
    const selection = createSelection();
    reading = true;
    announcer.announce('Reading folder…');
    await walkDroppedSources(sources, ({ file, path }) => {
      if (generation !== readGeneration) return false;
      if (file) selection.add(file, path);
      else selection.refuse('unreadable', path);
      return true;
    });
    if (generation !== readGeneration) return;
    reading = false;
    selection.deliver();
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
    const sources = captureDroppedSources(event.dataTransfer);
    if (sources.length === 0) return;
    cancelReading();
    const carriesFolder = sources.some((source) => source.directory);
    if (foldersAllowed && carriesFolder) {
      void readFolders(sources);
      return;
    }
    if (carriesFolder && !onReject) {
      devWarn(
        '[cinder/DropZone] A folder was dropped and ignored. Set `foldersAllowed` to read it, or `onReject` to tell the person.',
      );
    }
    const selection = createSelection();
    for (const source of sources) {
      if (source.directory) selection.refuse('folder', source.path);
      else selection.add(source.file, source.path);
    }
    selection.deliver();
  }

  function handleDragEnd() {
    dragDepth = 0;
  }

  function handlePaste(event: ClipboardEvent) {
    if (isEditable(event.target) || isEditable(document.activeElement)) return;
    const selection = createSelection();
    for (const file of Array.from(event.clipboardData?.files ?? [])) selection.add(file, file.name);
    if (selection.deliver()) event.preventDefault();
  }

  // A disabled zone attaches nothing. Turning it off mid-drag runs this cleanup, which also closes
  // an overlay the drag had opened, because no `dragleave` or `drop` will reach it now.
  $effect(() => {
    if (disabled) return;
    const removers = [
      on(window, 'dragenter', handleDragEnter),
      on(window, 'dragleave', handleDragLeave),
      on(window, 'dragover', handleDragOver),
      on(window, 'drop', handleDrop),
      on(window, 'dragend', handleDragEnd),
    ];
    return () => {
      for (const remove of removers) remove();
      dragDepth = 0;
      cancelReading();
    };
  });

  $effect(() => {
    if (!paste || disabled) return;
    return on(window, 'paste', handlePaste);
  });
</script>

<div
  {...rest}
  class={classNames('cinder-drop-zone', customClassName)}
  data-cinder-active={active || reading ? '' : undefined}
  aria-busy={reading || undefined}
  aria-hidden="true"
>
  <p class="cinder-drop-zone__label">{reading && !active ? 'Reading folder…' : label}</p>
</div>
<!-- Outside the overlay, which is hidden from assistive technology. -->
<div class="cinder-sr-only" aria-live="polite" aria-atomic="true">{announcer.message}</div>
