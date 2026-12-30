<script lang="ts" module>
  /** A line the agent said between a settled turn's steps. */
  export type ToolCallTimelineNarration = {
    /** The message the line came from. */
    id: string;
    /** How many of the group's steps come before the line. */
    beforePairIndex: number;
    /** The line's markdown. */
    content: string;
  };
</script>

<script lang="ts">
  import { untrack, type Snippet } from 'svelte';
  import {
    drawsWhenFolded,
    hydratedHiddenAttribute,
    mountedDisclosureContent,
    nativeDisclosure,
    servedDisclosureAttributes,
  } from '@lostgradient/foundation/_internal/native-disclosure.svelte.ts';
  import {
    Brain,
    Ban,
    Check,
    Badge,
    CircleAlert,
    CircleDot,
    Globe,
    Pencil,
    Search,
    Terminal,
    X,
    CopyButton,
    DisclosureTrigger,
    formatDuration,
    Spinner,
    Timeline,
    Tooltip,
    type ApprovalState,
    type MarkdownNodeOverride,
    type TimelineEntry,
  } from '@lostgradient/cinder';
  import { stringify } from '@lostgradient/foundation/utilities/stringify.ts';
  import { toolResultText } from '../../../utilities/tool-result-text.ts';
  import type { ToolCallPair } from '../conversation-model.ts';
  import type { ToolCallPresentation } from '../utilities/types.ts';
  import { formatToolCallProse } from '../utilities/utilities.ts';
  import MessageContent from './message-content.svelte';
  import RetryButton from './retry-button.svelte';
  import ToolPayloadCode from './tool-payload-code.svelte';
  import { resolveTurnLabels, type ChatTurnLabels } from './turn-labels.ts';
  import { useQuestionStore } from '../question/question-store.svelte.ts';
  import { useToolCallHost } from './tool-call-host.ts';
  import {
    foldRepeatedSteps,
    formatRepeatedToolCallDuration,
    formatToolCallElapsed,
    isProblemStatus,
    nextToolCallApprovalDeadline,
    runningStepTitle,
    toolCallFailure,
    toolCallKeyArgument,
    toolCallResultLine,
    toolCallRowStatus,
    toolCallSummaryParts,
    totalToolCallDuration,
    type ToolCallRowStatus,
    type ToolCallStep,
  } from './tool-call-summary.ts';

  let {
    pairs,
    messageId,
    describeToolCall,
    expanded = false,
    onToggle,
    activityActive = true,
    approvalStates,
    durations,
    startTimes,
    onRetryStep,
    cardOwnedCallIds,
    labels,
    narration,
    markdownNode,
  }: {
    pairs: ToolCallPair[];
    /**
     * What the agent said between the steps of a settled turn, which the group draws when open.
     * Each line sits before the step at `beforePairIndex` (a count of `pairs`, so a line after the
     * last step has `pairs.length`). Lines are not steps: the count, the position and the summary
     * count steps only. Without it the group is its steps alone.
     */
    narration?: readonly ToolCallTimelineNarration[] | undefined;
    /** Per-node override for code blocks, tables, and Mermaid blocks inside a narration line's markdown. */
    markdownNode?: MarkdownNodeOverride | undefined;
    messageId?: string;
    describeToolCall?: ((pair: ToolCallPair) => ToolCallPresentation | undefined) | undefined;
    expanded?: boolean;
    /** Called with whether the group is open after the person toggles its summary line. */
    onToggle?: ((open: boolean) => void) | undefined;
    activityActive?: boolean;
    approvalStates?: ReadonlyMap<string, ApprovalState> | undefined;
    durations?: ReadonlyMap<string, number> | undefined;
    /**
     * When each call started, in milliseconds since the Unix epoch, keyed by call id. The step
     * under way shows how long it has been running, counted in whole seconds (COR-2283, R1).
     */
    startTimes?: ReadonlyMap<string, number> | undefined;
    /** Called with a failed call's id when the person chooses Retry this step. The button shows only when this is set. */
    onRetryStep?: ((toolCallId: string) => void) | undefined;
    /** The words of the step position, the failed count and a failed step's controls. */
    /**
     * The calls whose waiting or expired state a card in the same turn (an approval or a question)
     * already says. The summary leaves those words to the card.
     */
    cardOwnedCallIds?: ReadonlySet<string> | undefined;
    labels?: Partial<ChatTurnLabels> | undefined;
  } = $props();

  const words = $derived(resolveTurnLabels(labels));
  /** The longest delay a timer takes; a deadline further off wakes the timeline once on the way. */
  const MAXIMUM_TIMER_DELAY = 2_147_483_647;

  const navigationMessageId = $derived(messageId ?? pairs[0]?.call.id ?? 'tool-call-timeline');
  const instanceId = $props.id();
  const headingId = `${instanceId}-tool-call-summary`;
  const listId = `${instanceId}-tool-calls`;

  /**
   * The time the rows are read at (COR-2280). An approval nobody settled reads as expired from its
   * deadline on, so the timeline wakes when the next deadline passes, without a host update, and
   * the count stops saying it waits, as Cinder's ApprovalCard stops offering its buttons.
   */
  let currentTime = $state(Date.now());

  $effect(() => {
    // Read against the time the rows were last read at, so a wake that came before the deadline
    // (a capped delay) arms the next one, and one past it moves on to the deadline after.
    const deadline = nextToolCallApprovalDeadline(pairs, approvalStates, currentTime);
    if (deadline === undefined) return;
    const delay = Math.min(Math.max(0, deadline - Date.now()), MAXIMUM_TIMER_DELAY);
    const timer = setTimeout(() => {
      currentTime = Date.now();
    }, delay);
    // A changed deadline, a settled approval and unmounting each drop the timer armed for the last.
    return () => clearTimeout(timer);
  });

  // The questions answered here, so a call whose question the person answered stops waiting.
  const questionStore = useQuestionStore();
  // What the host knows of its calls beyond the messages (COR-2723): where it knows more than the
  // messages say, its word wins.
  const readToolCallHost = useToolCallHost();
  const toolCallHost = $derived(readToolCallHost());
  const restrained = $derived(toolCallHost?.restrained === true);
  /** The tool's name as a person says it: `issue_refund` is `issue refund`, `requestHumanInput` is `request human input`. */
  const toolLabelOf = (name: string): string =>
    name
      .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
      .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
      .replace(/[_-]+/gu, ' ')
      .trim()
      .toLowerCase() || name;
  function fallbackTitle(status: ToolCallRowStatus, name: string): string | undefined {
    if (status === 'denied') return words.deniedTool(toolLabelOf(name));
    if (
      status === 'pending' ||
      status === 'waiting' ||
      status === 'waiting-input' ||
      status === 'approved'
    ) {
      return words.usingTool(toolLabelOf(name));
    }
    return undefined;
  }
  const rows = $derived(
    pairs.map((pair, index) => {
      const presentation = describeToolCall?.(pair);
      const facts = toolCallHost?.facts?.(pair.call.id, pair);
      const questionAnswered = questionStore?.answers.has(pair.call.id) ?? false;
      // The host may say a question still waits (its result looks like a plain success); once the
      // person has answered it here, it is answered, as for any other question.
      const status =
        facts?.status === 'waiting-input' && questionAnswered
          ? ('answered' as const)
          : (facts?.status ??
            toolCallRowStatus(
              pair,
              approvalStates?.get(pair.call.id),
              currentTime,
              questionAnswered,
            ));
      // A call nobody has answered, or that waits on a person, ran for no time worth saying: its
      // duration is the host's word, or the time its answer took once it has one.
      const answered =
        status === 'succeeded' ||
        status === 'failed' ||
        status === 'denied' ||
        status === 'approved' ||
        status === 'answered';
      const duration =
        facts?.durationMilliseconds ?? (answered ? durations?.get(pair.call.id) : undefined);
      // A call the host words in the present tense and that has no answer yet is the one running.
      // A call approved elsewhere whose run is resuming is still being made: it turns too.
      const active =
        activityActive &&
        presentation?.tense === 'present' &&
        (!pair.result || (status === 'approved' && facts?.status === 'approved'));
      const title = presentation
        ? formatToolCallProse(presentation)
        : fallbackTitle(status, pair.call.name);
      return {
        key: `${index}:${pair.call.id}`,
        detailsId: `${instanceId}-${index}-${pair.call.id}-details`,
        pair,
        presentation,
        prose: presentation ? title : undefined,
        // The row's sentence: the host's, else one the page words from the call's state, so a
        // step still to run, waiting or denied never leaves its glyph alone on a line.
        title,
        status,
        // The host worded this call's state itself (a receipt it draws says the rest).
        hostSaid: facts?.status !== undefined,
        // The host's own word for how the step stands, drawn as its status ("No longer waiting").
        statusLabel: facts?.statusLabel,
        deniedApproval: status === 'denied' && pair.result?.action?.type === 'approval',
        active,
        keyArgument: toolCallKeyArgument(pair.call.arguments, title?.toLowerCase()),
        resultLine: facts?.resultLine ?? toolCallResultLine(pair),
        resultHref: facts?.resultHref,
        // What the host draws under a row, or links from it, stays in view: the group opens on it.
        pinned: facts?.pinned === true || facts?.resultHref !== undefined,
        // A call the host opens in a panel of its own, beside the conversation, in place of in its row.
        inspects: facts?.inspect === true && toolCallHost?.onInspect !== undefined,
        startedAt: facts?.startedAt,
        inlineDuration: facts?.inlineDuration === true,
        inlineOutput: facts?.inlineOutput === true,
        duration,
        icon: presentation ? toolActivityIcon(presentation.kind, active) : undefined,
      };
    }),
  );
  type TimelineRow = (typeof rows)[number];

  /** What the reader chose for a row, by key; a row nobody pressed has no entry. */
  let callOverrides = $state(new Map<string, boolean>());

  // Identical consecutive calls fold into one row. Two calls are identical when they name the same
  // tool and the host words them the same way; only a call that succeeded can fold, so a failure,
  // a denial or a call waiting on a person always keeps its own row. So does a row the reader
  // opened or closed: folding it into a later identical call would take away what they are reading.
  function repeatKey(row: TimelineRow): string | undefined {
    return row.status === 'succeeded' && !row.inlineOutput && !callOverrides.has(row.key)
      ? `${row.pair.call.name}\u0000${row.prose ?? ''}`
      : undefined;
  }
  // A line the agent said between steps ends a run of identical calls: the calls on either side of
  // it are not consecutive, so they never fold across it. The list is the steps and the lines in
  // the order they happened.
  const listEntries = $derived.by(() => {
    const lines = [...(narration ?? [])].sort((a, b) => a.beforePairIndex - b.beforePairIndex);
    const entries: (
      | { kind: 'narration'; line: ToolCallTimelineNarration }
      | { kind: 'step'; step: ToolCallStep<TimelineRow> }
    )[] = [];
    let from = 0;
    const addSteps = (to: number): void => {
      for (const step of foldRepeatedSteps(rows.slice(from, to), repeatKey)) {
        entries.push({ kind: 'step', step });
      }
      from = Math.max(from, to);
    };
    for (const line of lines) {
      addSteps(Math.min(line.beforePairIndex, rows.length));
      entries.push({ kind: 'narration', line });
    }
    addSteps(rows.length);
    return entries;
  });
  // The list as Timeline entries. Nothing here is dated, so an entry carries its identity and a name;
  // every entry is plain, since a step draws its own status mark inside its row. The class and the
  // data attributes land on the entry's list item, where the page and its tests find a step.
  const timelineEntries = $derived(
    listEntries.map((entry): TimelineEntry => {
      const id = entryKey(entry);
      const base = { id, datetime: '', timestamp: '', plain: true } as const;
      if (entry.kind === 'narration') {
        return { ...base, title: 'Narration', class: 'chat-tool-call-narration' };
      }
      if (entry.step.kind === 'single') {
        const { row } = entry.step;
        return {
          ...base,
          title: row.pair.call.name,
          class: 'chat-tool-call-item',
          attributes: {
            'data-cinder-tool-call-status': row.status,
            'data-cinder-tool-call-id': row.pair.call.id,
          },
        };
      }
      return {
        ...base,
        title: entry.step.rows[0].pair.call.name,
        class: 'chat-tool-call-item',
        attributes: {
          'data-cinder-tool-call-status': 'succeeded',
          'data-cinder-tool-call-repeat': String(entry.step.rows.length),
        },
      };
    }),
  );
  const entriesById = $derived(new Map(listEntries.map((entry) => [entryKey(entry), entry])));
  function entryFor(id: string): (typeof listEntries)[number][] {
    const entry = entriesById.get(id);
    return entry === undefined ? [] : [entry];
  }
  const steps = $derived(
    listEntries.flatMap((entry) => (entry.kind === 'step' ? [entry.step] : [])),
  );
  const hasRepeatedSummary = $derived(steps.some((step) => step.kind === 'repeated'));
  const whollyRepeatedSummary = $derived(steps.length === 1 && steps[0]?.kind === 'repeated');
  const repeatedSummaryDuration = $derived(
    formatRepeatedToolCallDuration(totalToolCallDuration(rows.map((row) => row.duration)) ?? 0),
  );
  function stepKey(step: ToolCallStep<TimelineRow>): string {
    return step.kind === 'single' ? step.row.key : `repeated:${step.rows[0].key}`;
  }
  function entryKey(entry: (typeof listEntries)[number]): string {
    return entry.kind === 'narration' ? `narration:${entry.line.id}` : stepKey(entry.step);
  }
  // A call that has no answer yet and that the host words in the present tense ("Using Lookup
  // order…"), or one approved elsewhere whose run is resuming, is what the group's line says while
  // it runs.
  const runningRow = $derived(
    rows.findLast(
      (row) =>
        (row.presentation?.tense === 'present' &&
          row.pair.result === undefined &&
          row.status === 'pending') ||
        (row.active && row.status === 'approved'),
    ),
  );
  // Where the step under way falls among the steps so far, and how long it has run (R1). The clock
  // ticks once a second only while a step with a known start is running.
  const runningPosition = $derived(runningRow === undefined ? 0 : rows.indexOf(runningRow) + 1);
  // A call left unanswered by a run that ended (a chat reopened later) is not under way: it keeps
  // its icon and words, with no spinner, no position and no clock counting from long ago.
  const runningLive = $derived(runningRow !== undefined && activityActive);
  const runningStart = $derived(
    runningRow === undefined || !activityActive
      ? undefined
      : (runningRow.startedAt ?? startTimes?.get(runningRow.pair.call.id)),
  );
  let elapsedClock = $state(Date.now());

  $effect(() => {
    if (runningStart === undefined) return;
    elapsedClock = Date.now();
    const timer = setInterval(() => {
      elapsedClock = Date.now();
    }, 1000);
    return () => clearInterval(timer);
  });

  const runningElapsed = $derived(
    runningStart === undefined ? undefined : Math.max(0, elapsedClock - runningStart),
  );
  const hasProblem = $derived(
    rows.some(
      (row) =>
        !row.deniedApproval &&
        isProblemStatus(row.status) &&
        // A denial the host draws as a receipt is no problem that opens its group.
        !(restrained && row.status === 'denied'),
    ),
  );
  // Waiting and input-request rows have a human-facing action title/status. Their raw connector
  // names are implementation details in a collapsed header; expanded rows still show the exact
  // identifier for inspection and accessibility.
  const hasHumanAction = $derived(
    rows.some(
      (row) =>
        row.status === 'waiting' ||
        row.status === 'waiting-input' ||
        row.status === 'approved' ||
        row.status === 'answered',
    ),
  );
  const pendingStatuses = new Set<string>(['waiting', 'waiting-input', 'expired']);
  const waitingStatuses = new Set<string>(['waiting', 'waiting-input']);
  const summary = $derived(
    toolCallSummaryParts(
      pairs,
      rows.map((row) => row.status),
      rows.map((row) => row.duration),
      words.toolProblem,
      rows.map((row) => row.prose),
      // A card in the turn says a call waits or expired, and the header leaves those words to it.
      // A restrained header has one form (the count, what did not work, the time), so it counts a
      // waiting step as it does any other (COR-2978).
      rows.map(
        (row) =>
          (cardOwnedCallIds?.has(row.pair.call.id) ?? false) &&
          !(restrained && waitingStatuses.has(row.status)),
      ),
    ),
  );
  // The steps the group's time counts. In a restrained header a step still waiting is left out: it
  // has run for no time worth saying, and the finished steps' time is known.
  const timedRows = $derived(
    restrained ? rows.filter((row) => !waitingStatuses.has(row.status)) : rows,
  );
  const timedTotal = $derived(totalToolCallDuration(timedRows.map((row) => row.duration)));
  // A folded run of identical calls says what it is on a second line of the header (the tool in
  // code and the total time). Open, the rows under it say the same, so the line is not drawn.
  const rollupLine = $derived(
    hasRepeatedSummary && !!summary.tools && !hasProblem && !hasHumanAction,
  );
  // The group's time: the host's, where calls ran together and count once, else the steps' sum.
  const hostGroupDuration = $derived(
    timedTotal === undefined
      ? undefined
      : toolCallHost?.groupDuration?.(timedRows.map((row) => row.pair.call.id)),
  );
  // The host may word every time its own way (the page keeps its tenths of a second).
  const writeDuration = $derived(toolCallHost?.formatDuration ?? formatDuration);
  // A time too short to read as anything but "0.0s" is not drawn: it says nothing.
  const MINIMUM_SHOWN_MILLISECONDS = 50;
  const isShownDuration = (milliseconds: number | undefined): milliseconds is number =>
    milliseconds !== undefined && milliseconds >= MINIMUM_SHOWN_MILLISECONDS;
  const summaryDuration = $derived.by(() => {
    const total = hostGroupDuration ?? timedTotal;
    return isShownDuration(total) ? writeDuration(total) : undefined;
  });
  // A restrained header carries the live step's clock, or the time of a group that has one
  // timed step. Only that row leaves out its duration. Finished siblings keep theirs.
  const rowTimedByHeader = $derived.by(() => {
    if (!restrained) return undefined;
    if (runningRow?.presentation) return runningElapsed === undefined ? undefined : runningRow.key;
    return summaryDuration !== undefined && timedRows.length === 1 ? timedRows[0]?.key : undefined;
  });
  // Once a step failed, the header counts the steps that worked out of all of them (R7).
  const failedCount = $derived(rows.filter((row) => row.status === 'failed').length);
  // A group nobody is still working on or waiting for has finished: its header states what
  // happened, and a host's sentence for it ("Compared 20 recent orders…") does not trail off as
  // one still under way does (M3).
  const settledGroup = $derived(
    rows.every((row) => !['pending', 'waiting', 'waiting-input', 'approved'].includes(row.status)),
  );
  const rawCountText = $derived(
    failedCount > 0
      ? words.stepsDone(rows.filter((row) => row.status === 'succeeded').length, pairs.length)
      : words.steps(pairs.length),
  );
  const countText = $derived(settledGroup ? rawCountText.replace(/\s*[…]+$/u, '') : rawCountText);
  // A host may supply a count-bearing semantic sentence (for example, "Compared 20 recent
  // orders…"). In that case the first row prose is the same meaning without the count; avoid
  // rendering both sentences in the collapsed header. Failure summaries keep their description
  // after the adjacent count/problem fields for R7.
  const showDescription = $derived(
    failedCount > 0 || countText === `${pairs.length} ${pairs.length === 1 ? 'step' : 'steps'}`,
  );
  // A one-step group folded keeps what it found on its header line, so the outcome is read without
  // opening it; open, the row says it, and the header says it once (the count and the time).
  const foldedResult = $derived(
    pairs.length === 1 && rows[0]?.status === 'succeeded' && rows[0].resultHref === undefined
      ? rows[0].resultLine
      : undefined,
  );
  // A one-step group folded says how its step ended when the host worded it ("No longer waiting").
  const foldedStatus = $derived(pairs.length === 1 ? rows[0]?.statusLabel : undefined);
  // Why a status reads the way it does, as a badge: the tone a Badge draws it in.
  function statusTone(
    status: ToolCallRowStatus,
  ): 'warning' | 'danger' | 'success' | 'neutral' | 'info' {
    if (status === 'waiting' || status === 'waiting-input') return 'warning';
    if (status === 'failed') return 'danger';
    if (status === 'denied') return 'neutral';
    if (status === 'approved' || status === 'answered') return 'success';
    if (status === 'expired' || status === 'interrupted') return 'neutral';
    return 'info';
  }

  // Failures start open; the reader's own toggle wins after that. A denied approval does not: the
  // header counts it, and opening the group shows its action, decision and time (COR-2978).
  let groupOverride = $state<boolean | undefined>(undefined);
  const hasPinnedContent = $derived(rows.some((row) => row.pinned));
  // A call that waits on the person is the row they act on: its group opens on it, so the
  // actionable row and its status are drawn, never folded away with the finished steps.
  const hasWaitingCall = $derived(
    rows.some((row) => row.status === 'waiting' || row.status === 'waiting-input'),
  );
  const groupOpen = $derived(
    groupOverride ?? (expanded || hasProblem || hasPinnedContent || hasWaitingCall),
  );

  function setGroupOpen(open: boolean | undefined): void {
    if (open === undefined || open === groupOpen) return;
    groupOverride = open;
    onToggle?.(open);
  }

  // A row starts open only for a failure or a denial; the reader's own toggle wins after that. A
  // folded run starts closed.
  function isStepOpen(key: string, startsOpen: boolean): boolean {
    return callOverrides.get(key) ?? startsOpen;
  }

  function setStepOpen(key: string, open: boolean): void {
    callOverrides = new Map(callOverrides).set(key, open);
  }

  function toggleStep(key: string, startsOpen: boolean): void {
    setStepOpen(key, !isStepOpen(key, startsOpen));
  }

  /** A `<details>` for one row, which a page with no script opens (COR-3685). */
  function stepDisclosure(key: () => string, startsOpen: () => boolean) {
    return nativeDisclosure({
      open: () => isStepOpen(key(), startsOpen()),
      onBrowserToggle: (open) => setStepOpen(key(), open),
    });
  }

  /** A `<summary>` press: the state drives the element, so the browser's own toggle never runs. */
  function pressStep(event: MouseEvent, key: string, startsOpen: boolean): void {
    event.preventDefault();
    toggleStep(key, startsOpen);
  }

  /** Whether a row's details are drawn: a closed row draws nothing in the browser until it opens. */
  const drawsDetails = mountedDisclosureContent(
    untrack(() => rows).flatMap((row) => [row.detailsId, `${row.detailsId}-repeated`]),
  );

  // A `<details>` opened before this script ran says so only once its attachment reads it. Until
  // then the state may be stale: `hidden` written from it would collapse what is on screen, and the
  // browser would move the transcript to make up the height.
  let stateRead = $state(false);
  $effect(() => {
    stateRead = true;
  });
  const hiddenWhenClosed = (open: boolean): true | undefined =>
    stateRead ? hydratedHiddenAttribute(open) : undefined;

  // A call that fails into an inspector changes its row from a `<summary>` to a `<button>`, a new
  // element: the focus that was on the row goes to it. Read before the rows are drawn again.
  let timeline = $state<HTMLElement>();
  let focusedRow: HTMLElement | null = null;
  $effect.pre(() => {
    void rows.map((row) => row.inspects);
    focusedRow =
      untrack(() => timeline)?.querySelector<HTMLElement>('[data-cinder-tool-call-row]:focus') ??
      null;
  });
  // Once the rows are drawn, and before the chat rescues a lost focus onto its transcript. Only a
  // lost focus is taken back: the page may have put it somewhere else.
  $effect(() => {
    void rows.map((row) => row.inspects);
    const lost = focusedRow;
    focusedRow = null;
    if (lost === null || lost.isConnected) return;
    const focused = document.activeElement;
    if (focused !== null && focused !== document.body && focused !== lost) return;
    const drawn = timeline?.querySelectorAll<HTMLElement>('[data-cinder-tool-call-row]') ?? [];
    [...drawn]
      .find((row) => row.dataset['cinderToolCallRow'] === lost.dataset['cinderToolCallRow'])
      ?.focus({ preventScroll: true });
  });

  function isStructured(value: unknown): boolean {
    return value === null || typeof value === 'object';
  }

  const callsLabel = $derived(words.calls(pairs.length));
  const announcerText = $derived(
    rows.map((row) => words.toolAnnouncement(row.pair.call.name, row.status)).join('. '),
  );

  function toolActivityIcon(kind: ToolCallPresentation['kind'], active: boolean): Snippet {
    if (kind === 'search') return active ? searchActiveIcon : searchIcon;
    if (kind === 'fetch') return active ? fetchActiveIcon : fetchIcon;
    if (kind === 'write') return active ? writeActiveIcon : writeIcon;
    if (kind === 'execute') return active ? executeActiveIcon : executeIcon;
    if (kind === 'reason') return active ? reasonActiveIcon : reasonIcon;
    return active ? defaultActiveIcon : defaultIcon;
  }
