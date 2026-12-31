<script lang="ts">
  /**
   * What an operator does to a memory beyond reading, correcting and forgetting it, for the whole
   * Memory page: share it with another owner (and stop), place or release a legal hold, quarantine
   * it, and export every memory of the agent. The details panel starts the first four
   * (`askToShare`, `changeHold`, `askToQuarantine`) and the list's Export starts the last
   * (`exportAll`), so each question, refusal and result exists once. An export saves one JSON
   * file under the name the server gives it (`tool-runner-memories.json`), with each memory's text,
   * kind, writer, trust and history, and says so in a toast that dismisses itself; `exporting` is
   * true while it runs, for the button that starts it to say "Exporting…".
   *
   * Each change goes through the memory API (`lib/memory-client.ts`), never raw storage, and the
   * server records it in the memory ledger under the caller's owner. This page says so after each.
   * A legal hold has no read of its own, so the hold state this page knows comes from here: a
   * hold or a release, in `holds`, shared with `memory-changes.svelte`, which records one a forget
   * ran into. Quarantine asks first, names the memory that goes, and says what releasing it
   * afterwards does. Its outcome is the notice above the list, which names the memory by an excerpt
   * and links to the Quarantined filter (`onSeeQuarantined`), where the memory now is. Releasing a
   * quarantined memory (`release`) is started from that memory's details; `releasing` is the memory
   * being released, and `releaseFault` what refused a release, for the details to show where the
   * button was pressed. A release that went through is said in the notice, like every other change.
   */
  import { Alert, Button, Input, Modal, Textarea } from '@lostgradient/cinder';
  import { createMutation, useQueryClient } from '@tanstack/svelte-query';
  import { onDestroy, tick } from 'svelte';
  import type { SvelteMap } from 'svelte/reactivity';

  import { MEMORY_COPY } from '~/src/application/copy/memory.ts';
  import {
    changeLegalHold,
    changeMemoryShare,
    exportMemories,
    memoryFaultOf,
    quarantineMemory,
    releaseQuarantine,
    type Memory,
    type MemoryFault,
  } from '~/src/lib/memory-client.ts';
  import { memoryListingsFilter, queryKeys } from '~/src/lib/query.ts';
  import { dismissToast, hasToastHost, showToast } from '~/src/application/toast-host.svelte';
  import { downloadJson } from '~/src/routes/workflows/detail/export-events.ts';
  import { excerpt, refusalWords } from './memory-presentation.ts';

  type Props = {
    agentId: string;
    /** What is known of each memory's legal hold: placed or released here, or met by a forget. */
    holds: SvelteMap<string, 'held' | 'free'>;
    /** True while a governance change is being saved, for the page to hold the others until it settles. */
    pending?: boolean;
    /** True while an export is being made, for the Export button to say "Exporting…". */
    exporting?: boolean;
    /** The memory being released, or `undefined`: the details show progress on its button. */
    releasing?: string | undefined;
    /** What refused the last release, and for which memory, until the next release is started. */
    releaseFault?: { readonly id: string; readonly fault: MemoryFault } | undefined;
    /** A disabled plugin permits export but holds every mutation. */
    readOnly?: boolean;
    /** Called once a memory is quarantined, so the page can close its details. */
    onQuarantined: (id: string) => void;
    /** Called once a memory is released, so the page can close its details: it left the list it was in. */
    onReleased: (id: string) => void;
    /** Applies the Quarantined filter, where a memory just quarantined now is. */
    onSeeQuarantined: () => void;
  };

  let {
    agentId,
    holds,
    pending = $bindable(false),
    exporting = $bindable(false),
    releasing = $bindable(undefined),
    releaseFault = $bindable(undefined),
    readOnly = false,
    onQuarantined,
    onReleased,
    onSeeQuarantined,
  }: Props = $props();

  const words = MEMORY_COPY.govern;
  /** Each dialog's submit button is in its footer and names the form in its body by these. */
  const shareFormId = $props.id();
  const quarantineFormId = `${shareFormId}-quarantine`;
  const queryClient = useQueryClient();
  /** Whether a toast has somewhere to be shown: the shell mounts the host, a view on its own may not. */
  const toasts = hasToastHost();

  /** What the last change came to, in the words for it. */
  type Notice =
    | {
        readonly kind: 'done';
        readonly title: string;
        readonly description: string;
        /** Whether the notice links to the Quarantined filter. */
        readonly seeQuarantined: boolean;
      }
    | { readonly kind: 'failed'; readonly fault: MemoryFault };

  let notice = $state<Notice | undefined>(undefined);
  let sharing = $state<Pick<Memory, 'id' | 'content'> | undefined>(undefined);
  let shareOpen = $state(false);
  let grantee = $state('');
  let quarantining = $state<Pick<Memory, 'id' | 'content'> | undefined>(undefined);
  let quarantineOpen = $state(false);
  let reason = $state('');
  /** Whether the open dialog was submitted with its field empty, which says at the field what to write. */
  let attempted = $state(false);
  /** How much of a memory a dialog quotes: about two lines of it. */
  const QUOTE_LENGTH = 120;
  const GRANTEE_FIELD = 'ib-memory-grantee';
  const REASON_FIELD = 'ib-memory-quarantine-reason';

  /** Says what a change came to; the ledger line is only true of a change that was made. */
  function done(
    title: string,
    description: string,
    changed: boolean,
    seeQuarantined = false,
  ): void {
    notice = {
      kind: 'done',
      title,
      description: changed ? `${description} ${words.recorded}` : description,
      seeQuarantined,
    };
  }

  function failed(error: unknown): void {
    notice = { kind: 'failed', fault: memoryFaultOf(error) };
  }

  const share = createMutation(() => ({
    mutationFn: (change: {
      readonly id: string;
      readonly owner: string;
      readonly change: 'granted' | 'revoked';
    }) => changeMemoryShare(agentId, change.id, change.owner, change.change),
    onSuccess: (result, change) => {
      shareOpen = false;
      grantee = '';
      const outcome = words.share.outcome;
      const text =
        change.change === 'granted'
          ? result.changed
            ? outcome.granted
            : outcome.alreadyGranted
          : result.changed
            ? outcome.revoked
            : outcome.notShared;
      done(text.title, text.description(result.granteeOwnerId), result.changed);
    },
    onError: failed,
  }));

  const hold = createMutation(() => ({
    mutationFn: (change: { readonly id: string; readonly change: 'place' | 'release' }) =>
      changeLegalHold(agentId, change.id, change.change),
    onSuccess: (result) => {
      holds.set(result.id, result.legalHold === 'held' ? 'held' : 'free');
      const outcome = words.hold.outcome;
      const text =
        result.legalHold === 'held'
          ? result.changed
            ? outcome.placed
            : outcome.alreadyPlaced
          : result.changed
            ? outcome.released
            : outcome.notHeld;
      done(text.title, text.description, result.changed);
      // A release lets a deletion that was waiting on the hold go ahead: read the lists again.
      void queryClient.invalidateQueries({ queryKey: queryKeys.memory.all(agentId) });
    },
    onError: failed,
  }));

  const release = createMutation(() => ({
    mutationFn: (change: { readonly id: string; readonly content: string }) =>
      releaseQuarantine(agentId, change.id),
    onMutate: (change) => {
      releasing = change.id;
      releaseFault = undefined;
    },
    onSuccess: (result, change) => {
      const outcome = result.changed ? words.release.outcome.done : words.release.outcome.already;
      done(outcome.title(excerpt(change.content)), outcome.description, result.changed);
      void queryClient.invalidateQueries(memoryListingsFilter(agentId));
      onReleased(change.id);
    },
    // A refusal is worded where the button was pressed, in the memory's details, not up here.
    onError: (error, change) => {
      releaseFault = { id: change.id, fault: memoryFaultOf(error) };
    },
    onSettled: () => {
      releasing = undefined;
    },
  }));

  const quarantine = createMutation(() => ({
    mutationFn: (change: {
      readonly id: string;
      readonly content: string;
      readonly reason: string;
    }) => quarantineMemory(agentId, change.id, change.reason),
    onSuccess: (result, change) => {
      quarantineOpen = false;
      reason = '';
      const outcome = result.changed
        ? words.quarantine.outcome.done
        : words.quarantine.outcome.already;
      done(
        outcome.title(excerpt(change.content)),
        typeof outcome.description === 'function'
          ? outcome.description(result.affected)
          : outcome.description,
        result.changed,
        result.changed,
      );
      void queryClient.invalidateQueries(memoryListingsFilter(agentId));
      onQuarantined(result.id);
    },
    onError: failed,
  }));

  let exportFailureToast: string | undefined;
  let mounted = true;
  onDestroy(() => {
    mounted = false;
    if (exportFailureToast !== undefined) dismissToast(exportFailureToast);
  });

  const exportation = createMutation(() => ({
    mutationFn: (requestedAgentId: string) => exportMemories(requestedAgentId),
    onSuccess: (result) => {
      downloadJson(result.memories, result.fileName);
      if (toasts) {
        showToast(words.export.done(result.memories.length, result.fileName), {
          variant: 'success',
        });
      }
    },
    onError: (error, requestedAgentId) => {
      if (!mounted || requestedAgentId !== agentId) return;
      if (!toasts) {
        failed(error);
        return;
      }
      exportFailureToast = showToast(words.export.failed, {
        variant: 'danger',
        action: {
          label: words.export.retry,
          onAction: () => {
            if (agentId === requestedAgentId) exportAll();
          },
        },
      });
    },
  }));

  /** Whether a change is being saved, read from the mutations themselves so a second press in the same tick is refused too. */
  const busy = (): boolean =>
    share.isPending ||
    hold.isPending ||
    quarantine.isPending ||
    release.isPending ||
    exportation.isPending;

  $effect(() => {
    pending = busy();
    exporting = exportation.isPending;
  });

  /**
   * Opens the question of who to share `memory` with. An owner typed for the same memory before the
   * dialog was closed is still there.
   */
  export function askToShare(memory: Pick<Memory, 'id' | 'content'>): void {
    if (readOnly || busy()) return;
    if (sharing?.id !== memory.id) grantee = '';
    sharing = memory;
    attempted = false;
    notice = undefined;
    shareOpen = true;
  }

  /** Places the legal hold on the memory `id`, or lifts it. */
  export function changeHold(id: string, change: 'place' | 'release'): void {
    if (readOnly || busy()) return;
    notice = undefined;
    hold.mutate({ id, change });
  }

  /**
   * Opens the question of whether, and why, to quarantine `memory`. A reason typed for the same
   * memory before the dialog was closed is still there.
   */
  export function askToQuarantine(memory: Pick<Memory, 'id' | 'content'>): void {
    if (readOnly || busy()) return;
    if (quarantining?.id !== memory.id) reason = '';
    quarantining = memory;
    attempted = false;
    notice = undefined;
    quarantineOpen = true;
  }

  /** The outcome notice's title, which takes the focus when the memory it was pressed in is gone. */
  let outcomeElement = $state<HTMLElement | undefined>(undefined);

  /** Puts the focus on the outcome notice once it is drawn. */
  export async function focusOutcome(): Promise<void> {
    await tick();
    outcomeElement?.focus();
  }

  /**
   * Releases the quarantined memory, once at a time: a second press while one is running does
   * nothing. The details show the progress on their button (`releasing`) and any refusal
   * (`releaseFault`).
   */
  export function releaseMemory(memory: Pick<Memory, 'id' | 'content'>): void {
    if (readOnly || busy()) return;
    notice = undefined;
    release.mutate({ id: memory.id, content: memory.content });
  }

  /** Exports every memory of the agent to a file. */
  export function exportAll(): void {
    if (busy()) return;
    if (exportFailureToast !== undefined) {
      dismissToast(exportFailureToast);
      exportFailureToast = undefined;
    }
    notice = undefined;
    exportation.mutate(agentId);
  }

  /** Says at an empty field what to write, and moves focus to it once the message is on the page. */
  async function askForField(id: string): Promise<void> {
    attempted = true;
    await tick();
    document.getElementById(id)?.focus();
  }

  function submitShare(change: 'granted' | 'revoked'): void {
    if (readOnly || sharing === undefined || share.isPending) return;
    if (grantee.trim() === '') {
      void askForField(GRANTEE_FIELD);
      return;
    }
    notice = undefined;
    share.mutate({ id: sharing.id, owner: grantee.trim(), change });
  }

  function confirmQuarantine(event: SubmitEvent): void {
    event.preventDefault();
    if (readOnly || quarantining === undefined || quarantine.isPending) return;
    if (reason.trim() === '') {
      void askForField(REASON_FIELD);
      return;
    }
    notice = undefined;
    quarantine.mutate({
      id: quarantining.id,
      content: quarantining.content,
      reason: reason.trim(),
    });
  }

  /** The words for a fault: the governance ones first, then the correction's shared ones. */
  function refusal(fault: MemoryFault): { title: string; description: string } {
    return fault.kind === 'forbidden' ? words.refusal.forbidden : refusalWords(fault);
  }
