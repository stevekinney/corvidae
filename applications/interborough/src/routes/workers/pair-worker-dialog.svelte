<script lang="ts">
  /**
   * The dialog that pairs a Worker on this computer (COR-3264): name it, get a one-time code, and
   * wait for a Worker to use it. The section mounts it to open it.
   *
   * The code is a secret with one home, `code` below. It is held only while it is on screen: every
   * way out of that state goes through `go` or `leave`, which drop it. It is never in a query, a
   * store, the address, storage, a log or an announcement, so none of the words announced here are
   * near it.
   *
   * Two answers can cross. `round` counts what the dialog is waiting for, and an answer to an
   * earlier one is ignored, so a late `get` cannot bring back a code that was cancelled.
   */
  import {
    Alert,
    Button,
    CodeBlock,
    CopyButton,
    Input,
    Modal,
    Spinner,
    Text,
    VisuallyHidden,
  } from '@lostgradient/cinder';
  import Ban from '@lucide/svelte/icons/ban';
  import { flushSync, onDestroy } from 'svelte';

  import { clockTime } from '~/src/lib/format/clock.ts';
  import {
    cancelOutcome,
    cancelPairingCode,
    createPairingCode,
    EXPIRING_MILLISECONDS,
    isForbidden,
    isNotFound,
    isPairingUnavailable,
    pairCommand,
    PAIRING_POLL_MILLISECONDS,
    readPairingCode,
    withinLimit,
    type EnrolledWorker,
    type PairingClock,
    type PairingCode,
  } from './paired-workers-data.ts';
  import ShownCommand from './shown-command.svelte';
  import { PAIRED_WORKER_COPY, UNPAIR_COMMAND, WORKER_COMMAND } from './worker-copy.ts';

  interface Props {
    readonly clock: PairingClock;
    /** Reads the list now, for the section and for the caller. */
    readonly readList: () => Promise<readonly EnrolledWorker[]>;
    /** Called when the host has answered, or not answered, a change this dialog asked for. */
    readonly onWrite: () => void;
    /** Called once the dialog is gone, with the Worker whose access should be removed, if one. */
    readonly onClosed: (remove?: EnrolledWorker) => void;
    /** What opened the dialog, which gets focus back. */
    readonly triggerRef: HTMLElement | null;
  }

  let { clock, readList, onWrite, onClosed, triggerRef }: Props = $props();

  const copy = PAIRED_WORKER_COPY.pairing;

  type Step =
    | { readonly kind: 'name' | 'creating' | 'create-failed' }
    | { readonly kind: 'unavailable' | 'forbidden' | 'cancelled' | 'code' }
    /** Both wait for a `cancel`: one a person asked for, and one because the code's time was up. */
    | { readonly kind: 'cancelling' | 'checking' }
    /** `answered` when the host said what became of the code. */
    | { readonly kind: 'expired'; readonly answered: boolean }
    /** `known` while the Worker that used the code can be read. */
    | { readonly kind: 'used'; readonly known: boolean }
    | { readonly kind: 'paired'; readonly worker: EnrolledWorker }
    | { readonly kind: 'unfinished' | 'removed' }
    /** `purpose` is what the cancel was for, which "Try again" goes on to do. */
    | { readonly kind: 'cancel-failed'; readonly purpose: 'close' | 'create' };

  let open = $state(true);
  let step = $state<Step>({ kind: 'name' });
  let name = $state('');
  let nameError = $state<string>();
  /** The secret. Only the `code` step has one. */
  let code = $state<string>();
  /** What can be shown and asked about the newest code without the code. */
  let issued = $state<Pick<PairingCode, 'codeId' | 'expiresAt'> & { readonly command: string }>();
  let now = $state(0);
  let checkFailing = $state(false);
  /** The copy that failed last, whose button says so. */
  let copyFailed = $state<'set-up' | 'pair' | 'code'>();

  /**
   * Whose code is on screen. Not `$state`, because a component being destroyed reads the value a
   * `$state` had before the change that destroys it, and so would cancel a code already let go of.
   */
  let shownCodeId: string | undefined;
  let round = 0;
  let removing: EnrolledWorker | undefined;
  const timers = new Set<() => void>();
  const formId = $props.id();

  const left = $derived(Math.max(0, (issued?.expiresAt ?? 0) - now));
  const expiring = $derived(left <= EXPIRING_MILLISECONDS);
  const form = $derived(
    step.kind === 'name' || step.kind === 'creating' || step.kind === 'create-failed',
  );
  const title = $derived(
    step.kind === 'code'
      ? copy.titleFor(name.trim())
      : step.kind === 'paired'
        ? copy.pairedTitle
        : copy.title,
  );
  /** The one sentence of a step that is only a sentence. */
  const sentence = $derived.by(() => {
    switch (step.kind) {
      case 'unavailable':
        return copy.unavailable;
      case 'forbidden':
        return copy.forbidden;
      case 'cancelled':
        return copy.cancelled;
      case 'cancelling':
        return copy.cancelling;
      case 'checking':
        return copy.checking;
      case 'expired':
        return step.answered ? copy.expired : copy.expiredUnknown;
      case 'used':
        return step.known ? copy.finishing : copy.usedUnknown;
      case 'paired':
        return copy.compare;
      case 'unfinished':
        return copy.unfinished;
      case 'removed':
        return copy.removed;
      case 'cancel-failed':
        return copy.cancelFailed(clockTime(issued?.expiresAt ?? 0));
      default:
        return undefined;
    }
  });
  const offersNewCode = $derived(
    step.kind === 'cancelled' ||
      step.kind === 'expired' ||
      step.kind === 'unfinished' ||
      (step.kind === 'code' && expiring),
  );
  /** While a `cancel` is on its way there is nothing to press, and the dialog cannot be left. */
  const held = $derived(step.kind === 'cancelling' || step.kind === 'checking');
  const offersClose = $derived(sentence !== undefined && !held && step.kind !== 'cancel-failed');

  /** The time as "4:09". */
  function countdown(milliseconds: number): string {
    const seconds = Math.ceil(milliseconds / 1_000);
    return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;
  }

  function stopTimers(): void {
    for (const stop of timers) stop();
    timers.clear();
  }

  /** Waits only as long as this round lasts. */
  function after(milliseconds: number, run: () => void): void {
    const stop = clock.after(milliseconds, () => {
      timers.delete(stop);
      run();
    });
    timers.add(stop);
  }

  /** Lets go of the code and of everything the dialog was waiting for. */
  function leave(): number {
    code = undefined;
    shownCodeId = undefined;
    stopTimers();
    checkFailing = false;
    copyFailed = undefined;
    round += 1;
    return round;
  }

  function go(next: Step): number {
    const mine = leave();
    step = next;
    return mine;
  }

  function close(): void {
    leave();
    open = false;
  }

  async function create(): Promise<void> {
    if (step.kind === 'creating') return;
    const label = name.trim();
    nameError = label === '' ? copy.nameMissing : label.length > 128 ? copy.nameTooLong : undefined;
    if (nameError !== undefined) return;
    const mine = go({ kind: 'creating' });
    let made: PairingCode;
    try {
      made = await createPairingCode(label);
    } catch (error) {
      onWrite();
      if (mine !== round) return;
      if (isPairingUnavailable(error)) go({ kind: 'unavailable' });
      else go({ kind: isForbidden(error) ? 'forbidden' : 'create-failed' });
      return;
    }
    if (mine !== round) {
      // Nobody is left to use it.
      abandon(made.codeId);
      return;
    }
    onWrite();
    const shown = go({ kind: 'code' });
    issued = { codeId: made.codeId, expiresAt: made.expiresAt, command: pairCommand(made) };
    code = made.code;
    shownCodeId = made.codeId;
    repeat(() => checkCode(shown, made.codeId));
    // Last, because a code that is already out of time by this clock ends the round.
    countDown();
  }

  /** Cancels a code nobody is waiting on. Unanswered, it expires. */
  function abandon(codeId: string): void {
    cancelPairingCode(codeId).then(onWrite, onWrite);
  }

  /** Goes by the page's clock, and expires the code when its time is up. */
  function countDown(): void {
    now = clock.now();
    if (left <= 0) void expire();
    else after(left % 1_000 || 1_000, countDown);
  }

  /** Asks again every two seconds, but never while the last answer is still awaited. */
  function repeat(request: () => Promise<void>, start?: 'at once'): void {
    let asking = false;
    const tick = (): void => {
      after(PAIRING_POLL_MILLISECONDS, tick);
      if (asking) return;
      asking = true;
      void request().finally(() => (asking = false));
    };
    if (start === 'at once') tick();
    else after(PAIRING_POLL_MILLISECONDS, tick);
  }

  async function checkCode(mine: number, codeId: string): Promise<void> {
    try {
      const standing = await withinLimit(clock, (signal) => readPairingCode(codeId, signal));
      if (mine !== round) return;
      checkFailing = false;
      if (standing.state === 'used') followInstallation(standing.installationId);
      else if (standing.state === 'expired') await expire();
    } catch (error) {
      if (mine !== round) return;
      if (isNotFound(error)) go({ kind: 'cancelled' });
      else if (isForbidden(error)) go({ kind: 'forbidden' });
      else checkFailing = true;
    }
  }

  /** Waits for the Worker that used the code, which only its own identifier names. */
  function followInstallation(installationId: string | undefined): void {
    const mine = go({ kind: 'used', known: installationId !== undefined });
    if (installationId === undefined) return;
    const look = async (): Promise<void> => {
      let workers: readonly EnrolledWorker[];
      try {
        workers = await readList();
      } catch {
        if (mine === round) step = { kind: 'used', known: false };
        return;
      }
      if (mine !== round) return;
      const worker = workers.find((each) => each.installationId === installationId);
      if (worker?.state === 'active') go({ kind: 'paired', worker });
      else if (worker?.state === 'expired') go({ kind: 'unfinished' });
      else if (worker?.state === 'revoked') go({ kind: 'removed' });
      else step = { kind: 'used', known: true };
    };
    repeat(look, 'at once');
  }

  /** Cancels the newest code, whose answer says whether a Worker got there first. */
  async function takeBack(
    kind: 'cancelling' | 'checking',
  ): Promise<'gone' | 'used' | 'unknown' | 'ignored'> {
    const mine = go({ kind });
    const codeId = issued?.codeId;
    if (codeId === undefined) return 'gone';
    const outcome = await cancelOutcome(clock, codeId);
    onWrite();
    if (mine !== round) return 'ignored';
    if (outcome !== 'used') return outcome;
    let installationId: string | undefined;
    try {
      const standing = await withinLimit(clock, (signal) => readPairingCode(codeId, signal));
      if (standing.state === 'used') installationId = standing.installationId;
    } catch {
      // The code was used, and that is all the page can say.
    }
    if (mine !== round) return 'ignored';
    followInstallation(installationId);
    return 'used';
  }

  async function expire(): Promise<void> {
    const outcome = await takeBack('checking');
    if (outcome === 'gone' || outcome === 'unknown') {
      go({ kind: 'expired', answered: outcome === 'gone' });
    }
  }

  async function cancelThen(purpose: 'close' | 'create'): Promise<void> {
    const expired = step.kind === 'expired';
    const outcome = await takeBack('cancelling');
    if (outcome === 'gone') {
      if (purpose === 'create') await create();
      else close();
    } else if (outcome === 'unknown') {
      if (expired) {
        go({ kind: 'expired', answered: false });
      } else {
        go({ kind: 'cancel-failed', purpose });
        countDown();
      }
    }
  }

  function newCode(): void {
    // What became of these codes is not known, so they are taken back before another is made.
    if (step.kind === 'code' || (step.kind === 'expired' && !step.answered)) {
      void cancelThen('create');
    } else {
      void create();
    }
  }

  /** Escape or the close button. The dialog is `open` until this says otherwise. */
  function dismissed(): void {
    if (step.kind === 'code') void cancelThen('close');
    else if (!held) close();
  }

  /** The page may be kept and shown again, so nothing is left of the dialog for that. */
  function pageHidden(): void {
    leave();
    onClosed();
    flushSync();
  }

  onDestroy(() => {
    const codeId = shownCodeId;
    leave();
    if (codeId !== undefined) abandon(codeId);
  });
