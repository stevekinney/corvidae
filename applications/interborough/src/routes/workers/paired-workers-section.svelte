<script lang="ts">
  /**
   * The "Paired Workers" section of the Workers page (COR-3264): the Workers a person paired with
   * Interborough on its own computer, the dialog that pairs one, and the confirmation that ends
   * one's access. It draws the host's enrollment records and says nothing of presence, because no
   * record of one says anything about it.
   *
   * It keeps its own reads rather than the page's queries. Each `list` is numbered as it is asked
   * for and an answer is drawn only when no newer one has been, and none asked for before an access
   * was removed is drawn after it, so a Worker whose access is gone is never shown as having it.
   */
  import {
    Alert,
    Button,
    ConfirmDialog,
    SectionHeading,
    Skeleton,
    Text,
  } from '@lostgradient/cinder';
  import { WorkerList } from '@lostgradient/execution-controls/workers';
  import Ban from '@lucide/svelte/icons/ban';
  import Plus from '@lucide/svelte/icons/plus';
  import { createQuery } from '@tanstack/svelte-query';
  import { onDestroy, onMount, tick, untrack } from 'svelte';

  import { getConnection } from '~/src/application/connection.svelte.ts';
  import { getHostSession } from '~/src/lib/host-session.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import PairWorkerDialog from './pair-worker-dialog.svelte';
  import {
    browserClock,
    confirmationText,
    isForbidden,
    LIST_POLL_MILLISECONDS,
    listEnrolledWorkers,
    pairedListCopy,
    pairedWorkerRows,
    REMOVE_ACCESS_ACTION,
    revokeWorker,
    withinLimit,
    type EnrolledWorker,
    type PairingClock,
  } from './paired-workers-data.ts';
  import { PAIRED_WORKER_COPY, UNPAIR_COMMAND } from './worker-copy.ts';

  interface Props {
    /** The time to go by; a test hands in its own. */
    readonly clock?: PairingClock;
  }

  let { clock = browserClock }: Props = $props();

  const copy = PAIRED_WORKER_COPY;

  /** What came of a removal, said above the list until it is dismissed. */
  type Notice =
    | { readonly kind: 'removed' }
    | {
        readonly kind: 'said';
        readonly variant: 'info' | 'warning' | 'danger';
        readonly text: string;
      };

  let section: HTMLElement | undefined;
  /** What was last read; `undefined` until something was. */
  let workers = $state.raw<readonly EnrolledWorker[]>();
  let trouble = $state<'failed' | 'forbidden'>();
  let notice = $state<Notice>();
  let pairing = $state.raw<{ readonly trigger: HTMLElement | null }>();
  let removal = $state.raw<{
    readonly worker: EnrolledWorker;
    readonly trigger: HTMLElement | null;
  }>();
  let removalOpen = $state(false);
  let removalBusy = $state(false);

  let asked = 0;
  let drawn = 0;
  let gone = false;
  let stopPolling = (): void => {};

  // Whether the caller may change anything; a session the host does not answer is not held back,
  // because the host refuses the write itself.
  const session = createQuery(
    () => ({
      queryKey: queryKeys.hostSession(),
      queryFn: ({ signal }) => getHostSession({ signal }),
      retry: false,
    }),
    undefined,
  );
  const canWrite = $derived(
    session.data === undefined || session.data.scopes.includes('settings:write'),
  );

  const rows = $derived(
    pairedWorkerRows(
      workers ?? [],
      canWrite
        ? { id: REMOVE_ACCESS_ACTION, label: copy.removeAccess, destructive: true, icon: ban }
        : undefined,
    ),
  );

  /** Reads the list now, draws it when it is the newest answer, and puts off the next read. */
  async function readList(): Promise<readonly EnrolledWorker[]> {
    asked += 1;
    const mine = asked;
    stopPolling();
    stopPolling = clock.after(LIST_POLL_MILLISECONDS, refresh);
    try {
      const answer = await withinLimit(clock, listEnrolledWorkers);
      if (draws(mine)) {
        workers = answer;
        trouble = undefined;
      }
      return answer;
    } catch (error) {
      if (draws(mine)) {
        trouble = isForbidden(error) ? 'forbidden' : 'failed';
        if (trouble === 'forbidden') workers = undefined;
      }
      throw error;
    }
  }

  /** Reads the list now and answers one Worker of it. */
  async function readWorker(installationId: string): Promise<EnrolledWorker | undefined> {
    const listed = await readList();
    return listed.find((each) => each.installationId === installationId);
  }

  /** Whether the answer to the read numbered `mine` is the newest, which makes it the one drawn. */
  function draws(mine: number): boolean {
    if (gone || mine <= drawn) return false;
    drawn = mine;
    return true;
  }

  /** Reads the list for the page alone: what went wrong is already on it. */
  function refresh(): void {
    if (gone) return;
    readList().catch(() => {});
  }

  function rowButton(installationId: string): HTMLElement | null {
    const row = section?.querySelector(`[data-worker="${CSS.escape(installationId)}"]`);
    return (
      [...(row?.querySelectorAll('button') ?? [])].find(
        (button) => button.textContent?.trim() === copy.removeAccess,
      ) ?? null
    );
  }

  /** Focus goes back to what opened a dialog; when that is gone, to the heading of the section. */
  async function keepFocus(): Promise<void> {
    await tick();
    const focused = document.activeElement;
    if (gone || (focused !== null && focused !== document.body)) return;
    const heading = section?.querySelector<HTMLElement>('h2');
    heading?.setAttribute('tabindex', '-1');
    heading?.focus();
  }

  function openPairing(event: MouseEvent): void {
    notice = undefined;
    pairing = { trigger: event.currentTarget instanceof HTMLElement ? event.currentTarget : null };
  }

  function openRemoval(installationId: string): void {
    const worker = workers?.find((each) => each.installationId === installationId);
    if (worker !== undefined) confirmRemoval(worker);
  }

  function confirmRemoval(worker: EnrolledWorker): void {
    notice = undefined;
    removal = { worker, trigger: rowButton(worker.installationId) };
    removalBusy = false;
    removalOpen = true;
  }

  function pairingClosed(remove?: EnrolledWorker): void {
    pairing = undefined;
    if (remove === undefined) void keepFocus();
    else confirmRemoval(remove);
  }

  /** Removes access from the Worker the dialog opened on, only while the host still tells the same of it. */
  async function removeAccess(): Promise<void> {
    if (removal === undefined || removalBusy) return;
    removalBusy = true;
    const outcome = await outcomeOf(removal.worker);
    if (gone) return;
    notice = outcome;
    // The row is redrawn first, so focus is not handed to a button that is about to go.
    await tick();
    removalOpen = false;
  }

  async function outcomeOf(opened: EnrolledWorker): Promise<Notice> {
    const { installationId } = opened;
    let fresh: EnrolledWorker | undefined;
    try {
      fresh = await readWorker(installationId);
    } catch {
      return { kind: 'said', variant: 'warning', text: copy.removal.unchecked };
    }
    if (fresh === undefined) return { kind: 'said', variant: 'info', text: copy.removal.absent };
    if (fresh.state === 'revoked') {
      return { kind: 'said', variant: 'info', text: copy.removal.already };
    }
    if (
      fresh.generation !== opened.generation ||
      fresh.state !== opened.state ||
      fresh.label !== opened.label
    ) {
      return { kind: 'said', variant: 'warning', text: copy.removal.changed(opened.label) };
    }
    // The page was left, or belongs to someone else now, while the list was read.
    if (gone) return { kind: 'said', variant: 'warning', text: copy.removal.unchecked };
    try {
      await withinLimit(clock, (signal) => revokeWorker(installationId, signal));
    } catch {
      try {
        const after = await readWorker(installationId);
        if (after?.state === 'revoked') return { kind: 'removed' };
      } catch {
        // Nothing says that access is gone, so the page does not either.
      }
      return { kind: 'said', variant: 'danger', text: copy.removal.failed };
    }
    // Every read asked for so far may have been answered before the removal.
    drawn = asked;
    workers = workers?.map((each) =>
      each.installationId === installationId ? { ...each, state: 'revoked' } : each,
    );
    refresh();
    return { kind: 'removed' };
  }

  onMount(refresh);
  onDestroy(() => {
    gone = true;
    stopPolling();
  });

  const connection = getConnection();
  let wasUnreachable = false;
  $effect(() => {
    const unreachable = connection.unreachable;
    if (wasUnreachable && !unreachable) untrack(refresh);
    wasUnreachable = unreachable;
  });
