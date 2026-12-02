<script lang="ts">
  /**
   * The chat header's More menu: rename the chat, branch it from its last reply, export it as a
   * Markdown file, archive it (or unarchive an archived one; Archive waits, with its reason, while
   * the chat waits on its person or a run is going), and delete it. It draws the menu and owns the two actions that need a question
   * first, a title for Rename (`chat-rename-dialog.svelte`) and a confirmation for Delete, which
   * names the chat and says what happens to a run that is going. The page owns what Branch and
   * Export need from the conversation, and passes them in.
   */
  import { ConfirmDialog, Dropdown, VisuallyHidden } from '@lostgradient/cinder';
  import {
    Archive,
    ArchiveRestore,
    Download,
    Ellipsis,
    GitBranch,
    Pencil,
    Share2,
    Trash2,
  } from '@lucide/svelte';
  import { useQueryClient } from '@tanstack/svelte-query';

  import { CHAT_COPY } from '~/src/application/copy/chat.ts';
  import { showToast } from '~/src/application/toast-host.svelte';
  import { deleteContext, wireCodeOf, type ContextDeleteReceipt } from '~/src/lib/bureau-client.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { chatIsGone } from './chat-gone.ts';
  import ChatRenameDialog from './chat-rename-dialog.svelte';
  import ChatShareDialog from './chat-share-dialog.svelte';

  interface Props {
    sessionId: string;
    /** The title the header shows, which names the chat in the dialogs. */
    title: string;
    /** Whether a run is going, which Branch waits for and Delete stops. */
    runGoing: boolean;
    /** The reply Branch branches from, or `undefined` when the chat has no finished reply. */
    branchTarget: string | undefined;
    /** Whether a branch is being made. */
    branching: boolean;
    /** Whether the chat has anything to export. */
    canExport: boolean;
    /** Whether the chat is archived, so the menu offers Unarchive in place of Archive. */
    archived: boolean;
    /**
     * What holds the chat so it cannot be archived yet: an approval or a question waiting on the
     * person, or a run that is going. Archive is offered disabled, with the reason, while one does,
     * as Branch is while a run is going; `undefined` when nothing holds it.
     */
    archiveBlock: 'approval' | 'question' | 'running' | undefined;
    onBranch: (messageId: string) => void;
    onExport: () => void;
    /**
     * Archives the chat (`true`) or unarchives it (`false`). No question is asked first: archiving
     * is undone by Unarchive. The page says why one was refused.
     */
    onArchive: (archive: boolean) => void;
    canShare?: boolean;
  }

  let {
    sessionId,
    title,
    runGoing,
    branchTarget,
    branching,
    canExport,
    archived,
    archiveBlock,
    onBranch,
    onExport,
    onArchive,
    canShare = false,
  }: Props = $props();

  const copy = CHAT_COPY.more;
  const queryClient = useQueryClient();

  let renaming = $state(false);
  let confirmingDelete = $state(false);
  let sharing = $state(false);
  let deleting = $state(false);

  const branchHint = $derived(
    runGoing
      ? copy.branchWhileRunning
      : branchTarget === undefined
        ? copy.noBranchPoint
        : undefined,
  );

  // Unarchive is never held: an archived chat has no run and waits on nothing.
  const archiveHint = $derived(
    archived || archiveBlock === undefined ? undefined : copy.archiveBlocked[archiveBlock],
  );

  /** A run that was going when the chat was deleted may still be stopping. */
  function settledQuickly(receipt: ContextDeleteReceipt): boolean {
    return receipt === 'applied' || receipt === 'cleaned-up';
  }

  async function deleteChat(): Promise<void> {
    if (deleting) return;
    deleting = true;
    try {
      const receipt = await deleteContext(sessionId);
      if (receipt === 'rejected') {
        showToast(copy.deleteDialog.refused, { variant: 'danger', duration: 0 });
        return;
      }
      showToast(
        settledQuickly(receipt) ? copy.deleteDialog.deleted : copy.deleteDialog.deletedRunning,
        { variant: 'success' },
      );
      leave();
    } catch (error) {
      if (wireCodeOf(error) === 'NotFound') {
        // `NotFound` is also what a caller who may read the chat but not change it is told, so the
        // chat is read again before the page claims it is gone.
        if (await chatIsGone(sessionId)) {
          showToast(copy.deleteDialog.alreadyGone, { variant: 'warning' });
          leave();
        } else {
          showToast(copy.deleteDialog.notAllowed, { variant: 'danger', duration: 0 });
        }
        return;
      }
      showToast(copy.deleteDialog.fault, { variant: 'danger', duration: 0 });
    } finally {
      deleting = false;
    }
  }

  /** The chat no longer exists, so its page is left for the list, and its queries are dropped. */
  function leave(): void {
    queryClient.removeQueries({ queryKey: queryKeys.contexts.detail(sessionId) });
    queryClient.removeQueries({ queryKey: queryKeys.contexts.window(sessionId) });
    void queryClient.invalidateQueries({ queryKey: ['contexts'] });
    void queryClient.invalidateQueries({ queryKey: ['bureau-tasks'] });
    router.navigate('/chats');
  }
</script>

<Dropdown id="ib-chat-actions" placement="bottom-end">
  <Dropdown.Trigger caretVisible={false}>
    <Ellipsis aria-hidden="true" size={16} />
    <VisuallyHidden>{copy.label}</VisuallyHidden>
  </Dropdown.Trigger>
  <Dropdown.Menu>
    {#if canShare}
      <Dropdown.Item onclick={() => (sharing = true)}>
        <Share2 aria-hidden="true" size={14} />
        Share chat
      </Dropdown.Item>
    {/if}
    <Dropdown.Item data-changes onclick={() => (renaming = true)}>
      <Pencil aria-hidden="true" size={14} />
      {copy.rename}
    </Dropdown.Item>
    <Dropdown.Item
      data-changes
      disabledReason={branchHint}
      disabled={branchHint !== undefined || branching}
      onclick={() => {
        if (branchTarget !== undefined) onBranch(branchTarget);
      }}
    >
      <GitBranch aria-hidden="true" size={14} />
      {copy.branch}
    </Dropdown.Item>
    <Dropdown.Item
      title={canExport ? undefined : copy.nothingToExport}
      disabled={!canExport}
      onclick={onExport}
    >
      <Download aria-hidden="true" size={14} />
      {copy.export}
    </Dropdown.Item>
    <Dropdown.Item
      data-changes
      disabledReason={archiveHint}
      disabled={archiveHint !== undefined}
      onclick={() => onArchive(!archived)}
    >
      {#if archived}
        <ArchiveRestore aria-hidden="true" size={14} />
        {copy.unarchive}
      {:else}
        <Archive aria-hidden="true" size={14} />
        {copy.archive}
      {/if}
    </Dropdown.Item>
    <Dropdown.Item data-changes variant="danger" onclick={() => (confirmingDelete = true)}>
      <Trash2 aria-hidden="true" size={14} />
      {copy.delete}
    </Dropdown.Item>
  </Dropdown.Menu>
</Dropdown>

{#if renaming}
  <ChatRenameDialog {sessionId} current={title} onClose={() => (renaming = false)} />
{/if}

{#if sharing}
  <ChatShareDialog {sessionId} onClose={() => (sharing = false)} />
{/if}

<ConfirmDialog
  bind:open={confirmingDelete}
  title={copy.deleteDialog.title(title)}
  description={copy.deleteDialog.description(runGoing)}
  confirmLabel={copy.deleteDialog.confirm}
  cancelLabel={copy.deleteDialog.cancel}
  destructive
  onConfirm={() => void deleteChat()}
/>
