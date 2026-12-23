<script lang="ts" module>
  export type {
    FileUploadEntry,
    FileUploadProps,
    FileUploadRejection,
    FileUploadRejectionReason,
    FileUploadStatus,
    FileUploadVariant,
    RejectedFile,
  } from './file-upload.types.ts';
</script>

<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import { on } from 'svelte/events';

  import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';
  import UploadIcon from '@lucide/svelte/icons/upload';

  import { resolveFieldControl } from '@lostgradient/foundation/_internal/field-control.ts';
  import { getFormFieldContext } from '@lostgradient/foundation/_internal/form-field-context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import { formatBytes } from '@lostgradient/foundation/utilities/format-bytes.ts';
  import { useAnnouncer } from '@lostgradient/foundation/utilities/use-announcer.svelte.ts';
  import Alert from '@lostgradient/alert/components/alert/alert.svelte';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import FileUploadList from './file-upload-list.svelte';
  import {
    acceptsFile,
    constrainFileUploadEntries,
    dataTransferHasFiles,
    fileUploadLimit,
    formatAcceptDescription,
    keepSizesTogether,
    installFilePickerReturnFallback,
    installFileUploadSurfaceActivation,
    synchronizeNativeFileInput,
  } from './file-upload-utilities.ts';
  import type { FileUploadEntry, FileUploadProps, RejectedFile } from './file-upload.types.ts';
  import './file-upload.css';

  let {
    id,
    accept,
    multiple = false,
    maxSize,
    maxFiles,
    disabled,
    required,
    name,
    class: className,
    variant = 'dropzone',
    summary,
    rejectionMessage,
    cancelLabel = 'Cancel upload',
    title = 'Drop files here',
    description,
    draggingLabel = 'Drop to add',
    browseLabel = 'Browse files',
    borderBeamVisible = true,
    files,
    idle,
    dragActive,
    fileList,
    onFilesAccepted,
    onFilesChange,
    onReject,
    onFileRetry,
    onFileCancel,
    oncancel,
    'aria-label': consumerLabel,
    'aria-labelledby': consumerLabelledBy,
    'aria-describedby': consumerDescribedBy,
    'aria-invalid': consumerInvalid,
    ...rest
  }: FileUploadProps = $props();

  const context = getFormFieldContext();
  const announcer = useAnnouncer({ clearDelay: 5000 });

  const generatedId = $props.id();
  const field = $derived(
    resolveFieldControl({
      ...(id !== undefined ? { id } : {}),
      generatedId,
      context,
      localIdNamespace: 'file-upload',
      hasDescription: idle === undefined,
      hasError: false,
      consumerDescribedBy,
      consumerInvalid,
      disabled: disabled ?? undefined,
      required: required ?? undefined,
    }),
  );
  const resolvedId = $derived(field.id);
  const dropzoneLabelledBy = $derived(context?.labelId);
  const dropzoneLabel = $derived(dropzoneLabelledBy === undefined ? 'File upload' : undefined);
  // The native picker is visually hidden but remains keyboard reachable. Name it from the same
  // visible browse text as its trigger unless a FormField or consumer already supplies a label.
  const inputLabelledBy = $derived(consumerLabelledBy ?? context?.labelId);
  const inputLabel = $derived(
    inputLabelledBy === undefined ? (consumerLabel ?? browseLabel) : undefined,
  );

  let inputElement = $state<HTMLInputElement | null>(null);
  let dropzoneElement = $state<HTMLDivElement | null>(null);
  let dragDepth = $state(0);
  let internalEntries = $state<FileUploadEntry[]>([]);
  let internalEntryCounter = $state(0);
  let cancelPickerReturnFallback = () => {};
  let pendingRemovalAnnouncement = $state<{ id: string; name: string }>();

  onDestroy(() => cancelPickerReturnFallback());
  const isDragActive = $derived(dragDepth > 0);
  const renderedEntries = $derived(files ?? internalEntries);
  const resolvedDescription = $derived(
    keepSizesTogether(description ?? formatAcceptDescription(accept)),
  );
  // The compact and button variants say a local rejection as an alert of its own, so those entries
  // leave the rows. The default dropzone keeps them as rows that name the file.
  const alertsForRejections = $derived(variant !== 'dropzone');
  const isRejection = (entry: FileUploadEntry) =>
    entry.status === 'error' && entry.rejectionReason !== undefined;
  const rejections = $derived(alertsForRejections ? renderedEntries.filter(isRejection) : []);
  const listedEntries = $derived(
    alertsForRejections ? renderedEntries.filter((entry) => !isRejection(entry)) : renderedEntries,
  );

  function focusBrowseButton() {
    dropzoneElement
      ?.querySelector<HTMLButtonElement>('.cinder-file-upload__button, .cinder-file-upload__browse')
      ?.focus();
  }

  $effect(() => {
    const pending = pendingRemovalAnnouncement;
    if (!pending) return;
    if (files === undefined) {
      pendingRemovalAnnouncement = undefined;
    } else if (!files.some((entry) => entry.id === pending.id)) {
      announcer.announce(`${pending.name} removed`);
      pendingRemovalAnnouncement = undefined;
    }
  });

  function synchronizeNativeInputFiles(entries: FileUploadEntry[] = renderedEntries) {
    synchronizeNativeFileInput(inputElement, entries, multiple, maxFiles);
  }

  $effect(() => {
    synchronizeNativeInputFiles();
  });

  $effect(() => {
    if (files !== undefined) return;
    const nextEntries = constrainFileUploadEntries(
      internalEntries,
      fileUploadLimit(multiple, maxFiles),
    );
    if (nextEntries.length === internalEntries.length) return;
    if (files === undefined) internalEntries = nextEntries;
    synchronizeNativeInputFiles(nextEntries);
    onFilesChange?.(nextEntries);
  });

  $effect(() => {
    const ownerDocument = inputElement?.ownerDocument;
    if (!ownerDocument) return;
    let associatedForm: HTMLFormElement | null = null;
    let removeResetListener: (() => void) | undefined;
    function handleFormReset(event: Event) {
      queueMicrotask(async () => {
        if (event.defaultPrevented) return;
        await tick();
        const currentFiles = files;
        if (currentFiles !== undefined) {
          synchronizeNativeInputFiles(currentFiles);
          return;
        }
        internalEntries = [];
        synchronizeNativeInputFiles([]);
        onFilesChange?.([]);
      });
    }
    function bindAssociatedForm() {
      const nextForm = inputElement?.form ?? null;
      if (nextForm === associatedForm) return;
      removeResetListener?.();
      associatedForm = nextForm;
      removeResetListener = nextForm ? on(nextForm, 'reset', handleFormReset) : undefined;
    }
    bindAssociatedForm();
    const observer = new MutationObserver(bindAssociatedForm);
    observer.observe(ownerDocument.documentElement, {
      attributes: true,
      attributeFilter: ['form', 'id'],
      childList: true,
      subtree: true,
    });
    return () => {
      observer.disconnect();
      removeResetListener?.();
    };
  });

  $effect(() => {
    if (context && id && context.controlId !== id) {
      devWarn(
        `[cinder/FileUpload] id mismatch: FileUpload id="${id}" but wrapping FormField expects controlId="${context.controlId}". Set the same id on both.`,
      );
    }
  });

  function nextEntryId(status: FileUploadEntry['status']): string {
    internalEntryCounter += 1;
    return `${resolvedId}-entry-${internalEntryCounter}-${status}`;
  }

  function validateFiles(sourceFiles: File[]): { accepted: File[]; rejected: RejectedFile[] } {
    const accepted: File[] = [];
    const rejected: RejectedFile[] = [];

    for (const file of sourceFiles) {
      if (maxSize !== undefined && file.size > maxSize) {
        rejected.push({
          file,
          reason: 'too-large',
          message:
            rejectionMessage?.({ file, reason: 'too-large', maxSize }) ??
            `${file.name} is ${formatBytes(file.size)}; maximum is ${formatBytes(maxSize)}`,
        });
        continue;
      }

      if (!acceptsFile(file, accept)) {
        rejected.push({
          file,
          reason: 'wrong-type',
          message:
            rejectionMessage?.({ file, reason: 'wrong-type' }) ??
            `${file.name} is not an accepted file type`,
        });
        continue;
      }

      accepted.push(file);
    }

    const acceptedFileLimit = fileUploadLimit(multiple, maxFiles);
    const existingAcceptedCount =
      multiple && acceptedFileLimit !== undefined
        ? renderedEntries.filter((entry) => entry.rejectionReason === undefined).length
        : 0;
    const remainingFileLimit =
      acceptedFileLimit === undefined
        ? undefined
        : Math.max(0, acceptedFileLimit - existingAcceptedCount);
    if (remainingFileLimit !== undefined && accepted.length > remainingFileLimit) {
      const extras = accepted.splice(remainingFileLimit);
      for (const file of extras) {
        rejected.push({
          file,
          reason: 'too-many',
          message:
            rejectionMessage?.({
              file,
              reason: 'too-many',
              ...(acceptedFileLimit === undefined ? {} : { maxFiles: acceptedFileLimit }),
            }) ??
            `${acceptedFileLimit === 1 ? 'Only one file is' : `Only ${acceptedFileLimit} files are`} allowed; ${file.name} was ignored`,
        });
      }
    }

    return { accepted, rejected };
  }

  function createEntries(accepted: File[], rejected: RejectedFile[]): FileUploadEntry[] {
    return [
      ...accepted.map((file) => ({
        id: nextEntryId('pending'),
        file,
        status: 'pending' as const,
      })),
      ...rejected.map((entry) => ({
        id: nextEntryId('error'),
        file: entry.file,
        status: 'error' as const,
        error: entry.message,
        rejectionReason: entry.reason,
      })),
    ];
  }

  function announceResult(accepted: File[], rejected: RejectedFile[]) {
    if (accepted.length === 0 && rejected.length === 0) return;
    if (accepted.length === 0 && alertsForRejections) return;
    if (accepted.length > 0 && rejected.length === 0) {
      announcer.announce(`${accepted.length} file${accepted.length === 1 ? '' : 's'} accepted`);
      return;
    }
    if (accepted.length === 0 && rejected.length === 1) {
      // An alert announces itself when it appears, so saying it here too would read it twice.
      if (!alertsForRejections) announcer.announce(rejected[0]!.message);
      return;
    }
    announcer.announce(
      `${accepted.length} file${accepted.length === 1 ? '' : 's'} accepted, ${rejected.length} rejected`,
    );
  }

  function processFiles(sourceFiles: File[]) {
    const { accepted, rejected } = validateFiles(sourceFiles);
    const entries = createEntries(accepted, rejected);
    // An alert says what the last attempt did not add, so the next attempt clears it.
    const kept = renderedEntries.filter((entry) => !alertsForRejections || !isRejection(entry));
    const nextEntries = multiple ? [...kept, ...entries] : entries;
    if (files === undefined) internalEntries = nextEntries;
    synchronizeNativeInputFiles(files !== undefined && accepted.length === 0 ? files : nextEntries);
    if (accepted.length > 0) onFilesAccepted?.(accepted);
    onFilesChange?.(nextEntries);
    if (rejected.length > 0) onReject?.(rejected);
    announceResult(accepted, rejected);
    if (files !== undefined) queueMicrotask(() => synchronizeNativeInputFiles());
  }

  function handleInputChange() {
    cancelPickerReturnFallback();
    if (field.disabled || !inputElement?.files) return;
    processFiles(Array.from(inputElement.files));
  }

  function handleDragEnter(event: DragEvent) {
    if (field.disabled || !dataTransferHasFiles(event.dataTransfer)) return;
    dragDepth += 1;
  }

  function handleDragLeave(event: DragEvent) {
    // Deliberately asymmetric with handleDragEnter's guard: a `null`
    // dataTransfer here still decrements. A canceled drag (Escape, or a drop
    // outside the window) can deliver a 'dragleave' with an inaccessible
    // dataTransfer, and treating that the same as "not a file drag" (like
    // dragenter does) leaves dragDepth stuck above zero and the drag-active
    // overlay stuck open — see the "clear drag state after cancelled upload"
    // fix and its dedicated regression test. Only a present-but-non-Files
    // dataTransfer (e.g. a text drag) is ignored here.
    if (event.dataTransfer && !dataTransferHasFiles(event.dataTransfer)) return;
    dragDepth = Math.max(0, dragDepth - 1);
  }

  function handleDragOver(event: DragEvent) {
    if (!dataTransferHasFiles(event.dataTransfer)) return;
    event.preventDefault();
    if (field.disabled) return;
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
  }

  function handleDrop(event: DragEvent) {
    if (!dataTransferHasFiles(event.dataTransfer)) return;
    event.preventDefault();
    dragDepth = 0;
    if (field.disabled) return;
    const droppedFiles = Array.from(event.dataTransfer?.files ?? []);
    if (droppedFiles.length === 0) return;
    processFiles(droppedFiles);
  }

  function openPicker() {
    if (field.disabled) return;
    clearInputValue();
    inputElement?.click();
  }

  const surfaceActivation: Attachment<HTMLElement> = (node) =>
    installFileUploadSurfaceActivation(node, () => field.disabled, openPicker).destroy;

  function clearInputValue() {
    if (inputElement) inputElement.value = '';
  }

  function handleInputClick() {
    if (field.disabled) return;
    cancelPickerReturnFallback();
    if (inputElement) {
      cancelPickerReturnFallback = installFilePickerReturnFallback(inputElement, () =>
        synchronizeNativeInputFiles(),
      );
    }
    clearInputValue();
  }

  function handleInputCancel(event: Event) {
    cancelPickerReturnFallback();
    synchronizeNativeInputFiles();
    oncancel?.(event as Event & { currentTarget: EventTarget & HTMLInputElement });
  }

  function removeEntry(entry: FileUploadEntry) {
    if (field.disabled) return;
    const nextEntries = renderedEntries.filter((candidate) => candidate.id !== entry.id);
    if (files === undefined) internalEntries = nextEntries;
    synchronizeNativeInputFiles(nextEntries);
    onFilesChange?.(nextEntries);
    if (files === undefined) {
      announcer.announce(`${entry.file.name} removed`);
      return;
    }
    pendingRemovalAnnouncement = { id: entry.id, name: entry.file.name };
    queueMicrotask(async () => {
      await tick();
      synchronizeNativeInputFiles();
    });
  }