</script>

{#snippet ban()}<Ban size={16} aria-hidden="true" />{/snippet}
{#snippet plus()}<Plus size={16} aria-hidden="true" />{/snippet}
{#snippet pairButton()}
  <Button leadingIcon={plus} onclick={openPairing}>{copy.pair}</Button>
{/snippet}
{#snippet again()}
  <Button variant="secondary" size="sm" onclick={refresh}>{copy.tryAgain}</Button>
{/snippet}

<section bind:this={section} class="ib-paired-workers" aria-label={copy.title}>
  <SectionHeading
    title={copy.title}
    description={copy.description}
    {...canWrite && workers !== undefined && workers.length > 0 ? { actions: pairButton } : {}}
  />

  {#if notice !== undefined}
    <Alert
      variant={notice.kind === 'removed' ? 'success' : notice.variant}
      dismissible
      onDismiss={() => {
        notice = undefined;
        void keepFocus();
      }}
    >
      {#if notice.kind === 'removed'}
        Access removed. On its computer, from your Corvidae folder, run
        <Text variant="code" dir="ltr" class="ib-paired-workers__command">{UNPAIR_COMMAND}</Text> and
        press Enter if it asks for a revocation code.
      {:else}
        {notice.text}
      {/if}
    </Alert>
  {/if}

  {#if trouble === 'forbidden'}
    <Text>{copy.forbidden}</Text>
  {:else}
    {#if trouble === 'failed'}
      <Alert variant="warning" actions={again}>
        {workers === undefined ? copy.readFailed : copy.refreshFailed}
      </Alert>
    {/if}
    {#if workers !== undefined}
      <WorkerList
        label={copy.title}
        workers={rows}
        copy={pairedListCopy}
        unreportedVisible={false}
        onAction={(installationId) => openRemoval(installationId)}
        {...canWrite
          ? {
              emptyDescription: copy.emptyDescription,
              emptyAction: { key: 'pair', label: copy.pair, icon: plus, onclick: openPairing },
            }
          : {}}
      />
    {:else if trouble === undefined}
      <Skeleton variant="grouped" rows={2} delay={300} label={copy.loading} />
    {/if}
    {#if !canWrite}<Text class="ib-paired-workers__note">{copy.readOnly}</Text>{/if}
  {/if}
</section>

{#if pairing !== undefined}
  <PairWorkerDialog
    {clock}
    {readList}
    onWrite={refresh}
    onClosed={pairingClosed}
    triggerRef={pairing.trigger}
  />
{/if}

{#if removal !== undefined}
  {const worker = $derived(removal.worker)}
  <ConfirmDialog
    bind:open={removalOpen}
    title={copy.removal.title(worker.label)}
    description={copy.removal.body}
    confirmLabel={copy.removeAccess}
    confirmIcon={ban}
    destructive
    typeToConfirm={confirmationText(worker.installationId)}
    typeToConfirmLabel={copy.removal.typeLabel(confirmationText(worker.installationId))}
    closeOnConfirm={false}
    busy={removalBusy}
    busyLabel={copy.removal.busy}
    triggerRef={removal.trigger}
    onConfirm={() => void removeAccess()}
    onExitComplete={() => {
      removal = undefined;
      void keepFocus();
    }}
  >
    {#snippet options()}
      <Text>
        {copy.removal.installation}
        <Text variant="code" dir="ltr" class="ib-paired-workers__identifier"
          >{worker.installationId}</Text
        >
      </Text>
    {/snippet}
  </ConfirmDialog>
{/if}

<style>
  .ib-paired-workers {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-3);
    min-width: 0;
    margin-block-start: var(--cinder-space-6);
  }

  .ib-paired-workers :global(.ib-paired-workers__note) {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }

  .ib-paired-workers :global(.ib-paired-workers__command),
  :global(.ib-paired-workers__identifier) {
    overflow-wrap: anywhere;
  }
</style>
