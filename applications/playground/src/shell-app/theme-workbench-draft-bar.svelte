<script lang="ts">
  /*
   * The draft's notices, shown under the app bar only when there is something to say: a storage
   * failure (with a download of the theme), what happened to an older theme as it opened, the
   * history-limit notice, unreadable stored records,
   * the other-tab conflict with its two choices, and the stale-preview note. It also owns the
   * Mod+Z and Mod+Shift+Z shortcuts, which leave an editing text control to the browser's own
   * undo. Undo and redo buttons live in the app bar; resets live in the theme menu and the editor.
   */
  import { Button, Callout, ConfirmDialog } from '@lostgradient/cinder';
  import {
    applyIcon,
    copyIcon,
    deleteIcon,
    discardIcon,
    downloadIcon,
    resetIcon,
  } from './theme-action-icons.svelte';
  import { onMount } from 'svelte';

  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import type { StorageProblem } from './theme-draft-storage.ts';
  import { shouldDeferUndoToNative } from './theme-history.ts';
  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

  type Props = { controller: ThemeBuilderController; workbench: ThemeWorkbenchState };
  let { controller, workbench }: Props = $props();

  let confirmReload = $state(false);
  let problemToDelete = $state<StorageProblem | null>(null);
  let problemError = $state<string | null>(null);

  async function deleteProblem(problem: StorageProblem): Promise<void> {
    problemToDelete = null;
    const result = await controller.deleteFutureVersionProblem(problem);
    problemError = result.ok ? null : result.message;
  }

  const notice = $derived(workbench.storageNotice);
  const canDownload = $derived(notice?.actions.includes('download') ?? false);
  const limit = $derived(controller.history?.limitNotice ?? false);
  const base = $derived(
    controller.baseNotice?.themeId === controller.library.activeId ? controller.baseNotice : null,
  );
  const visible = $derived(
    notice?.notice != null ||
      base !== null ||
      limit ||
      controller.conflict !== null ||
      controller.problems.length > 0,
  );

  function onKeydown(event: KeyboardEvent): void {
    const mod = event.metaKey || event.ctrlKey;
    if (!mod || event.altKey) return;
    const key = event.key.toLowerCase();
    const redo = (key === 'z' && event.shiftKey) || (key === 'y' && !event.metaKey);
    const undo = key === 'z' && !event.shiftKey;
    if (!undo && !redo) return;
    if (shouldDeferUndoToNative(document.activeElement)) return;
    event.preventDefault();
    void (redo ? controller.redo() : controller.undo());
  }

  onMount(() => {
    window.addEventListener('keydown', onKeydown);
    return () => window.removeEventListener('keydown', onKeydown);
  });
</script>