</script>

{#if notice?.kind === 'done'}
  <Alert
    variant="success"
    dismissible
    onDismiss={() => (notice = undefined)}
    {...notice.seeQuarantined ? { actions: seeQuarantined } : {}}
  >
    <!-- Focusable by the page, so the focus has somewhere to go when the detail it was in is gone. -->
    <p
      class="ib-memory-governance__title"
      data-governance-outcome
      tabindex="-1"
      bind:this={outcomeElement}
    >
      {notice.title}
    </p>
    <p class="ib-memory-governance__body">{notice.description}</p>
  </Alert>
{:else if notice?.kind === 'failed' && !shareOpen && !quarantineOpen}
  {@render refused(notice.fault)}
{/if}

{#snippet seeQuarantined()}
  <Button variant="secondary" size="sm" onclick={onSeeQuarantined}
    >{words.quarantine.outcome.done.see}</Button
  >
{/snippet}

{#snippet refused(fault: MemoryFault)}
  {@const refusedWords = refusal(fault)}
  <Alert variant="danger" dismissible onDismiss={() => (notice = undefined)}>
    <p class="ib-memory-governance__title" data-governance-refusal={fault.kind}>{words.failed}</p>
    <p class="ib-memory-governance__body">{refusedWords.description || refusedWords.title}</p>
  </Alert>
{/snippet}

<!-- `novalidate` on both forms: each says what is missing at its field itself, so the browser's own bubble never stops a submit. -->
<Modal bind:open={shareOpen} title={words.share.dialog.title}>
  <form
    id={shareFormId}
    class="ib-memory-governance__form"
    novalidate
    onsubmit={(event) => {
      event.preventDefault();
      submitShare('granted');
    }}
  >
    <p class="ib-memory-governance__quote">
      {words.share.dialog.quote(excerpt(sharing?.content ?? '', QUOTE_LENGTH))}
    </p>
    <p>{words.share.dialog.description}</p>
    {#if notice?.kind === 'failed'}
      {@render refused(notice.fault)}
    {/if}
    <Input
      id={GRANTEE_FIELD}
      label={words.share.dialog.label}
      autofocus
      required
      error={attempted && grantee.trim() === '' ? words.share.dialog.empty : ''}
      bind:value={grantee}
    />
  </form>
  {#snippet footer()}
    <Button variant="secondary" onclick={() => (shareOpen = false)}
      >{words.share.dialog.cancel}</Button
    >
    <Button
      data-changes
      variant="secondary"
      disabled={share.isPending}
      onclick={() => submitShare('revoked')}>{words.share.dialog.revoke}</Button
    >
    <Button type="submit" form={shareFormId} variant="primary" disabled={share.isPending}
      >{words.share.dialog.submit}</Button
    >
  {/snippet}
</Modal>

<Modal bind:open={quarantineOpen} title={words.quarantine.dialog.title}>
  <form
    id={quarantineFormId}
    class="ib-memory-governance__form"
    novalidate
    onsubmit={confirmQuarantine}
  >
    <p class="ib-memory-governance__quote">
      {words.quarantine.dialog.quote(excerpt(quarantining?.content ?? '', QUOTE_LENGTH))}
    </p>
    <p>{words.quarantine.dialog.description}</p>
    {#if notice?.kind === 'failed'}
      {@render refused(notice.fault)}
    {/if}
    <Textarea
      id={REASON_FIELD}
      label={words.quarantine.dialog.reasonLabel}
      autofocus
      required
      error={attempted && reason.trim() === '' ? words.quarantine.dialog.empty : ''}
      rows={3}
      bind:value={reason}
    />
  </form>
  {#snippet footer()}
    <Button variant="secondary" onclick={() => (quarantineOpen = false)}
      >{words.quarantine.dialog.cancel}</Button
    >
    <Button type="submit" form={quarantineFormId} variant="danger" disabled={quarantine.isPending}
      >{words.quarantine.dialog.confirm}</Button
    >
  {/snippet}
</Modal>

<style>
  .ib-memory-governance__form {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
  }

  /* A memory can be one long word, such as an address. */
  .ib-memory-governance__quote {
    overflow-wrap: anywhere;
  }

  .ib-memory-governance__title {
    margin: 0;
    font-weight: 600;
  }

  .ib-memory-governance__body {
    margin: var(--cinder-space-1) 0;
  }
</style>