</script>

<svelte:window onpagehide={pageHidden} />

{#snippet ban()}<Ban size={16} aria-hidden="true" />{/snippet}

<!-- The button is on the heading's line, so that what it says when it fails is under it and is on
  screen wherever the button was. -->
{#snippet copyable(
  which: 'set-up' | 'pair' | 'code',
  heading: string,
  value: string,
  label: string,
  copiedLabel: string,
)}
  <div class="ib-pair-worker__heading">
    <Text>{heading}</Text>
    <CopyButton
      {value}
      {label}
      {copiedLabel}
      onError={() => (copyFailed = which)}
      onCopiedChange={(copied) => (copyFailed = copied ? undefined : copyFailed)}
    />
  </div>
  <div role="status">
    {#if copyFailed === which}<Text class="ib-pair-worker__failure">{copy.copyFailed}</Text>{/if}
  </div>
  <!-- A command and a code read left to right whichever way the page does. -->
  <div dir="ltr"><CodeBlock code={value} wrap /></div>
{/snippet}

<Modal
  bind:open={() => open, () => {}}
  {title}
  {triggerRef}
  class="ib-pair-worker"
  dismissOnBackdropClick={false}
  dismissOnEscape={!held}
  closeButtonVisible={!held}
  onDismiss={dismissed}
  onExitComplete={() => onClosed(removing)}
>
  <div class="ib-pair-worker__body" data-testid="pair-worker" data-step={step.kind}>
    <!-- Always here, so a step that is reached while the person is in the terminal is announced. -->
    <div
      role="status"
      class="ib-pair-worker__sentence"
      data-silent={sentence === undefined ? '' : undefined}
    >
      {#if held}
        <!-- The sentence says it, so the spinner, a status of its own, says nothing. -->
        <span class="ib-pair-worker__spinner" aria-hidden="true"><Spinner size="sm" /></span>
      {/if}
      {#if sentence !== undefined}<Text>{sentence}</Text>{/if}
    </div>
    {#if form}
      <form
        id={formId}
        class="ib-pair-worker__body"
        novalidate
        onsubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <Text>{copy.place}</Text>
        <Input
          id={`${formId}-name`}
          label={copy.name}
          description={copy.nameHelp}
          bind:value={name}
          {...nameError === undefined ? {} : { error: nameError }}
          oninput={() => (nameError = undefined)}
          readonly={step.kind === 'creating'}
          autocomplete="off"
          data-cinder-initial-focus
        />
      </form>
      {#if step.kind === 'create-failed'}
        <Alert variant="danger">{copy.createFailed}</Alert>
      {/if}
    {:else if step.kind === 'code' && code !== undefined && issued !== undefined}
      <Text>{copy.where}</Text>
      <div class="ib-pair-worker__step">
        {@render copyable(
          'set-up',
          copy.setUp,
          `${WORKER_COMMAND} init`,
          copy.copySetUp,
          copy.commandCopied,
        )}
      </div>
      <div class="ib-pair-worker__step">
        {@render copyable('pair', copy.start, issued.command, copy.copyPair, copy.commandCopied)}
      </div>
      <div class="ib-pair-worker__step" data-pairing-code>
        {@render copyable('code', copy.paste, code, copy.copyCode, copy.codeCopied)}
        <Text class="ib-pair-worker__note">{copy.warning}</Text>
      </div>
      <div class="ib-pair-worker__status">
        <Text class="ib-pair-worker__time">{copy.expiresIn(countdown(left))}</Text>
        <!-- The time above says it to the eye. -->
        <VisuallyHidden role="status">{expiring ? copy.expiring : ''}</VisuallyHidden>
        <div role="status">
          <Text>{checkFailing ? copy.checkFailing : copy.waiting}</Text>
        </div>
      </div>
      <Text class="ib-pair-worker__note">
        If the command stops with an error, do what it says. If it says to run unpair first, run
        <ShownCommand command={UNPAIR_COMMAND} />, press Enter if it asks for a revocation code,
        then run step 2 again.
      </Text>
    {:else if step.kind === 'paired'}
      <div dir="ltr"><CodeBlock code={step.worker.installationId} wrap /></div>
      <Text>{copy.mismatch}</Text>
    {/if}
  </div>

  {#snippet footer()}
    {#if form}
      <Button variant="secondary" onclick={close}>{copy.cancel}</Button>
      <Button
        type="submit"
        form={formId}
        variant="primary"
        loading={step.kind === 'creating'}
        loadingStatus={copy.creating}
      >
        {step.kind === 'creating'
          ? copy.creating
          : step.kind === 'create-failed'
            ? PAIRED_WORKER_COPY.tryAgain
            : copy.create}
      </Button>
    {:else if step.kind === 'code'}
      <Button variant="secondary" onclick={() => void cancelThen('close')}>
        {copy.cancelCode}
      </Button>
    {:else if step.kind === 'paired'}
      {const worker = $derived(step.worker)}
      <Button
        variant="ghost-danger"
        leadingIcon={ban}
        onclick={() => {
          removing = worker;
          close();
        }}
      >
        {PAIRED_WORKER_COPY.removeAccess}
      </Button>
      <Button variant="primary" onclick={close}>{copy.done}</Button>
    {:else if step.kind === 'cancel-failed'}
      {const purpose = $derived(step.purpose)}
      <Button variant="secondary" onclick={close}>{copy.closeAnyway}</Button>
      <Button variant="primary" onclick={() => void cancelThen(purpose)}>
        {PAIRED_WORKER_COPY.tryAgain}
      </Button>
    {:else if offersClose}
      <Button variant="secondary" onclick={close}>{copy.close}</Button>
    {:else if held}
      <!-- The room the buttons had, so the dialog keeps its foot while there are none. -->
      <div class="ib-pair-worker__held"></div>
    {/if}
    {#if offersNewCode}
      <Button variant={step.kind === 'code' ? 'secondary' : 'primary'} onclick={newCode}>
        {copy.newCode}
      </Button>
    {/if}
  {/snippet}
</Modal>

<style>
  .ib-pair-worker__body,
  .ib-pair-worker__step,
  .ib-pair-worker__status {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .ib-pair-worker__body {
    gap: var(--cinder-space-4);
  }

  .ib-pair-worker__step {
    gap: var(--cinder-space-2);
  }

  .ib-pair-worker__status {
    gap: var(--cinder-space-1);
  }

  .ib-pair-worker__heading {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--cinder-space-2);
  }

  .ib-pair-worker__sentence {
    display: flex;
    align-items: baseline;
    gap: var(--cinder-space-2);
  }

  .ib-pair-worker__spinner {
    align-self: center;
    display: inline-flex;
  }

  .ib-pair-worker__held {
    min-block-size: var(--cinder-control-height-md);
  }

  .ib-pair-worker__body :global(.ib-pair-worker__note) {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }

  .ib-pair-worker__body :global(.ib-pair-worker__time) {
    font-variant-numeric: tabular-nums;
  }

  /* An empty announcement region takes back the column's gap, and stays where a reader hears it.
     Not by `:empty`: the space between its two blocks is text. */
  .ib-pair-worker__sentence[data-silent] {
    margin-block-end: calc(var(--cinder-space-4) * -1);
  }

  .ib-pair-worker__step > :empty {
    margin-block-end: calc(var(--cinder-space-2) * -1);
  }
</style>
