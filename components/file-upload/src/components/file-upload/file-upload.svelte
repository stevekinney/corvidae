<script lang="ts" module>
  export type {
    FileUploadEntry,
    FileUploadProps,
    FileUploadRejection,
    FileUploadRejectionReason,
    FileUploadStatus,
    FileUploadVariant,
    FileWithPath,
    RejectedFile,
  } from './file-upload.types.ts';
</script>

<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import { on } from 'svelte/events';

  import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';
  import UploadIcon from '@lucide/svelte/icons/upload';

  import {
    captureDroppedSources,
    walkDroppedSources,
    type DroppedSource,
  } from '@lostgradient/foundation/_internal/dropped-entries.ts';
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
    fileUploadEntryName,
    fileUploadLimit,
    formatAcceptDescription,
    keepSizesTogether,
    installFilePickerReturnFallback,
    installFileUploadSurfaceActivation,
    synchronizeNativeFileInput,
  } from './file-upload-utilities.ts';
  import type {
    FileUploadEntry,
    FileUploadProps,
    FileUploadRejectionReason,
    FileWithPath,
    RejectedFile,
  } from './file-upload.types.ts';
  import './file-upload.css';

  let {
    id,
    accept,
    multiple = false,
    maxSize,
    maxFiles,
    foldersAllowed = false,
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
    onFilesWithPaths,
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

  const allowsMultiple = $derived(multiple || foldersAllowed);

  let inputElement = $state<HTMLInputElement | null>(null);
  let folderInputElement = $state<HTMLInputElement | null>(null);
  // Raised by each drop, folder choice, reset and unmount: a folder read that started under an
  // earlier number stops, and calls nothing.
  let readGeneration = 0;
  let reading = $state(false);
  let dropzoneElement = $state<HTMLDivElement | null>(null);
  let dragDepth = $state(0);
  let internalEntries = $state<FileUploadEntry[]>([]);
  let internalEntryCounter = $state(0);
  let cancelPickerReturnFallback = () => {};
  let pendingRemovalAnnouncement = $state<{ id: string; name: string }>();

  onDestroy(() => {
    cancelPickerReturnFallback();
    cancelReading();
  });
  // Disabling drops a folder read for good: enabling again must not bring its files in.
  $effect(() => {
    if (field.disabled) cancelReading();
  });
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
    synchronizeNativeFileInput(inputElement, entries, allowsMultiple, maxFiles);
  }

  $effect(() => {
    synchronizeNativeInputFiles();
  });

  $effect(() => {
    if (files !== undefined) return;
    const nextEntries = constrainFileUploadEntries(
      internalEntries,
      fileUploadLimit(allowsMultiple, maxFiles),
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
        cancelReading();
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

  function defaultRejectionMessage(
    reason: FileUploadRejectionReason,
    path: string,
    file: File | undefined,
    limit: number | undefined,
  ): string {
    if (reason === 'folder') return `${path} is a folder; folders are not accepted`;
    if (reason === 'unreadable') return `${path} could not be read`;
    if (reason === 'wrong-type') return `${path} is not an accepted file type`;
    if (reason === 'too-large') {
      return `${path} is ${formatBytes(file?.size ?? 0)}; maximum is ${formatBytes(maxSize ?? 0)}`;
    }
    return `${limit === 1 ? 'Only one file is' : `Only ${limit} files are`} allowed; ${path} was ignored`;
  }

  function rejection(
    reason: FileUploadRejectionReason,
    path: string,
    file?: File,
    limit?: number,
  ): RejectedFile {
    const subject = { path, reason, ...(file === undefined ? {} : { file }) };
    return {
      ...subject,
      message:
        rejectionMessage?.({
          ...subject,
          ...(reason === 'too-large' && maxSize !== undefined ? { maxSize } : {}),
          ...(limit === undefined ? {} : { maxFiles: limit }),
        }) ?? defaultRejectionMessage(reason, path, file, limit),
    };
  }

  /** Sorts what one drop or choice brought, a file at a time, into what is taken and refused. */
  function createSelection() {
    const accepted: FileWithPath[] = [];
    const rejected: RejectedFile[] = [];
    const extras: RejectedFile[] = [];
    const limit = fileUploadLimit(allowsMultiple, maxFiles);
    // Counted at each use: rows come and go while a folder is being read.
    function remaining() {
      if (limit === undefined) return undefined;
      if (!allowsMultiple) return limit;
      const held = renderedEntries.filter((entry) => entry.rejectionReason === undefined).length;
      return Math.max(0, limit - held);
    }

    return {
      refuse(reason: 'folder' | 'unreadable', path: string) {
        rejected.push(rejection(reason, path));
      },
      /**
       * Returns `false` once nothing more should be read: at the first file past `maxFiles` when
       * folders are allowed, so a large folder is not read to the end.
       */
      add(file: File, path: string): boolean {
        const room = remaining();
        if (maxSize !== undefined && file.size > maxSize) {
          rejected.push(rejection('too-large', path, file));
        } else if (!acceptsFile(file, accept)) {
          rejected.push(rejection('wrong-type', path, file));
        } else if (room === undefined || accepted.length < room) {
          accepted.push({ file, path });
        } else {
          extras.push(rejection('too-many', path, file, limit));
          return !foldersAllowed;
        }
        return true;
      },
      result() {
        // Room taken since a file was accepted turns it back into an extra.
        const [overflow] = accepted.splice(remaining() ?? accepted.length);
        if (overflow && extras.length === 0) {
          extras.push(rejection('too-many', overflow.path, overflow.file, limit));
        }
        return { accepted, rejected: [...rejected, ...extras] };
      },
    };
  }

  /** The row's `path`, kept only when it says more than the file's own name. */
  const rowPath = (path: string, file: File) => (path === file.name ? {} : { path });

  function createEntries(accepted: FileWithPath[], rejected: RejectedFile[]): FileUploadEntry[] {
    return [
      ...accepted.map(({ file, path }) => ({
        id: nextEntryId('pending'),
        file,
        ...rowPath(path, file),
        status: 'pending' as const,
      })),
      ...rejected.map(({ file, path, message, reason }) => ({
        id: nextEntryId('error'),
        ...(file === undefined ? { path } : { file, ...rowPath(path, file) }),
        status: 'error' as const,
        error: message,
        rejectionReason: reason,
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

  function deliver({ accepted, rejected }: { accepted: FileWithPath[]; rejected: RejectedFile[] }) {
    const acceptedFiles = accepted.map((item) => item.file);
    const entries = createEntries(accepted, rejected);
    // An alert says what the last attempt did not add, so the next attempt clears it.
    const kept = renderedEntries.filter((entry) => !alertsForRejections || !isRejection(entry));
    const nextEntries = allowsMultiple ? [...kept, ...entries] : entries;
    if (files === undefined) internalEntries = nextEntries;
    synchronizeNativeInputFiles(files !== undefined && accepted.length === 0 ? files : nextEntries);
    if (accepted.length > 0) {
      onFilesAccepted?.(acceptedFiles);
      onFilesWithPaths?.(accepted);
    }
    onFilesChange?.(nextEntries);
    if (rejected.length > 0) onReject?.(rejected);
    announceResult(acceptedFiles, rejected);
    if (files !== undefined) queueMicrotask(() => synchronizeNativeInputFiles());
  }

  function processFiles(sourceFiles: FileWithPath[]) {
    const selection = createSelection();
    for (const { file, path } of sourceFiles) {
      if (!selection.add(file, path)) break;
    }
    deliver(selection.result());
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
      if (generation !== readGeneration || field.disabled) return false;
      if (file) return selection.add(file, path);
      selection.refuse('unreadable', path);
      return true;
    });
    if (generation !== readGeneration) return;
    reading = false;
    if (field.disabled) return;
    deliver(selection.result());
  }

  function handleInputChange() {
    cancelPickerReturnFallback();
    if (field.disabled || !inputElement?.files) return;
    cancelReading();
    processFiles(Array.from(inputElement.files, (file) => ({ file, path: file.name })));
  }

  function handleFolderChange() {
    const chosen = Array.from(folderInputElement?.files ?? []);
    if (field.disabled || chosen.length === 0) return;
    cancelReading();
    processFiles(chosen.map((file) => ({ file, path: file.webkitRelativePath || file.name })));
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
    const sources = captureDroppedSources(event.dataTransfer);
    if (sources.length === 0) return;
    cancelReading();
    if (foldersAllowed && sources.some((source) => source.directory)) {
      void readFolders(sources);
      return;
    }
    const selection = createSelection();
    for (const source of sources) {
      if (source.directory) selection.refuse('folder', source.path);
      else if (!selection.add(source.file, source.path)) break;
    }
    deliver(selection.result());
  }

  function openFolderPicker() {
    if (field.disabled || !folderInputElement) return;
    folderInputElement.value = '';
    folderInputElement.click();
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
    const entryName = fileUploadEntryName(entry);
    if (files === undefined) {
      announcer.announce(`${entryName} removed`);
      return;
    }
    pendingRemovalAnnouncement = { id: entry.id, name: entryName };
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

{#snippet browseButton()}
  <Button
    type="button"
    variant="secondary"
    size="sm"
    class="cinder-file-upload__button"
    disabled={field.disabled}
    aria-describedby={field.describedBy}
    onclick={openPicker}
  >
    {browseLabel}
  </Button>
{/snippet}

{#snippet folderButton(size: 'sm' | 'md')}
  <Button
    type="button"
    variant="secondary"
    {size}
    class="cinder-file-upload__folder"
    disabled={field.disabled}
    aria-describedby={field.describedBy}
    onclick={openFolderPicker}
  >
    Choose folder
  </Button>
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
    aria-busy={reading || undefined}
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
      multiple={allowsMultiple}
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

    {#if foldersAllowed}
      <!-- Unnamed: the files it reads are handed to the input above, which the form submits. -->
      <input
        bind:this={folderInputElement}
        class="cinder-file-upload__input"
        type="file"
        webkitdirectory
        disabled={field.disabled}
        tabindex="-1"
        aria-hidden="true"
        onchange={handleFolderChange}
      />
    {/if}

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

      {#if foldersAllowed}
        <div class="cinder-file-upload__actions">
          {@render browseButton()}
          {@render folderButton('md')}
        </div>
      {:else}
        {@render browseButton()}
      {/if}
      {#if reading}
        <p class="cinder-file-upload__reading">Reading folder…</p>
      {/if}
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
      {#if foldersAllowed}
        {@render folderButton('sm')}
      {/if}
      {#if reading}
        <p class="cinder-file-upload__reading">Reading folder…</p>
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