{#if controller.ready && controller.draftValues.size > 0}
  <span data-testid="draft-ready" data-draft-revision={controller.draft?.revision} hidden></span>
{/if}

{#if visible}
  <div class="notices" data-testid="draft-bar">
    {#if notice?.notice}
      <div data-testid="storage-notice">
        <Callout variant="warning" title="Not saved in this browser">
          <p>{notice.notice}</p>
          {#if canDownload}
            <Button
              label="Download theme"
              leadingIcon={downloadIcon}
              variant="secondary"
              size="sm"
              onclick={() => controller.downloadActive()}
            />
          {/if}
        </Callout>
      </div>
    {/if}

    {#if base?.kind === 'updated'}
      <div data-testid="base-updated-notice">
        <Callout
          title="Updated to the current Cinder"
          actionLayout="stacked-start"
          onDismiss={() => controller.dismissBaseNotice()}
        >
          Your changes are kept. Everything you never changed now has Cinder’s current values.
          {#snippet action()}
            <Button
              label="Download the old version"
              leadingIcon={downloadIcon}
              variant="secondary"
              size="sm"
              onclick={() => controller.downloadPreviousVersion()}
            />
          {/snippet}
        </Callout>
      </div>
    {:else if base?.kind === 'blocked'}
      <div data-testid="base-blocked-notice">
        <Callout
          variant="warning"
          title="Update this theme to export it"
          actionLayout="stacked-start"
        >
          {base.paths.length === 1
            ? 'You changed a setting that works differently in today’s Cinder, or is gone:'
            : 'You changed settings that work differently in today’s Cinder, or are gone:'}
          <ul class="notices__paths">
            {#each base.paths as path (path)}
              <li><code>{path}</code></li>
            {/each}
          </ul>
          {#snippet action()}
            <Button
              label="Download theme"
              leadingIcon={downloadIcon}
              variant="secondary"
              size="sm"
              onclick={() => controller.downloadActive()}
            />
            {#if base.paths.some((path) => controller.changedPaths.has(path))}
              <Button
                label={base.paths.length === 1 ? 'Remove it and update' : 'Remove them and update'}
                leadingIcon={applyIcon}
                variant="primary"
                size="sm"
                onclick={() => void controller.dropUnfitChanges()}
              />
            {/if}
          {/snippet}
        </Callout>
      </div>
    {/if}

    {#if limit}
      <div data-testid="history-limit-notice">
        <Callout variant="info" title="History limit reached">
          <p>Only the 200 most recent changes can be undone. The oldest were dropped.</p>
          <Button
            label="Dismiss"
            leadingIcon={discardIcon}
            variant="secondary"
            size="sm"
            onclick={() => controller.dismissHistoryNotice()}
          />
        </Callout>
      </div>
    {/if}

    {#if controller.conflict !== null}
      <div data-testid="conflict-notice">
        <Callout variant="warning" title="Another tab changed this draft">
          <p>{controller.conflict.message}</p>
          <div class="notices__actions">
            <Button
              label="Reload stored version"
              leadingIcon={resetIcon}
              variant="secondary"
              size="sm"
              onclick={() => (confirmReload = true)}
            />
            <Button
              label="Save as copy"
              leadingIcon={copyIcon}
              variant="secondary"
              size="sm"
              onclick={() => void controller.saveConflictAsCopy()}
            />
          </div>
        </Callout>
      </div>
    {/if}

    {#each controller.problems as problem (problem.id)}
      <div data-testid="storage-problem">
        <Callout variant="warning" title="A stored theme could not be opened">
          <p>{problem.message}</p>
          <div class="notices__actions">
            <Button
              label="Download stored theme"
              leadingIcon={downloadIcon}
              variant="secondary"
              size="sm"
              onclick={() => controller.downloadProblem(problem)}
            />
            {#if problem.kind === 'future-version'}
              <Button
                label="Delete permanently"
                leadingIcon={deleteIcon}
                variant="danger"
                size="sm"
                disabled={!controller.canDeleteProblem(problem)}
                onclick={() => (problemToDelete = problem)}
              />
            {/if}
          </div>
          {#if problem.kind === 'future-version' && !controller.canDeleteProblem(problem)}
            <p>
              Download the stored theme first; deleting it is only possible once you have a copy.
            </p>
          {/if}
          {#if problemError !== null}
            <p role="alert">{problemError}</p>
          {/if}
        </Callout>
      </div>
    {/each}
  </div>
{/if}

<ConfirmDialog
  open={problemToDelete !== null}
  title="Delete this stored theme permanently?"
  description="It was saved by a newer version of the theme builder. It leaves this browser for good, with its edits and undo history. Only the copy you downloaded remains."
  confirmLabel="Delete permanently"
  destructive
  onConfirm={() => {
    if (problemToDelete !== null) void deleteProblem(problemToDelete);
  }}
  onCancel={() => (problemToDelete = null)}
/>

<ConfirmDialog
  open={confirmReload}
  title="Reload stored version?"
  description={controller.conflict === null
    ? ''
    : controller.reloadDiscardCopy(controller.conflict.id)}
  confirmLabel="Discard and reload"
  destructive
  onConfirm={() => {
    confirmReload = false;
    void controller.reloadStoredVersion();
  }}
  onCancel={() => (confirmReload = false)}
/>

<style>
  .notices {
    display: grid;
    gap: 8px;
    min-width: 0;
    padding: 8px var(--theme-edge, 12px);
    border-block-end: 1px solid var(--cinder-border);
  }
  .notices__paths {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .notices__paths li {
    margin: 0;
  }
  .notices__actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
</style>
