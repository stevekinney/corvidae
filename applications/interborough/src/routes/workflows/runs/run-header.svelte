<script lang="ts">
  /**
   * The one header of a run's page: what ran (the run's title, or the agent or workflow's
   * identifier when the run has none), the run's one status with the day and time it started and how
   * long it took, a link to the chat, the goal or the schedule it belongs to, Run again where a run
   * of the workflow can be set up again, Cancel run as buttons of one size, and a More menu for
   * everything else a person does to a run: copy its ID, and, for a run the workflow engine holds,
   * suspend, resume, force a timeout, cancel, or restart it.
   *
   * It draws what it is given, and owns nothing but the confirmation of the two actions that cannot
   * be undone. The page owns the queries and the mutations (`run-engine.svelte.ts`), and passes
   * `onAction` and `onRestart` in.
   */
  import {
    Button,
    ConfirmDialog,
    copyToClipboard,
    Dropdown,
    PageHeader,
    VisuallyHidden,
    type StatusDotWordLabel,
  } from '@lostgradient/cinder';
  import type { WorkflowState } from '@lostgradient/weft';
  import { Copy, Ellipsis, MessageSquare, Play, RefreshCw, RotateCcw } from '@lucide/svelte';

  import { RUN_DETAIL_COPY, RUN_PAGE_COPY } from '~/src/application/copy/runs.ts';
  import { TASK_COPY } from '~/src/application/copy/tasks.ts';
  import { showFault, showToast } from '~/src/application/toast-host.svelte';
  import type { TaskCancelAnswer, TaskCancelReceipt, TaskView } from '~/src/lib/bureau-tasks.ts';
  import { dayStamp, utcStamp } from '~/src/lib/format/clock.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import type { ScopeGate } from '~/src/lib/scopes.svelte.ts';
  import StatusLabel from '~/src/lib/status-label.svelte';
  import {
    actionConfirmTier,
    actionLabel,
    availableActions,
    isTerminalStatus,
    type WorkflowContextualAction,
  } from '../detail/workflow-status.ts';
  import RunCancel from './run-cancel.svelte';
  import RunCancelNote from './run-cancel-note.svelte';
  import { tookWords } from './run-durations.ts';
  interface RunHeaderProps {
    runId: string;
    /** What the run is called, or the agent's name or the workflow's type; `undefined` names the run only. */
    title: string | undefined;
    /**
     * Whether `title` is an identifier (an agent's name, a workflow's type), which is set in code.
     * A title a person gave (a chat's, a schedule's) is set as text.
     */
    titleIsIdentifier?: boolean;
    /** Said in place of the title when there is none. */
    fallbackTitle: string;
    /** The run's one status word, with its qualifier if it has one; `undefined` while nothing has said. */
    status: StatusDotWordLabel | undefined;
    /** When the run started, in milliseconds, and how long it took once it is over. */
    startedAt?: number | undefined;
    /** Whether the day and time are said; off when `phrases` say how long ago the run started (row 54l). */
    showStamp?: boolean;
    tookMilliseconds?: number | undefined;
    /** What the duration is called: "took" for a run that finished, "ran" for one that was canceled. */
    tookWord?: 'took' | 'ran';
    /** The Bureau's task, when the run is one: it owns Cancel run. */
    task?: TaskView | undefined;
    /**
     * Whether the task's Cancel run is in the header. Off while the page docks a message bar, which
     * holds Cancel run beside Send instead (rows 06b, 54l).
     */
    cancelInHeader?: boolean;
    /**
     * The parts of the status line after the day, the time and the duration ("12 s so far",
     * "waiting 4 min", "needs your approval to continue"), each set off by a comma.
     */
    phrases?: readonly string[] | undefined;
    /** The signals a run waits for, said after the phrases as "waiting for signal" and each name in code. */
    waitingForSignals?: readonly string[] | undefined;
    /**
     * What the engine's Cancel asks, in place of the generic words, when the run is in a step:
     * which step, what is kept and what will not run (row 54q).
     */
    cancelDescription?: string | undefined;
    /** Where a failed run failed ("at step 2 of 4"), said right after the status word. */
    stepNote?: string | undefined;
    /** A short phrase after the status, such as "answer sent, undo for 5 s" while an answer can be undone. */
    note?: string | undefined;
    /** What the run waits for its Worker for, said under the status line (COR-3671). */
    waiting?: string | undefined;
    /**
     * Whether Cancel run is a button of its own for a run only the workflow engine holds, in place
     * of the engine's Cancel in More: a run that waits for a signal offers nothing else to do.
     */
    cancelRun?: boolean;
    /** Where Open chat goes, and what it says. */
    chat?: { readonly href: string; readonly label: string } | undefined;
    /** Where Open goal or Open schedule goes, for a run that belongs to one, and what it says. */
    owner?: { readonly href: string; readonly label: string } | undefined;
    /**
     * Run again: where it goes (a new chat, or the page that sets up another run of the workflow),
     * or `onRun` when it starts the schedule's run now. While `blocked` (no model provider is
     * connected and the run needs one) it is `aria-disabled`, and a link to Settings › Models beneath
     * it says why, tied to it by `aria-describedby`.
     */
    runAgain?:
      | {
          readonly href?: string | undefined;
          readonly onRun?: (() => void) | undefined;
          readonly blocked?: boolean | undefined;
          readonly busy?: boolean | undefined;
        }
      | undefined;
    /**
     * Retry from this step, the primary action of a failed run of a workflow file (row 54z): it runs
     * the run again in place from the step it failed at. Held while `gate` says the scope is missing.
     */
    retry?:
      | {
          readonly onRetry: () => void;
          readonly busy?: boolean | undefined;
          readonly gate?: ScopeGate | undefined;
        }
      | undefined;
    /** Which version Retry from this step and Run again run on, said under the status line. */
    besideButtons?: string | undefined;
    /** The engine's status of the run, when the engine holds it: it sets the actions in More. */
    engineStatus?: WorkflowState['status'] | undefined;
    /** The action being carried out, which disables the others. */
    pendingAction?: WorkflowContextualAction | null | undefined;
    /** Whether `workflows:write` is held. */
    actionGate?: ScopeGate | undefined;
    onAction?: ((action: WorkflowContextualAction) => void) | undefined;
    onRestart?: (() => void) | undefined;
  }

  let {
    runId,
    title,
    titleIsIdentifier = true,
    fallbackTitle,
    status,
    startedAt,
    showStamp = true,
    tookMilliseconds,
    tookWord = 'took',
    task,
    cancelInHeader = true,
    phrases = [],
    waitingForSignals = [],
    stepNote,
    cancelDescription = undefined,
    note,
    waiting,
    cancelRun = false,
    chat,
    owner,
    runAgain,
    retry,
    besideButtons,
    engineStatus,
    pendingAction = null,
    actionGate = { disabled: false, title: undefined },
    onAction,
    onRestart,
  }: RunHeaderProps = $props();

  // The task's own Cancel run stops the run; the engine's cancel would be a second, different cancel
  // of the same run, so it is offered only when the run is no task.
  const engineActions = $derived(
    engineStatus === undefined || onAction === undefined
      ? []
      : availableActions(engineStatus).filter(
          (action) => (task === undefined && !cancelRun) || action !== 'cancel',
        ),
  );
  // The engine's cancel as a button of its own, when the page asks for one and the run can be canceled.
  const engineCancel = $derived(
    cancelRun &&
      task === undefined &&
      engineStatus !== undefined &&
      onAction !== undefined &&
      availableActions(engineStatus).includes('cancel'),
  );
  const canRestart = $derived(
    engineStatus !== undefined && onRestart !== undefined && isTerminalStatus(engineStatus),
  );

  // What the two buttons are described by: the sentence on their versions.
  const versionsId = $derived(besideButtons === undefined ? undefined : 'ib-run-versions');

  const signalWords = RUN_DETAIL_COPY.status.waitingForSignal;

  let confirming = $state<WorkflowContextualAction | null>(null);
  // Where a cancel stands is said under the title, in the status line, not among the actions.
  let cancelReceipt = $state<TaskCancelReceipt | undefined>(undefined);
  let cancelRejection = $state<TaskCancelAnswer['reason']>(undefined);
  let cancelFailure = $state<string | undefined>(undefined);

  function choose(action: WorkflowContextualAction): void {
    if (actionConfirmTier(action) === 'tier-2') {
      confirming = action;
      return;
    }
    onAction?.(action);
  }

  function confirmed(): void {
    if (confirming === null) return;
    onAction?.(confirming);
    confirming = null;
  }

  async function copyRunId(): Promise<void> {
    if (await copyToClipboard(runId)) {
      showToast(RUN_PAGE_COPY.runIdCopied);
    } else {
      showFault({ kind: 'not-supported', message: `${RUN_PAGE_COPY.runIdCopyFailed}.` });
    }
  }