</script>

{#snippet defaultIdle()}
  <div class="cinder-file-upload__body">
    <span class="cinder-file-upload__upload-icon" aria-hidden="true">
      <svg
        class="cinder-file-upload__upload-icon-svg"
        viewBox="0 0 16 16"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <path
          d="M8 10.75V3.75M8 3.75L5.25 6.5M8 3.75L10.75 6.5M3 10.5V11.75C3 12.4404 3.55964 13 4.25 13H11.75C12.4404 13 13 12.4404 13 11.75V10.5"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </span>
    <p class="cinder-file-upload__title">{title}</p>
    <p id={field.ownDescriptionId} class="cinder-file-upload__description">
      {resolvedDescription}
    </p>
  </div>
{/snippet}

{#snippet defaultDragActive()}
  <div class="cinder-file-upload__body">
    <p class="cinder-file-upload__title">{draggingLabel}</p>
    <p id={field.ownDescriptionId} class="cinder-file-upload__hint">
      Release now to validate and queue the selected files.
    </p>
  </div>
{/snippet}

{#snippet fileRows()}
  {#if fileList}
    {@render fileList(
      renderedEntries,
      files === undefined || onFilesChange !== undefined ? removeEntry : undefined,
    )}
  {:else if variant !== 'button'}
    <FileUploadList
      entries={listedEntries}
      disabled={field.disabled}
      removable={files === undefined || onFilesChange !== undefined}
      compact={variant === 'compact'}
      {cancelLabel}
      {onFileRetry}
      {onFileCancel}
      onRemove={removeEntry}
      onQueueEmptyFocus={focusBrowseButton}
    />
  {/if}
{/snippet}

{#snippet rejectionAlerts()}
  {#each rejections as entry (entry.id)}
    <Alert variant="danger" class="cinder-file-upload__rejection">
      {#snippet icon()}<TriangleAlertIcon aria-hidden="true" />{/snippet}
      {entry.error}
    </Alert>
  {/each}
{/snippet}

<div
  class={classNames('cinder-file-upload', className)}
  data-cinder-variant={variant === 'dropzone' ? undefined : variant}
>
  {#if variant === 'compact'}
    {@render fileRows()}
    {@render rejectionAlerts()}
  {/if}
  <div
    bind:this={dropzoneElement}
    class={classNames(
      'cinder-file-upload__dropzone',
      borderBeamVisible && 'cinder-file-upload__dropzone--border-beam',
    )}
    role="group"
    aria-label={dropzoneLabel}
    aria-labelledby={dropzoneLabelledBy}
    data-variant={variant}
    data-drag-active={isDragActive || undefined}
    data-disabled={field.disabled || undefined}
    ondragenter={handleDragEnter}
    ondragleave={handleDragLeave}
    ondragover={handleDragOver}
    ondrop={handleDrop}
    {@attach surfaceActivation}
  >
    <input
      bind:this={inputElement}
      id={resolvedId}
      class="cinder-file-upload__input"
      type="file"
      {accept}
      {multiple}
      {name}
      disabled={field.disabled}
      required={field.required}
      {...rest}
      tabindex="-1"
      aria-label={inputLabel}
      aria-labelledby={inputLabelledBy}
      aria-describedby={field.describedBy}
      aria-invalid={field.ariaInvalid}
      onclick={handleInputClick}
      oncancel={handleInputCancel}
      onchange={handleInputChange}
    />

    {#if variant === 'dropzone'}
      {#if isDragActive}
        {#if dragActive}
          {@render dragActive()}
        {:else}
          {@render defaultDragActive()}
        {/if}
      {:else if idle}
        {@render idle()}
      {:else}
        {@render defaultIdle()}
      {/if}

      <button
        type="button"
        class="cinder-file-upload__button"
        disabled={field.disabled}
        aria-describedby={field.describedBy}
        onclick={openPicker}
      >
        {browseLabel}
      </button>
    {:else}
      {#if variant === 'button'}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          class="cinder-file-upload__browse"
          disabled={field.disabled}
          aria-describedby={field.describedBy}
          onclick={openPicker}
        >
          {#snippet leadingIcon()}<UploadIcon aria-hidden="true" />{/snippet}
          {browseLabel}
        </Button>
      {:else}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          class="cinder-file-upload__browse"
          disabled={field.disabled}
          aria-describedby={field.describedBy}
          onclick={openPicker}
        >
          {browseLabel}
        </Button>
      {/if}
      <span id={field.ownDescriptionId} class="cinder-file-upload__line">
        {#if isDragActive}
          {draggingLabel}
        {:else if variant === 'button'}
          {summary ?? description ?? ''}
        {:else}
          {resolvedDescription}
        {/if}
      </span>
    {/if}
  </div>

  {#if variant !== 'compact'}
    {@render rejectionAlerts()}
    {@render fileRows()}
  {/if}

  <div class="cinder-sr-only" aria-live="polite" aria-atomic="true">{announcer.message}</div>
</div>