</script>

{#snippet searchIcon()}
  <span class="chat-tool-call-activity-icon" data-kind="search">
    <Search aria-hidden="true" />
  </span>
{/snippet}

{#snippet searchActiveIcon()}
  <span class="chat-tool-call-activity-icon" data-kind="search" data-cinder-tool-activity-active>
    <Search aria-hidden="true" />
  </span>
{/snippet}

{#snippet fetchIcon()}
  <span class="chat-tool-call-activity-icon" data-kind="fetch">
    <Globe aria-hidden="true" />
  </span>
{/snippet}

{#snippet fetchActiveIcon()}
  <span class="chat-tool-call-activity-icon" data-kind="fetch" data-cinder-tool-activity-active>
    <Globe aria-hidden="true" />
  </span>
{/snippet}

{#snippet writeIcon()}
  <span class="chat-tool-call-activity-icon" data-kind="write">
    <Pencil aria-hidden="true" />
  </span>
{/snippet}

{#snippet writeActiveIcon()}
  <span class="chat-tool-call-activity-icon" data-kind="write" data-cinder-tool-activity-active>
    <Pencil aria-hidden="true" />
  </span>
{/snippet}

{#snippet executeIcon()}
  <span class="chat-tool-call-activity-icon" data-kind="execute">
    <Terminal aria-hidden="true" />
  </span>
{/snippet}

{#snippet executeActiveIcon()}
  <span class="chat-tool-call-activity-icon" data-kind="execute" data-cinder-tool-activity-active>
    <Terminal aria-hidden="true" />
  </span>
{/snippet}

{#snippet reasonIcon()}
  <span class="chat-tool-call-activity-icon" data-kind="reason">
    <Brain aria-hidden="true" />
  </span>
{/snippet}

{#snippet reasonActiveIcon()}
  <span class="chat-tool-call-activity-icon" data-kind="reason" data-cinder-tool-activity-active>
    <Brain aria-hidden="true" />
  </span>
{/snippet}

{#snippet defaultIcon()}
  <span class="chat-tool-call-activity-icon" data-kind="generic">
    <CircleDot aria-hidden="true" />
  </span>
{/snippet}

{#snippet defaultActiveIcon()}
  <span class="chat-tool-call-activity-icon" data-kind="generic" data-cinder-tool-activity-active>
    <CircleDot aria-hidden="true" />
  </span>
{/snippet}

{#snippet payload(label: string, value: unknown)}
  <div class="chat-tool-call-payload">
    <span class="chat-tool-call-payload-label">{label}</span>
    {#if isStructured(value)}
      <ToolPayloadCode
        code={value === null ? 'null' : stringify(value)}
        languageLabelVisible={false}
      />
    {:else}
      <p class="chat-tool-call-payload-text">{String(value)}</p>
    {/if}
  </div>
{/snippet}

{#snippet statusIcon(status: ToolCallRowStatus, active: boolean)}
  <span
    class="chat-tool-call-status-icon"
    data-status={status}
    data-cinder-tool-activity-active={active ? '' : undefined}
  >
    {#if active}
      <!-- The step under way turns while its stream is live (R1). -->
      <span class="chat-tool-call-row-spinner" aria-hidden="true">
        <Spinner size="sm" variant="arc" label="" />
      </span>
    {:else if status === 'succeeded' || status === 'approved' || status === 'answered'}
      <Check aria-hidden="true" />
    {:else if status === 'denied'}
      <!-- A person stopped an approval before the call ran. This is deliberately not the failure X. -->
      <Ban aria-hidden="true" />
    {:else if status === 'failed' || status === 'expired'}
      <X aria-hidden="true" />
    {:else if status === 'waiting' || status === 'waiting-input'}
      <CircleAlert aria-hidden="true" />
    {:else}
      <CircleDot aria-hidden="true" />
    {/if}
  </span>
{/snippet}

<!-- A failed step (R7): what went wrong in one danger line, the rest of the error wrapping under
     it, and Copy error, then Retry last so the action ends at the trailing edge. -->
{#snippet failure(pair: ToolCallPair)}
  {const failed = $derived(toolCallFailure(pair, words.stepFailed))}
  {#if failed}
    <div class="chat-tool-call-failure">
      <p class="chat-tool-call-failure-summary" dir="auto">
        <X class="chat-tool-call-failure-glyph" aria-hidden="true" />
        <span>{failed.summary}</span>
      </p>
      {#if failed.diagnostic !== undefined}
        <pre class="chat-tool-call-diagnostic" dir="auto">{failed.diagnostic}</pre>
      {/if}
      <div class="chat-tool-call-failure-actions">
        <Tooltip text={words.copyError} placement="top" describe={false}>
          <CopyButton
            value={failed.copy}
            label={words.copyError}
            copiedLabel={words.errorCopied}
            confirmDuration={2000}
            class="chat-tool-call-failure-action"
          />
        </Tooltip>
        <!-- A call the host opens in a panel offers its retry there: one pattern, not two. -->
        {#if onRetryStep && toolCallHost?.facts?.(pair.call.id)?.retry !== false && !rows.find((row) => row.pair.call.id === pair.call.id)?.inspects}
          <RetryButton
            class="chat-tool-call-failure-action"
            label={words.retryStep}
            onclick={() => onRetryStep(pair.call.id)}
          />
        {/if}
      </div>
    </div>
  {/if}
{/snippet}

{#snippet outcomes()}
  {#each summary.problems as problem, problemIndex (problem)}
    <!-- In a restrained timeline a step that waits says its status as the badge on its row. Open,
         the row says it and the header leaves the count out; folded, the header says it in muted
         words, never amber. -->
    {const rowBadged = $derived(
      restrained && waitingStatuses.has(summary.problemStatuses[problemIndex]!),
    )}
    {#if drawsWhenFolded(rowBadged && groupOpen)}
      <span
        class="chat-tool-call-summary-segment"
        data-folded-only={rowBadged || undefined}
        data-problem
        data-tone={rowBadged
          ? 'muted'
          : pendingStatuses.has(summary.problemStatuses[problemIndex]!)
            ? 'warning'
            : summary.problemStatuses[problemIndex] === 'failed'
              ? undefined
              : 'muted'}>{problem}</span
      >
    {/if}
  {/each}
{/snippet}

{#snippet output(pair: ToolCallPair, status: ToolCallRowStatus)}
  {#if pair.result?.outcome === 'error' && status === 'failed'}
    {@render failure(pair)}
  {:else if pair.result?.outcome === 'error'}
    <!-- A denial the run reports as an error result reads Denied, not failed: it keeps the plain
         error payload and offers no retry. -->
    {@render payload(words.error, pair.result.error?.message ?? pair.result.content)}
  {:else if pair.result?.parts !== undefined && pair.result}
    {@render payload(words.output, toolResultText(pair.result))}
  {:else if pair.result && pair.result.content !== null && pair.result.content !== undefined}
    <!-- A result with nothing in it (an approval still pending, a decision the run has not
         answered yet) has no Output to show: "null" says nothing to the person. -->
    {@render payload(words.output, pair.result.content)}
  {/if}
{/snippet}

<section
  bind:this={timeline}
  id={`${instanceId}-tool-call-timeline`}
  data-message-id={navigationMessageId}
  class="chat-tool-call-timeline chat-navigation-row"
  data-cinder-tool-call-count={pairs.length}
  data-restrained={restrained ? 'true' : undefined}
  data-has-summary-tools={summary.tools && !hasProblem && !hasHumanAction ? 'true' : 'false'}
  data-has-repeated-summary={hasRepeatedSummary && summary.tools && !hasProblem && !hasHumanAction
    ? 'true'
    : 'false'}
  aria-labelledby={headingId}
  tabindex="-1"
>
  <span class="cinder-sr-only" aria-live="polite" aria-atomic="true">{announcerText}</span>
  <DisclosureTrigger
    class="chat-tool-call-toggle"
    bind:open={() => groupOpen, setGroupOpen}
    heading={{ level: 3, id: headingId, class: 'chat-tool-call-heading' }}
  >
    <!-- The compact summary keeps its text-height box. This child owns the larger coarse-pointer
         hit area: generated content outside a control's border is not consistently hit-tested by
         browsers, while an overflowing descendant is. -->
    <span class="chat-tool-call-hit-target" aria-hidden="true"></span>
    <span class="chat-tool-call-summary">
      {#if runningRow?.presentation}
        <!-- The step under way (R1): a spinner, its present-tense title ending in an ellipsis,
               where it falls among the steps so far, and how long it has run. -->
        {#if runningLive}
          <span class="chat-tool-call-spinner" aria-hidden="true">
            <Spinner size="sm" variant="arc" label="" />
          </span>
        {:else if runningRow.icon}
          {@render runningRow.icon()}
        {/if}
        {#if restrained}
          <!-- A restrained header keeps its one form while a step runs: the count, what did not
                 work, then the time, which is the running step's own. -->
          <span class="chat-tool-call-summary-count">{countText}</span>
          {@render outcomes()}
        {/if}
        <!-- Open, the row says what is running: a restrained header never says the same sentence
               twice. -->
        {#if drawsWhenFolded(restrained && groupOpen)}
          <span class="chat-tool-call-running" data-folded-only={restrained || undefined} dir="auto"
            >{runningLive ? runningStepTitle(runningRow.prose ?? '') : runningRow.prose}</span
          >
        {/if}
        <!-- One step has no position to give: the count would only be said again. -->
        {#if runningLive && pairs.length > 1}
          <span class="chat-tool-call-summary-segment" data-step-position
            >{words.stepPosition(runningPosition, pairs.length)}</span
          >
        {/if}
        {#if runningElapsed !== undefined && drawsWhenFolded(groupOpen && runningRow.inlineDuration)}
          <span
            class="chat-tool-call-summary-duration"
            data-folded-only={runningRow.inlineDuration || undefined}
            data-elapsed>{formatToolCallElapsed(runningElapsed)}</span
          >
        {/if}
      {:else}
        <!-- Counts, status and duration are separate facts. The flex gap supplies their reading
               space without punctuation that makes the status look like part of the count. -->
        <span class="chat-tool-call-summary-count">{countText}</span>
        {@render outcomes()}
        {const descriptionFolds = $derived(restrained && failedCount === 0)}
        {#if summary.description && showDescription && drawsWhenFolded(descriptionFolds && groupOpen)}
          <span
            class="chat-tool-call-summary-description"
            data-folded-only={descriptionFolds || undefined}
            dir="auto">{summary.description}</span
          >
        {/if}
        {#if restrained && drawsWhenFolded(groupOpen) && foldedResult}
          <span class="chat-tool-call-summary-result" data-folded-only dir="auto"
            >→ {foldedResult}</span
          >
        {/if}
        <!-- The tool name is run machinery: the collapsed summary shows it only as the repeated
               rollup's identity ("lookup_order ×20"); the expanded row keeps the name. -->
        {#if rollupLine && drawsWhenFolded(groupOpen)}
          <code class="chat-tool-call-summary-tools" data-folded-only>{summary.tools}</code>
        {/if}
        {#if restrained && drawsWhenFolded(groupOpen) && foldedStatus}
          <Badge variant="neutral" size="sm" data-folded-only>{foldedStatus}</Badge>
        {/if}
        {const durationFolds = $derived(
          rollupLine || (timedRows.length === 1 && Boolean(timedRows[0]?.inlineDuration)),
        )}
        {#if summaryDuration && drawsWhenFolded(durationFolds && groupOpen)}
          <span
            class="chat-tool-call-summary-duration"
            data-folded-only={durationFolds || undefined}
            >{whollyRepeatedSummary ? repeatedSummaryDuration : summaryDuration}</span
          >
        {/if}
      {/if}
    </span>
    {#snippet region()}
      <!-- Cinder's Timeline draws the list and its items; each row draws its own status mark inside
           its own control, so every entry is plain (no marker column, no connector). -->
      <Timeline
        id={listId}
        class="chat-tool-call-list"
        variant="rows"
        entries={timelineEntries}
        aria-label={callsLabel}
        hidden={hiddenWhenClosed(groupOpen)}
        children={entryContent}
      />
    {/snippet}
  </DisclosureTrigger>
</section>

<!-- A step row's face: the same words in a `<summary>` and in an inspector's button. -->
{#snippet rowFace(row: TimelineRow)}
  {#snippet stepText()}
    {#if row.presentation}
      <!-- The sentence names the tool for a person: its connector slug is run
           machinery, kept for the title and the accessible name only. -->
      <span class="chat-tool-call-label">{row.prose}</span>
      <!-- A restrained timeline names the tool once, in the sentence: the connector's
           own name stays in the row's text for a search, never drawn and never read,
           so the row's accessible name is the human sentence alone. -->
      <code
        class={['chat-tool-call-name', { 'cinder-sr-only': restrained }]}
        aria-hidden={restrained ? 'true' : undefined}>{row.pair.call.name}</code
      >
    {:else}
      <!-- No sentence from the host: the page words one for a step still to run, waiting
           or denied, so the glyph shares its line; the tool stays in code. -->
      {#if row.title}<span class="chat-tool-call-label">{row.title}</span>{/if}
      <!-- A title that names the tool says it once: the id stays in the row's text for a
           search, never drawn and never read, as a restrained timeline's does. -->
      <code
        class={['chat-tool-call-name', { 'cinder-sr-only': row.title !== undefined }]}
        aria-hidden={row.title !== undefined ? 'true' : undefined}>{row.pair.call.name}</code
      >
      {#if row.keyArgument}
        <!-- One line that ends in an ellipsis, so it never runs under the status beside
             it and never leaves a stray piece of a word on a line of its own. -->
        <span class="chat-tool-call-argument">{row.keyArgument}</span>
      {/if}
    {/if}
    <span class="chat-tool-call-result">
      {#if row.resultLine && row.resultHref === undefined && (row.status !== 'failed' || row.inlineOutput)}
        {`→ ${row.resultLine}`}
      {/if}
    </span>
  {/snippet}
  {@render statusIcon(row.status, row.active)}
  {#if restrained}
    <span class="chat-tool-call-words">{@render stepText()}</span>
  {:else}
    {@render stepText()}
  {/if}
  <!-- A row worded in the present tense says the step is under way, spinner or not:
       a "Pending" badge beside it would say the opposite. -->
  {#if row.status !== 'succeeded' && row.status !== 'failed' && !(row.status === 'pending' && row.presentation?.tense === 'present')}
    <span class="chat-tool-call-status"
      >{#if restrained}<Badge variant={statusTone(row.status)} size="sm"
          >{row.statusLabel ?? words.toolStatus(row.status)}</Badge
        >{:else}{words.toolStatus(row.status)}{/if}</span
    >
  {/if}
  <!-- The only timed step of an open group: the header says its time, the row does not.
       A step still waiting has run for no time to say. -->
  {#if row.inlineDuration && runningRow === row && runningElapsed !== undefined}
    <span class="chat-tool-call-duration" data-elapsed>{formatToolCallElapsed(runningElapsed)}</span
    >
  {:else if isShownDuration(row.duration) && (row.inlineDuration || row.key !== rowTimedByHeader) && !(restrained && waitingStatuses.has(row.status))}
    <span class="chat-tool-call-duration">{writeDuration(row.duration)}</span>
  {/if}
{/snippet}

{#snippet stepOutput(row: TimelineRow)}
  {#if row.inlineOutput && toolCallHost?.panel !== undefined}
    {@render toolCallHost.panel(row.pair)}
  {:else}
    <!-- A call the host opens in a panel shows its input there: the row keeps only
         what went wrong, so the input is not drawn twice. -->
    {#if !row.inspects}
      {@render payload(words.input, row.pair.call.arguments)}
    {/if}
    {@render output(row.pair, row.status)}
  {/if}
{/snippet}

{#snippet entryContent(timelineEntry: TimelineEntry)}
  <!-- Looked up as a list of none or one, which an each block reads in step with the entries. -->
  {#each entryFor(timelineEntry.id) as entry (entryKey(entry))}
    {#if entry.kind === 'narration'}
      <!-- What the agent said before the next step: muted, one step smaller than the answer, and on
           the steps' text edge. Its entry is a list item so a screen reader meets it in order. -->
      <MessageContent content={entry.line.content} {markdownNode} />
    {:else}
      {const step = $derived(entry.step)}
      {#if step.kind === 'single'}
        {const row = $derived(step.row)}
        <!-- A failure opens in its row unless the host opens it in a panel; a denial's receipt
               remains inline, while its compact durable outcome stays on the rail. -->
        {const startsOpen = $derived(
          row.status === 'failed' || (row.status === 'denied' && !row.hostSaid),
        )}
        {const open = $derived(isStepOpen(row.key, startsOpen))}
        {#if row.deniedApproval}
          {#snippet deniedWords()}
            {#if row.presentation}
              <span class="chat-tool-call-label">{row.prose}</span>
              <code
                class={['chat-tool-call-name', { 'cinder-sr-only': restrained }]}
                aria-hidden={restrained ? 'true' : undefined}>{row.pair.call.name}</code
              >
            {:else}
              <!-- No sentence from the host: the page words one, so the glyph shares its line. -->
              {#if row.title}<span class="chat-tool-call-label">{row.title}</span>{/if}
              <code
                class={['chat-tool-call-name', { 'cinder-sr-only': row.title !== undefined }]}
                aria-hidden={row.title !== undefined ? 'true' : undefined}
                >{row.pair.call.name}</code
              >
            {/if}
          {/snippet}
          {#snippet deniedResult()}
            {#if row.resultLine}
              <span class="chat-tool-call-result">→ {row.resultLine}</span>
            {/if}
          {/snippet}
          <div class="chat-tool-call-row chat-tool-call-row-summary">
            {@render statusIcon(row.status, false)}
            {#if restrained}
              <span class="chat-tool-call-words"
                >{@render deniedWords()}{@render deniedResult()}</span
              >
            {:else}
              {@render deniedWords()}
            {/if}
            <span class="chat-tool-call-status"
              >{#if restrained}<Badge variant={statusTone(row.status)} size="sm"
                  >{row.statusLabel ?? words.toolStatus(row.status)}</Badge
                >{:else}{row.statusLabel ?? words.toolStatus(row.status)}{/if}</span
            >
            {#if !restrained}{@render deniedResult()}{/if}
            {#if isShownDuration(row.duration) && row.key !== rowTimedByHeader}
              <span class="chat-tool-call-duration">{writeDuration(row.duration)}</span>
            {/if}
          </div>
        {:else}
          {#if row.inspects}
            <!-- The panel it opens needs a script, so it stays a button. -->
            <button
              type="button"
              class="chat-tool-call-row"
              aria-pressed={toolCallHost?.inspectedId === row.pair.call.id}
              data-cinder-tool-call-row={row.pair.call.id}
              data-inline-duration={row.inlineDuration || undefined}
              onclick={() => toolCallHost?.onInspect?.(row.pair.call.id)}
            >
              {@render rowFace(row)}
            </button>
            <div id={row.detailsId} class="chat-tool-call-details" hidden={!open}>
              {#if open}{@render stepOutput(row)}{/if}
            </div>
          {:else}
            <!-- One attachment for the element's life: with a spread beside it, an inline call
                 would be attached again at every change of `open`. -->
            {const disclosure = stepDisclosure(
              () => row.key,
              () => startsOpen,
            )}
            <details
              class="chat-tool-call-fold"
              {...servedDisclosureAttributes(open)}
              {@attach disclosure}
            >
              <summary
                class="chat-tool-call-row"
                aria-controls={row.detailsId}
                data-cinder-tool-call-row={row.pair.call.id}
                data-inline-duration={row.inlineDuration || undefined}
                onclickcapture={(event) => pressStep(event, row.key, startsOpen)}
              >
                {@render rowFace(row)}
              </summary>
              <div
                id={row.detailsId}
                class="chat-tool-call-details"
                hidden={hiddenWhenClosed(open)}
              >
                {#if drawsDetails(row.detailsId, open)}{@render stepOutput(row)}{/if}
              </div>
            </details>
          {/if}
          {#if row.resultHref !== undefined}
            <!-- A call whose answer is a page: the row's own line leads there. It sits beside the
                 row's own control, since a link cannot be inside one. -->
            <a class="chat-tool-call-result-link" href={row.resultHref} dir="auto"
              >{row.resultLine ?? row.resultHref}</a
            >
          {/if}
          {#if toolCallHost?.panel !== undefined && row.status === 'succeeded' && !row.inlineOutput}
            {@render toolCallHost.panel(row.pair)}
          {/if}
        {/if}
      {:else}
        {const first = $derived(step.rows[0])}
        {const key = $derived(stepKey(step))}
        {const open = $derived(isStepOpen(key, false))}
        {const total = $derived(totalToolCallDuration(step.rows.map((row) => row.duration)))}
        {const disclosure = stepDisclosure(
          () => key,
          () => false,
        )}
        <details
          class="chat-tool-call-fold"
          {...servedDisclosureAttributes(open)}
          {@attach disclosure}
        >
          <summary
            class="chat-tool-call-row"
            aria-controls={`${first.detailsId}-repeated`}
            onclickcapture={(event) => pressStep(event, key, false)}
          >
            {@render statusIcon('succeeded', false)}
            {#if first.prose}<span class="chat-tool-call-label">{first.prose}</span>{/if}
            <code class="chat-tool-call-name">{first.pair.call.name} ×{step.rows.length}</code>
            <span class="chat-tool-call-result"></span>
            {#if total !== undefined}
              <span class="chat-tool-call-duration">{formatRepeatedToolCallDuration(total)}</span>
            {/if}
          </summary>
          <div
            id={`${first.detailsId}-repeated`}
            class="chat-tool-call-details"
            hidden={hiddenWhenClosed(open)}
          >
            {#if drawsDetails(`${first.detailsId}-repeated`, open)}
              {#each step.rows as member, memberIndex (member.key)}
                <div class="chat-tool-call-repeated-call">
                  <span class="chat-tool-call-repeated-heading">
                    {memberIndex + 1} of {step.rows.length}{#if member.keyArgument}
                      {' '}{member.keyArgument}{/if}
                  </span>
                  {@render payload(words.input, member.pair.call.arguments)}
                  {@render output(member.pair, member.status)}
                </div>
              {/each}
            {/if}
          </div>
        </details>
      {/if}
    {/if}
  {/each}
{/snippet}

<style>
  /* Contiguous steps are one group on the page with no frame and no fill: a header line with the
   * step count and the time, then one row to a step. The rows have no inline padding, so the
   * chevron starts on the prose's left edge and the time ends on the column's right edge. Text is
   * muted 12.5px. */
  .chat-tool-call-timeline {
    inline-size: 100%;
    max-inline-size: var(--cinder-chat-message-max-width, 48rem);
    box-sizing: border-box;
    min-inline-size: 0;
    font-size: 12.5px;
    --_chat-tool-leading: 1.4;
    line-height: var(--_chat-tool-leading);
    color: var(--cinder-text-muted);
    /* A group, folded or open, is its own block above the answer, a band of its own above it (the
     * 16px step: with the line itself, about 36px to the reply), never a bold first line of the
     * answer. It is padding, inside the group's box, so the row the transcript measures carries
     * it, and a turn with two groups (a step and its receipt) pays it twice, inside the visual
     * system's 400px of transcript. */
    padding-block-end: var(--cinder-space-4);
  }

  @container (min-width: 22rem) {
    .chat-tool-call-timeline {
      min-inline-size: min(20rem, 100%);
    }
  }

  .chat-tool-call-timeline:focus-visible {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow: var(--_cinder-focus-ring-shadow);
  }

  @media (forced-colors: active) {
    .chat-tool-call-timeline:focus-visible {
      outline: var(--cinder-ring-width) solid ButtonText;
    }
  }

  /* The summary's real child hit target is positioned from the summary. Keep that containing block
     scoped to the header: without it every collapsed timeline targets the message wrapper instead. */
  .chat-tool-call-timeline :global(summary.chat-tool-call-toggle) {
    display: flex;
    position: relative;
    z-index: 1;
    inline-size: 100%;
    min-inline-size: 0;
    /* The summary wraps to several lines on a phone: the chevron sits at the row's vertical
     * centre, as the geometry rule for a multi-line disclosure row requires. */
    align-items: center;
  }

  .chat-tool-call-timeline
    :global(summary.chat-tool-call-toggle .cinder-disclosure-trigger__chevron) {
    margin-block-start: 0;
  }

  /* Individual call rows keep their compact timeline treatment. The group trigger itself is the
   * shared DisclosureTrigger and owns its control, glyph, focus and touch contracts. */
  .chat-tool-call-row {
    display: flex;
    align-items: center;
    gap: var(--cinder-space-2);
    inline-size: 100%;
    min-inline-size: 0;
    /* The glyph and words stay compact, but the control itself is a real list-row target. */
    min-block-size: var(--cinder-control-height-xs);
    padding: 0;
    border: 0;
    /* The focus ring follows the corner: the app's rounded ring, never a square one. */
    border-radius: var(--cinder-radius-md);
    background: transparent;
    color: var(--cinder-text-default);
    font: inherit;
    font-size: var(--_cinder-chat-text-sm, var(--cinder-text-sm));
    font-weight: var(--cinder-font-medium);
    text-align: start;
    cursor: pointer;
  }

  /* A row that opens is a `<summary>`, drawn as the button it was: no marker, no selection on a
     double press. Its `<details>` adds no box of its own, as `DisclosureTrigger`'s adds none; a
     browser without `::details-content` keeps the box, which holds the two in the same order. */
  summary.chat-tool-call-row {
    list-style: none;
    -webkit-user-select: none;
    user-select: none;
  }

  summary.chat-tool-call-row::-webkit-details-marker {
    display: none;
  }

  /* A `<summary>` is painted as a link in forced colors; these read as buttons do. Chromium paints
     each part with a color of its own as a link too, so each part takes the summary's. An icon
     keeps its own color in forced colors, in a button and here alike. */
  @media (forced-colors: active) {
    summary.chat-tool-call-row {
      color: ButtonText;
    }

    summary.chat-tool-call-row :global(*:not(svg, svg *)),
    .chat-tool-call-timeline :global(summary.chat-tool-call-toggle *:not(svg, svg *)) {
      color: inherit !important;
    }
  }

  @supports selector(::details-content) {
    .chat-tool-call-fold {
      display: contents;
    }

    /* A closed row's details take no room in the list. */
    .chat-tool-call-fold:not([open])::details-content {
      position: absolute;
    }
  }

  .chat-tool-call-row:focus-visible {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow: var(--_cinder-focus-ring-shadow);
  }

  /* The step row takes the message's direction: the chevron leads at the inline start and points
     toward the text, as the open one points down in either. */
  :global(.chat-message-wrapper[data-message-direction='rtl']) .chat-tool-call-timeline {
    direction: rtl;
  }

  /* The summary paints at its text height and its explicit child owns the coarse-pointer target.
   * Step rows instead have real list-row targets, so adjacent expanded buttons have unambiguous
   * touch ownership while their glyphs and words remain compact. */
  @media (any-pointer: coarse) {
    /* The summary paints at its text height; its explicit child owns the 44px reachable region.
       A shared minimum height here would add a blank line before the answer. */
    .chat-tool-call-timeline :global(summary.chat-tool-call-toggle) {
      min-block-size: auto;
    }

    /* A step paints at its text height too and reaches 44px through a hit area that takes no
     * layout: drawn 44px tall, it left a blank band under its words above the approval card. */
    .chat-tool-call-row {
      position: relative;
      min-block-size: auto;
    }

    .chat-tool-call-row::after {
      content: '';
      position: absolute;
      inset-inline: 0;
      inset-block: min(0px, calc((100% - var(--cinder-touch-target-min)) / 2));
    }

    .chat-tool-call-hit-target {
      position: absolute;
      z-index: 0;
      pointer-events: auto;
      inset-inline: 0;
      inset-block: min(0px, calc((100% - var(--cinder-touch-target-min)) / 2));
    }
  }

  /* The header's phrases are fields: the step count, the tools, any failed or waiting counts and
   * the time. Each is one unbroken line fragment, so a narrow header wraps between phrases and
   * never inside one. The time takes the end of its line. */
  .chat-tool-call-summary {
    display: flex;
    flex: 1 1 auto;
    flex-wrap: wrap;
    align-items: baseline;
    /* The count and its phrases read as one sentence, "2 of 3 steps, 1 failed, 1 denied": each
     * phrase carries its comma and the next starts one space on. */
    column-gap: var(--cinder-space-2);
    min-inline-size: 0;
  }

  /* The running call's sentence is the host's own words and wraps like any sentence; only these
   * phrases are held to one line. */
  .chat-tool-call-summary-description,
  .chat-tool-call-summary-segment,
  .chat-tool-call-summary-duration {
    white-space: nowrap;
  }

  .chat-tool-call-running {
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  /* Keep the count together unless a translated count exceeds the entire row. */
  .chat-tool-call-summary-count {
    color: var(--cinder-text-default);
    flex: 0 0 auto;
    max-inline-size: 100%;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .chat-tool-call-summary-description {
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* What a folded one-step group found: muted, on the same line, cut first when the line is full. */
  .chat-tool-call-summary-result {
    flex: 0 1 auto;
    min-inline-size: 0;
    max-inline-size: 100%;
    overflow-wrap: anywhere;
    /* A result that does not fit beside the sentence wraps onto its own line, whole, and ends in
     * an ellipsis only past two lines: it is never cut to a stub at the end of the first. */
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
  }

  /* The sentence and what it found are muted, regular text: only the reply is body ink. */
  .chat-tool-call-summary-description,
  .chat-tool-call-summary-result {
    color: var(--cinder-text-muted);
    font-weight: var(--cinder-font-normal, 400);
  }

  /* On a phone column nothing of the result fits beside the sentence, and a bare "→…" says
   * nothing: it is left out, and the open row says it. */
  @container (max-width: 18.99rem) {
    .chat-tool-call-summary-result {
      display: none;
    }
  }

  /* The count and the time are plain muted facts beside the sentence, not a bold run of it. */
  .chat-tool-call-summary-count,
  .chat-tool-call-summary-duration {
    font-weight: var(--cinder-font-normal, 400);
  }

  .chat-tool-call-summary-duration {
    color: var(--cinder-text-muted);
  }

  .chat-tool-call-summary-segment,
  .chat-tool-call-summary-duration {
    font-variant-numeric: tabular-nums;
  }

  .chat-tool-call-summary-segment[data-problem] {
    color: var(--cinder-status-danger-text);
  }

  /* Waiting and expired are pending states, not failures: the warning tone, never danger. */
  .chat-tool-call-summary-segment[data-problem][data-tone='warning'] {
    color: var(--cinder-status-warning-text);
  }

  /* Danger is for failed counts only: answered, approved and denied read as quiet text. */
  .chat-tool-call-summary-segment[data-problem][data-tone='muted'] {
    color: var(--cinder-text-muted);
  }

  .chat-tool-call-summary-duration {
    flex: 0 0 auto;
    margin-inline-start: auto;
  }

  /* Short repeated-work metadata stays intrinsic, while an unusually long connector identifier
   * can yield and ellipsize instead of forcing the summary beyond its container. */
  /* Only the server draws these in an open run, so a run closed with no script still says them. */
  .chat-tool-call-timeline :global(details[open] > summary [data-folded-only]) {
    display: none;
  }

  .chat-tool-call-summary-tools {
    flex: 1 1 0;
    margin-inline-start: var(--cinder-space-1);
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    /* An identifier is code, as the tool is in an expanded row. */
    font-family: var(--cinder-font-mono);
    font-size: 12px;
  }

  .chat-tool-call-timeline[data-has-repeated-summary='true'] .chat-tool-call-summary {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    row-gap: var(--cinder-space-1);
  }

  .chat-tool-call-timeline[data-has-repeated-summary='true'] .chat-tool-call-summary-count {
    grid-column: 1 / -1;
  }

  .chat-tool-call-timeline[data-has-repeated-summary='true'] .chat-tool-call-summary-tools {
    grid-column: 1;
    grid-row: 2;
    flex: none;
    max-inline-size: 100%;
  }

  .chat-tool-call-timeline[data-has-repeated-summary='true'] .chat-tool-call-summary-duration {
    grid-column: 2;
    grid-row: 2;
  }

  /* A call's own argument (a command, an order) is the first thing a row gives up: one line that
   * takes what the sentence, the tool and the status leave and ends in an ellipsis, so it never
   * runs under the status and never takes a word of the sentence's room. The stacked grid below
   * keeps it on one line too, on a line of its own. */
  .chat-tool-call-argument {
    flex: 1 1 0;
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    overflow-wrap: normal;
    word-break: normal;
  }

  /* The sentence keeps its width and breaks only between words: it never shrinks to a column that
   * cuts "Using" in two. A long sentence wraps at spaces inside half the row. */
  .chat-tool-call-label {
    flex: 0 0 auto;
    min-inline-size: 0;
    max-inline-size: 50%;
    overflow-wrap: normal;
    color: var(--cinder-text-default);
  }

  /* In a narrow chat pending human-action headers leave raw tool names out; repeated completed
   * work keeps its tool/count identity in the collapsed header. The semantic title yields space
   * first, so the work identity and duration remain readable on a phone. */
  @container (max-width: 31.99rem) {
    /* Give the marker only the title line. Supporting text can use the whole row. */
    .chat-tool-call-row {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      align-items: start;
      row-gap: var(--cinder-space-1);
    }

    .chat-tool-call-label {
      grid-column: 2;
      grid-row: 1;
      max-inline-size: none;
      font-weight: var(--cinder-font-semibold);
    }

    .chat-tool-call-name {
      grid-column: 2;
      grid-row: 2;
    }

    .chat-tool-call-result {
      grid-column: 2 / -1;
      grid-row: 3;
    }

    /* The call's argument takes the line under the rest, across the whole row, so it never lands
     * in the title's cell beside the glyph. */
    .chat-tool-call-argument {
      grid-column: 2 / -1;
    }

    .chat-tool-call-status,
    .chat-tool-call-duration {
      grid-row: 1;
    }

    .chat-tool-call-status {
      grid-column: 3;
    }

    .chat-tool-call-duration {
      grid-column: 3;
      grid-row: 2;
    }

    /* A restrained row's words and answer are one box in the title's cell; the time stays beside
     * the status on that line. */
    [data-restrained='true'] .chat-tool-call-words {
      grid-column: 2;
      grid-row: 1;
    }

    [data-restrained='true'] .chat-tool-call-duration {
      grid-row: 1;
    }

    /* A waiting badge follows its step's words even when the row itself fills the column. */
    :global(
        [data-restrained='true']
          .chat-tool-call-item:is(
            [data-cinder-tool-call-status='waiting'],
            [data-cinder-tool-call-status='waiting-input']
          )
      )
      .chat-tool-call-row {
      grid-template-columns: auto minmax(0, max-content) auto;
      justify-content: start;
    }
  }

  /* A step lines up with its header in two columns: its status icon in the chevron's column and
   * its words on the header's text edge. An indent of its own put the icon a few pixels short of
   * the header's words and the step's words a step past them, so neither edge met anything. */
  /* The list and its items are Cinder Timeline's own elements, so they carry no scope class here:
   * their rules are global, and only the classes this component hands the Timeline are named. The
   * rows sit flush, with no gap between them. */
  :global(.chat-tool-call-list) {
    --cinder-timeline-row-gap: 0px;
    display: flex;
    flex-direction: column;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  @media (any-pointer: coarse) {
    /* A wrapped summary can otherwise overlap the first expanded row before either row's touch
     * target is considered. Keep a small dedicated lane between them: both painted lines stay
     * compact, while their 44px targets have separate ownership. */
    :global(.chat-tool-call-list) {
      margin-block-start: var(--cinder-space-4);
    }
  }

  /* What the agent said between steps. It starts on the steps' text edge (the status icon and its
   * gap in), is muted and at the notice size, one step under the answer's body size, and keeps the
   * message gap above and below. The rendered Markdown sets its own size and leading, so the size
   * is set on it too; the lines are a whole 21px at 13px. */
  :global(.chat-tool-call-narration) {
    margin-block: var(--cinder-space-1);
    padding-inline-start: calc(12px + var(--cinder-space-2));
    color: var(--cinder-text-muted);
    font-size: var(--_cinder-chat-text-sm, var(--cinder-text-sm));
    font-weight: var(--cinder-font-normal, 400);
  }

  :global(.chat-tool-call-narration .cinder-markdown-content) {
    color: inherit;
    font-size: var(--_cinder-chat-text-sm, var(--cinder-text-sm));
    line-height: calc(21 / 13);
  }

  :global(.chat-tool-call-list[hidden]),
  .chat-tool-call-details[hidden] {
    display: none;
  }

  /* A row is its status icon, a sentence title, the tool in muted monospace, and the time at the
   * end. The result line takes the room between them. */
  .chat-tool-call-name {
    flex: 0 1 auto;
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--cinder-font-mono);
    font-size: 12px;
    /* The row's line, not the tool's own. A 12px tool name on the unitless leading draws a 16.8px
     * line against the 18.2px line of the 13px title and status glyph beside it, and sat 0.7px
     * above their shared centre when it led the row. */
    line-height: calc(
      var(--_cinder-chat-text-sm, var(--cinder-text-sm)) * var(--_chat-tool-leading)
    );
    color: var(--cinder-text-default);
  }

  .chat-tool-call-label + .chat-tool-call-name {
    color: var(--cinder-text-muted);
  }

  /* A row with no result draws no empty box to share the free room with the argument. */
  .chat-tool-call-result:empty {
    display: none;
  }

  /* A zero basis: the result takes only the room the title, the tool and the time leave, so a long
   * result line is cut first and never squeezes them. */
  .chat-tool-call-result {
    flex: 1 1 0;
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .chat-tool-call-status,
  .chat-tool-call-duration {
    flex: none;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }

  /* A step's status and time end at the row's inline end, at every width. The first of them takes
   * the free room as its start margin: an empty result draws no box to flex (and a row with no
   * argument has nothing else that does), so without it they would follow the words. A restrained
   * row keeps its badge beside its words and sends only the time to the end (below). */
  .chat-tool-call-timeline:not([data-restrained='true']) .chat-tool-call-status,
  .chat-tool-call-timeline:not([data-restrained='true']) .chat-tool-call-duration {
    margin-inline-start: auto;
  }

  .chat-tool-call-timeline:not([data-restrained='true'])
    .chat-tool-call-status
    + .chat-tool-call-duration {
    margin-inline-start: 0;
  }

  /* At larger text sizes the status alone can consume the whole row. Give it
   * its own line, aligned under the title, before the title column collapses. */
  @container (max-width: 14rem) {
    .chat-tool-call-timeline:not([data-restrained='true']) .chat-tool-call-row {
      grid-template-columns: auto minmax(0, 1fr);
    }

    .chat-tool-call-timeline:not([data-restrained='true'])
      .chat-tool-call-row
      :is(.chat-tool-call-status, .chat-tool-call-duration) {
      grid-column: 2;
      grid-row: auto;
      margin-inline-start: 0;
      white-space: normal;
      overflow-wrap: anywhere;
    }

    .chat-tool-call-label {
      overflow-wrap: anywhere;
    }
  }

  /* The time is a fact about the step, not part of its answer: muted, and set well apart from it,
   * so an answer that ends in a number never runs into the time. */
  .chat-tool-call-duration {
    margin-inline-start: var(--cinder-space-3);
    color: var(--cinder-text-muted);
  }

  .chat-tool-call-row[data-inline-duration='true'] .chat-tool-call-duration {
    margin-inline-start: auto;
  }

  /* A restrained row keeps its words, its answer, its badge and its time together, not at the far
   * end of a wide column, so its words and answer share one box beside the badge and the time. The
   * answer follows the words where 8rem of it fits there (or all of a shorter one), and otherwise
   * takes the line under them, on their edge: it never squeezes the words onto more lines, and
   * never shrinks to a stub that says nothing (COR-2978). */
  [data-restrained='true'] .chat-tool-call-words {
    display: flex;
    flex: 0 1 auto;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--cinder-space-1) var(--cinder-space-2);
    min-inline-size: 0;
  }

  [data-restrained='true'] .chat-tool-call-words > .chat-tool-call-label {
    max-inline-size: 100%;
  }

  [data-restrained='true'] .chat-tool-call-result {
    flex: 1 1 8rem;
    max-inline-size: max-content;
  }

  [data-restrained='true'] .chat-tool-call-result:empty {
    display: none;
  }

  /* The answer's page, on its own line under the row and on the row's text edge. */
  .chat-tool-call-result-link {
    display: block;
    min-inline-size: 0;
    /* On the row's text edge: past its status icon and the gap after it, as the narration is. */
    margin-inline-start: calc(12px + var(--cinder-space-2));
    overflow-wrap: anywhere;
    color: var(--cinder-accent-text);
  }

  :global(.chat-tool-call-item[data-cinder-tool-call-status='failed']) .chat-tool-call-status {
    color: var(--cinder-status-danger-text);
  }

  .chat-tool-call-status-icon {
    display: inline-flex;
    flex: none;
    align-items: center;
    block-size: 1lh;
    color: var(--cinder-text-subtle);
  }

  .chat-tool-call-status-icon :global(svg) {
    inline-size: 12px;
    block-size: 12px;
  }

  .chat-tool-call-status-icon[data-status='succeeded'] {
    color: var(--cinder-status-success-text);
  }

  .chat-tool-call-status-icon[data-status='failed'] {
    color: var(--cinder-status-danger-text);
  }

  .chat-tool-call-status-icon[data-status='waiting'],
  .chat-tool-call-status-icon[data-status='waiting-input'] {
    color: var(--cinder-status-warning-text);
  }

  .chat-tool-call-status-icon[data-cinder-tool-activity-active] {
    animation: chat-tool-call-pulse 1.4s ease-in-out infinite;
  }

  .chat-tool-call-details {
    --cinder-code-block-padding: var(--cinder-space-3);
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 0;
    padding-block: 0 var(--cinder-space-2);
    padding-inline: var(--cinder-space-3) 0;
  }

  /* A folded run opens to its calls, one block each, with a muted "2 of 20" heading. */
  .chat-tool-call-repeated-call {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-block: var(--cinder-space-1);
  }

  .chat-tool-call-repeated-heading {
    font-size: 11.5px;
    color: var(--cinder-text-subtle);
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }

  .chat-tool-call-payload {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .chat-tool-call-payload-label {
    font-size: 11.5px;
    color: var(--cinder-text-subtle);
  }

  .chat-tool-call-payload-text {
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    color: var(--cinder-text-default);
  }

  /* The step under way turns in the header and on its row (COR-2283, R1). */
  .chat-tool-call-spinner,
  .chat-tool-call-row-spinner {
    display: inline-flex;
    flex: none;
    align-items: center;
    block-size: 1lh;
    /* The header's phrases align on a baseline, and a box with no text of its own has its bottom
       edge for one, which would push the sentence beside it below the spinner. The spinner is
       one text line tall, so it stands on the first line and the sentence keeps that line. */
    align-self: flex-start;
  }

  .chat-tool-call-spinner :global(.cinder-spinner),
  .chat-tool-call-row-spinner :global(.cinder-spinner) {
    inline-size: 12px;
    block-size: 12px;
  }

  /* A failed step's row wraps between its parts rather than cutting its Failed status off (R7). */
  :global(.chat-tool-call-item[data-cinder-tool-call-status='failed']) .chat-tool-call-row {
    flex-wrap: wrap;
    row-gap: var(--cinder-space-1);
  }

  /* What went wrong, in danger text, then the rest of the error, which wraps rather than scrolls. */
  .chat-tool-call-failure {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-2);
    min-inline-size: 0;
  }

  .chat-tool-call-failure-summary {
    display: flex;
    gap: var(--cinder-space-1);
    align-items: flex-start;
    margin: 0;
    color: var(--cinder-status-danger-text);
    overflow-wrap: anywhere;
    text-align: start;
  }

  .chat-tool-call-failure-summary :global(.chat-tool-call-failure-glyph) {
    flex: none;
    inline-size: 12px;
    block-size: 12px;
    margin-block: calc((1lh - var(--cinder-space-3)) / 2);
  }

  /* Plain text in the group, not a box inside it. */
  .chat-tool-call-diagnostic {
    margin: 0;
    color: var(--cinder-text-default);
    font-family: var(--cinder-font-mono);
    font-size: 12px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    text-align: start;
  }

  .chat-tool-call-failure-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: var(--cinder-space-3);
  }

  .chat-tool-call-failure-actions :global(.chat-tool-call-failure-action) {
    display: inline-flex;
    align-items: center;
    gap: var(--cinder-space-1);
    inline-size: auto;
    min-inline-size: 0;
    max-inline-size: none;
    padding-inline: var(--cinder-space-2);
  }

  .chat-tool-call-activity-icon {
    display: inline-flex;
    flex: none;
  }

  .chat-tool-call-activity-icon :global(svg) {
    inline-size: 12px;
    block-size: 12px;
  }

  .chat-tool-call-activity-icon[data-cinder-tool-activity-active] {
    animation: chat-tool-call-pulse 1.4s ease-in-out infinite;
  }

  @media (prefers-reduced-motion: reduce) {
    .chat-tool-call-activity-icon[data-cinder-tool-activity-active],
    .chat-tool-call-status-icon[data-cinder-tool-activity-active] {
      animation: none;
    }
  }

  @keyframes chat-tool-call-pulse {
    0%,
    100% {
      opacity: 0.6;
    }

    50% {
      opacity: 1;
    }
  }
</style>