</script>

{#snippet heading()}
  {#if title === undefined}{fallbackTitle}{:else if titleIsIdentifier}<code class="ib-identifier"
      >{title}</code
    >{:else}{title}{/if}
{/snippet}

{#snippet summary()}
  <span class="ib-fact-line"
    >{#if status !== undefined}<span
        ><StatusLabel word={status} />{#if stepNote !== undefined}{` ${stepNote}`}{/if}</span
      >{:else if stepNote !== undefined}<span>{stepNote}</span
      >{/if}{#if startedAt !== undefined && showStamp}{' '}<time
        datetime={new Date(startedAt).toISOString()}
        title={utcStamp(startedAt)}>{dayStamp(startedAt)}</time
      >{/if}{#if tookMilliseconds !== undefined}{' '}<span
        >{`${tookWord} ${tookWords(tookMilliseconds)}`}</span
      >{/if}{#each phrases as phrase (phrase)}{' '}<span>{phrase}</span
      >{/each}{#each waitingForSignals as signal (signal)}{' '}<span
        >{`${signalWords} `}<code class="ib-identifier">{signal}</code></span
      >{/each}{#if note !== undefined}{' '}<span>{note}</span>{/if}</span
  ><span class="ib-run__waiting" role="status" data-run-waiting>{waiting ?? ''}</span
  >{#if besideButtons !== undefined}<span
      id="ib-run-versions"
      class="ib-run__beside"
      data-run-beside>{besideButtons}</span
    >{/if}
{/snippet}

{#snippet actions()}
  <div class="ib-run__actions">
    {#if retry !== undefined}
      {@const retrying = retry}
      <Button
        variant="primary"
        label={RUN_DETAIL_COPY.instance.retryFromStep}
        title={retrying.gate?.title}
        disabled={retrying.gate?.disabled === true}
        loading={retrying.busy === true}
        aria-describedby={versionsId}
        onclick={() => retrying.onRetry()}
      >
        {#snippet leadingIcon()}<RefreshCw aria-hidden="true" size={16} />{/snippet}
      </Button>
    {/if}
    {#if chat !== undefined}
      <Button variant="secondary" href={router.href(chat.href)} label={chat.label}>
        {#snippet leadingIcon()}<MessageSquare aria-hidden="true" size={16} />{/snippet}
      </Button>
    {/if}
    {#if owner !== undefined}
      <Button variant="secondary" href={router.href(owner.href)} label={owner.label} />
    {/if}
    {#if runAgain !== undefined}
      {@const again = runAgain}
      <span class="ib-run__again">
        {#if again.blocked === true}
          <!-- Held: the link that says why is the header's caption under the actions (row 54f). -->
          <Button
            variant="secondary"
            label={RUN_DETAIL_COPY.runAgain}
            aria-disabled="true"
            aria-describedby="ib-run-again-blocked"
          >
            {#snippet leadingIcon()}<Play aria-hidden="true" size={16} />{/snippet}
          </Button>
        {:else if again.href !== undefined}
          {@const path = again.href}
          <Button
            variant="secondary"
            href={router.href(path)}
            label={RUN_DETAIL_COPY.runAgain}
            aria-describedby={versionsId}
          >
            {#snippet leadingIcon()}<Play aria-hidden="true" size={16} />{/snippet}
          </Button>
        {:else}
          <Button
            variant="secondary"
            label={RUN_DETAIL_COPY.runAgain}
            loading={again.busy === true}
            aria-describedby={versionsId}
            onclick={() => again.onRun?.()}
          >
            {#snippet leadingIcon()}<Play aria-hidden="true" size={16} />{/snippet}
          </Button>
        {/if}
      </span>
    {/if}
    {#if task !== undefined && cancelInHeader}<RunCancel
        {task}
        showStatus={false}
        bind:receipt={cancelReceipt}
        bind:rejection={cancelRejection}
        bind:failure={cancelFailure}
      />{/if}
    {#if engineCancel}
      <Button
        variant="secondary"
        label={TASK_COPY.cancelAction}
        title={actionGate.title}
        disabled={actionGate.disabled || (pendingAction !== null && pendingAction !== 'cancel')}
        onclick={() => choose('cancel')}
      />
    {/if}
    <Dropdown id="ib-run-actions" placement="bottom-end">
      <Dropdown.Trigger caretVisible={false} iconOnly>
        <Ellipsis aria-hidden="true" size={16} />
        <VisuallyHidden>{RUN_PAGE_COPY.moreActions}</VisuallyHidden>
      </Dropdown.Trigger>
      <Dropdown.Menu>
        <Dropdown.Item onclick={() => void copyRunId()}>
          <Copy aria-hidden="true" size={14} />
          {RUN_PAGE_COPY.copyRunId}
        </Dropdown.Item>
        {#each engineActions as action (action)}
          <Dropdown.Item
            data-changes
            variant={actionConfirmTier(action) === 'tier-2' ? 'danger' : 'default'}
            title={actionGate.title}
            disabled={actionGate.disabled || (pendingAction !== null && pendingAction !== action)}
            onclick={() => choose(action)}
          >
            {actionLabel(action)}
          </Dropdown.Item>
        {/each}
        {#if canRestart}
          <Dropdown.Item
            data-changes
            title={RUN_PAGE_COPY.restartHint}
            onclick={() => onRestart?.()}
          >
            <RotateCcw aria-hidden="true" size={14} />
            {RUN_PAGE_COPY.restart}
          </Dropdown.Item>
        {/if}
      </Dropdown.Menu>
    </Dropdown>
  </div>
{/snippet}

<!-- Under the actions, Cinder's caption: the link to connect a provider while Run again is held (row
     54f). Which version each button runs on is a sentence, so it sits under the status line, on the
     title's edge: under the buttons it started at an edge of its own (owner, 2026-12-23). -->
{#snippet actionsNote()}
  {#if runAgain?.blocked === true}
    <a
      id="ib-run-again-blocked"
      class="ib-run__again-note"
      href={router.href(RUN_DETAIL_COPY.providersPath)}>{RUN_DETAIL_COPY.connectProvider}</a
    >
  {/if}
{/snippet}

<PageHeader
  data-run-header
  headingLevel={1}
  title={heading}
  description={summary}
  {actions}
  {...runAgain?.blocked === true ? { actionsNote } : {}}
/>
{#if task !== undefined && cancelInHeader}
  <RunCancelNote
    {task}
    receipt={cancelReceipt}
    rejection={cancelRejection}
    failure={cancelFailure}
  />
{/if}

{#if confirming !== null}
  <ConfirmDialog
    open={confirming !== null}
    title={`${actionLabel(confirming)} this run?`}
    description={confirming === 'cancel' && cancelDescription !== undefined
      ? cancelDescription
      : RUN_PAGE_COPY.confirm[confirming]}
    confirmLabel={actionLabel(confirming)}
    cancelLabel={RUN_PAGE_COPY.keep}
    destructive
    onConfirm={confirmed}
    onCancel={() => (confirming = null)}
  />
{/if}
