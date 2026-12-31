<script lang="ts">
  /**
   * One state of `/reviews`: the reviews of that state as a list with the open review beside it
   * (ListDetail). Waiting is longest-waiting first and answerable; Done is the latest decision first,
   * under its days, and read only. The page owns the queries and the writes; this owns the
   * selection, the notes typed with a denial, and the keys that act on the open review: A approves,
   * D denies, and 1 to 9 pick a choice (registered for this route, so they are listed in the `?` map
   * and never act in a field). J, K and Enter are ListDetail's own, and Enter also moves focus into
   * the open review's first control, and never decides it.
   *
   * Both open their first review on arrival when the panes sit side by side (ListDetail's
   * `openFirst`), and write it to the address. A decision opens the review after it and moves focus
   * to its row; a review that leaves the queue while it is open (the agent moved on) is said so in
   * its place, with one button to the next. Both are announced politely.
   */
  import { onDestroy, onMount, tick, untrack } from 'svelte';
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';

  import {
    Button,
    EdgeToEdgeList,
    formatCompactAge,
    formatDateTime,
    formatTimeOfDay,
    formatTimeZoneLabel,
    Link,
    ListDetail,
    LoadMore,
    SelectableRow,
    StatusDot,
    type ApprovalResolution,
    type DataListGroup,
  } from '@lostgradient/cinder';
  import { Check } from '@lucide/svelte';
  import { getReviewsHost } from '@lostgradient/bureau-sdk/reviews/svelte';
  import { useToolApprovalActions } from '@lostgradient/bureau-sdk/reviews/ui';
  import type { ApprovalOutcome } from '@lostgradient/bureau-sdk/reviews/ui';
  import type { ReviewsOperationTypes } from '@lostgradient/bureau-sdk/reviews';

  import { REVIEWS_COPY } from '~/src/application/copy/reviews.ts';
  import ListPageEmpty from '~/src/application/list-page-empty.svelte';
  import { phoneViewport } from '~/src/lib/phone-viewport.svelte.ts';
  import RowFacts from '~/src/lib/row-facts.svelte';
  import {
    getBureauReview,
    type BureauHumanWait,
    type BureauReview,
    type ListedReview,
  } from '~/src/lib/bureau-reviews.ts';
  import {
    calendarDay,
    clockTime,
    dateLine,
    lastHourLeft,
    viewerTimeZone,
    zoneLabel,
  } from '~/src/lib/format/clock.ts';
  import { agentLabel } from '~/src/lib/agent-label.ts';
  import { useAgentDisplayName } from '~/src/lib/agent-display-name.svelte.ts';
  import { holdDroppedFocus } from '~/src/lib/keep-focus-when-emptied.svelte.ts';
  import { routerSelectionLocationFor } from '~/src/lib/router-selection-location.ts';
  import { reviewsNavigation } from '~/src/lib/reviews-navigation.ts';
  import type { ScopeGate } from '~/src/lib/scopes.svelte.ts';
  import { shortcuts } from '~/src/lib/shortcuts.ts';
  import ApprovalPane from './approval-pane.svelte';
  import { pickChoice } from './choice-buttons.ts';
  import EngineReviewPane from './engine-review-pane.svelte';
  import QuestionPane from './question-pane.svelte';
  import RemoteAgentName from './remote-agent-name.svelte';
  import type { ReviewDecisionSubmission } from './review-decision-form.svelte';
  import {
    NO_LONGER_WAITING_LINGER_MILLISECONDS,
    callerNameOf,
    deadlineOf,
    neighbourKey,
    outsideAskerOf,
    outsideFactOf,
    ownFirst,
    resolutionTone,
    resolutionWord,
    reviewLineTwo,
    reviewTitle,
    type InboxItem,
  } from './review-items.ts';
  import type { ReviewOutcome } from './review-outcome.ts';

  /** The approval action currently sent from this panel, held only for its review round. */
  interface InFlightApproval {
    readonly reviewId: string;
    readonly round: number;
    readonly decision: 'approve' | 'deny';
  }

  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  /** The one clock the rows and the open review say their times on. */
  let displayedAt = $state(Date.now());

  interface ReviewsPanelProps {
    readonly mode: 'waiting' | 'done';
    readonly items: InboxItem[];
    /** `loading` until the list is read; `failed` when it could not be, which the page says. */
    readonly phase: 'loading' | 'failed' | 'ready';
    /** Another owner-visible waiting item is rendered above this panel. */
    readonly hasSupplementalWaiting?: boolean;
    /** The existing Done route, when that list has already produced a past decision. */
    readonly pastDecisionsHref?: string | undefined;
    /** Routes an ordinary activation of the past-decisions link through the current Reviews navigation. */
    readonly onSeePastDecisions?: ((event: MouseEvent) => void) | undefined;
    /** Whether a decision or an answer on one of the Bureau's reviews is being sent. */
    readonly resolving: boolean;
    /** Whether a decision on one of the workflow reviews is being sent. */
    readonly submitting: boolean;
    readonly submitGate?: ScopeGate | undefined;
    /** What became of the last decision or answer, when it was not simply taken. */
    readonly outcome: ReviewOutcome | undefined;
    /** Who the caller is (the principal's subject), so a review they decided reads "by you". */
    readonly viewer?: string | undefined;
    /**
     * The key of the review whose decision the Bureau refused because it was already resolved
     * (COR-2426): it is no longer waiting, and its place says so (row 26g). Set again for each refusal.
     */
    readonly refusedKey?: string | null;
    readonly hasMore?: boolean;
    readonly loadingMore?: boolean;
    readonly onLoadMore?: () => Promise<void>;
    readonly onApprovalOutcome: (
      seen: { id: string; round: number },
      outcome: ApprovalOutcome,
      receipt: ReviewsOperationTypes['bureau.reviews.resolve']['output'] | undefined,
      decision: 'approve' | 'deny',
      error: unknown,
    ) => void;
    readonly onAnswer: (review: BureauHumanWait, answer: unknown, onDone: () => void) => void;
    /** Sends a decision on a workflow review; `onDone` is called when it was taken, so the list can move on. */
    readonly onSubmit: (
      reviewId: string,
      submission: ReviewDecisionSubmission,
      onDone: () => void,
    ) => void;
    /** Whether a review is open, which the page reads: on a phone an open review is its own screen. */
    reviewOpen?: boolean;
  }

  let {
    mode,
    items,
    phase,
    hasSupplementalWaiting = false,
    pastDecisionsHref,
    onSeePastDecisions,
    resolving,
    submitting,
    submitGate,
    outcome,
    viewer,
    refusedKey = null,
    hasMore = false,
    loadingMore = false,
    onLoadMore,
    onApprovalOutcome,
    onAnswer,
    onSubmit,
    reviewOpen = $bindable(false),
  }: ReviewsPanelProps = $props();

  // The clock turns each minute, each second while an approval has less than an hour left, and at
  // the moment one's time is up.
  $effect(() => {
    let delay = MINUTE;
    for (const { review } of items) {
      const left = (deadlineOf(review) ?? displayedAt) - displayedAt;
      if (left > 0) delay = Math.min(delay, left > HOUR ? left - HOUR : Math.min(left, 1_000));
    }
    // poll-reason: clock
    const clock = setTimeout(() => (displayedAt = Date.now()), delay);
    return () => clearTimeout(clock);
  });

  /** The list's width beside the open review at a desktop width, and at a tablet's. */
  const LIST_WIDTH = 380;
  const TABLET_LIST_WIDTH = 280;
  /** Below this viewport width the list is the tablet's narrower one. */
  const DESKTOP_MINIMUM_WIDTH = 1024;
  const listWidth =
    typeof window !== 'undefined' && window.innerWidth < DESKTOP_MINIMUM_WIDTH
      ? TABLET_LIST_WIDTH
      : LIST_WIDTH;

  const zone = viewerTimeZone();
  const selection = routerSelectionLocationFor('/reviews', reviewsNavigation());
  let selectedKey = $state<string | null>(null);
  let saidOpen = $derived.by(() => {
    void selectedKey;
    return false;
  });
  // The page hides its heading and filters while a review is open on a phone; a panel that goes
  // away (the other tab) leaves nothing open.
  $effect(() => {
    reviewOpen = selectedKey !== null;
  });
  $effect(() => () => {
    reviewOpen = false;
  });
  let frameElement = $state<HTMLElement | undefined>();
  let detailElement = $state<HTMLElement | undefined>();
  let inFlightApproval = $state<InFlightApproval | undefined>();
  let wasResolving = false;
  $effect(() => {
    if ((wasResolving && !resolving) || outcome !== undefined) inFlightApproval = undefined;
    wasResolving = resolving;
  });
  /** The note typed with a denial, by review, so it stays with its review while another is open. */
  const notes = new SvelteMap<string, string>();
  const host = getReviewsHost();
  let pendingAdvance:
    { id: string; round: number; decision: 'approve' | 'deny'; run: () => void } | undefined;
  const actionsFor = useToolApprovalActions({
    ...host,
    onOutcome: (seen, approvalOutcome, receipt, error) => {
      inFlightApproval = undefined;
      const current = items.find((item) => item.key === `bureau:${seen.id}`)?.review;
      if (current?.kind === 'tool-approval' && current.round !== seen.round) return;
      const decision = pendingAdvance?.decision ?? 'approve';
      if (pendingAdvance?.id === seen.id && pendingAdvance.round === seen.round) {
        const advance = pendingAdvance;
        pendingAdvance = undefined;
        if (
          (approvalOutcome === 'applied' || approvalOutcome === 'outcome-not-written') &&
          current?.kind === 'tool-approval' &&
          current.round === seen.round
        )
          advance.run();
      }
      onApprovalOutcome(seen, approvalOutcome, receipt, decision, error);
    },
  });

  /**
   * The reviews this page decided, which leave the list at once: the list is read again only after
   * the decision, and until it is, the decided review would still be listed (and could be opened
   * and decided again). A key is forgotten once the list stops listing it.
   */
  const decided = new SvelteSet<string>();
  /**
   * COR-2426, rows 26g and 26h: the open review that is no longer waiting stays in the list for a
   * moment ({@link NO_LONGER_WAITING_LINGER_MILLISECONDS}) with "No longer waiting" in its place,
   * then leaves it (`departed`) and is announced. `lingering` holds it, as last listed, by key.
   */
  const lingering = new SvelteMap<string, { readonly item: InboxItem; readonly index: number }>();
  const departed = new SvelteSet<string>();
  const lingerTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const visible = $derived.by(() => {
    const listed = items.filter((item) => !decided.has(item.key) && !departed.has(item.key));
    const keys = new Set(listed.map((item) => item.key));
    for (const [key, held] of lingering) {
      if (!keys.has(key)) listed.splice(Math.min(held.index, listed.length), 0, held.item);
    }
    // One put back by its place stays among its own kind, so each band is drawn once.
    return mode === 'waiting' ? ownFirst(listed) : listed;
  });
  /** Whether Waiting holds both reviews with an outside asker and others, and so names each band. */
  const bothAskers = $derived(
    mode === 'waiting' &&
      visible.some(({ review }) => outsideAskerOf(review) !== undefined) &&
      visible.some(({ review }) => outsideAskerOf(review) === undefined),
  );
  $effect(() => {
    const listed = new Set(items.map((item) => item.key));
    untrack(() => {
      for (const key of decided) if (!listed.has(key)) decided.delete(key);
      for (const key of departed) if (!listed.has(key)) departed.delete(key);
    });
  });
  /** The waiting list as last read, with each review's place, so one that leaves can stay a moment. */
  let lastListed: readonly InboxItem[] = [];

  const selected = $derived(visible.find((item) => item.key === selectedKey));
  const lastKey = $derived(visible.at(-1)?.key);

  /** What the polite live region says: the last decision that landed, or a review that left. */
  let announcement = $state('');
  /**
   * The review a decision was sent for, until the review after it opens. The list is read again as
   * the decision lands, so the review can be gone from it a moment before the page moves on; it is
   * not "no longer waiting" then, it is decided.
   */
  let advancingKey = $state<string | null>(null);
  /** Whether the last review was decided with focus in the panel, which the empty state takes. */
  let focusOwed = $state(false);
  $effect(() => {
    // A refusal is written to `outcome`: the review stays, so nothing is being advanced from it.
    if (outcome !== undefined) untrack(() => (advancingKey = null));
  });

  /** The reviews the list has held, each where it last was, so one that left can stay a moment and be named. */
  const seen = new SvelteMap<string, { readonly item: InboxItem; readonly index: number }>();
  $effect(() => {
    for (const [index, item] of items.entries()) seen.set(item.key, { item, index });
  });
  function titleOf(key: string): string {
    const place = seen.get(key);
    return place === undefined ? '' : reviewTitle(place.item.review);
  }

  /**
   * Whether the open review left the waiting list without this page deciding it: the agent moved on,
   * someone decided it elsewhere, or the address names one that is not waiting. Its place says so.
   */
  const gone = $derived(
    mode === 'waiting' &&
      phase === 'ready' &&
      selectedKey !== null &&
      (lingering.has(selectedKey) ||
        (selected === undefined && advancingKey !== selectedKey && !decided.has(selectedKey))),
  );

  /**
   * The open review at `key` is no longer waiting: it stays in the list a moment, its place saying
   * so, then leaves it, and that is announced as a decision is (rows 26g, 26h).
   */
  function linger(key: string): void {
    if (lingering.has(key) || departed.has(key)) return;
    if (advancingKey === key) advancingKey = null;
    // The list may have let go of it already, while the decision that found it gone was on its way.
    const place = seen.get(key);
    if (place === undefined) return;
    lingering.set(key, place);
    lingerTimers.set(
      key,
      // poll-reason: timer
      setTimeout(() => {
        lingerTimers.delete(key);
        lingering.delete(key);
        // Still listed by the Bureau: it is waiting after all, and stays.
        if (items.some((candidate) => candidate.key === key)) return;
        departed.add(key);
        announcement = REVIEWS_COPY.announce(REVIEWS_COPY.announced.gone, titleOf(key));
      }, NO_LONGER_WAITING_LINGER_MILLISECONDS),
    );
  }
  onDestroy(() => {
    for (const timer of lingerTimers.values()) clearTimeout(timer);
    lingerTimers.clear();
  });

  /** When each review expired, for those the Bureau says expired: this page's clock proves nothing. */
  const ranOutAt = new SvelteMap<string, number>();
  /**
   * Reads the open review at `key` once, its time having run out at `deadline`. Until the Bureau
   * answers that it expired, and when it says otherwise or can't be read, its place says only that it
   * no longer waits.
   */
  async function readWhetherExpired(key: string, id: string, deadline: number): Promise<void> {
    try {
      const review = await getBureauReview(id);
      if (review.status === 'expired') ranOutAt.set(key, deadline);
    } catch {
      // The general sentence stays, which is true either way.
    }
  }
  /** What the place of the open review says once it no longer waits: when it expired, if that is why. */
  const goneMessage = $derived.by(() => {
    const at = selectedKey === null ? undefined : ranOutAt.get(selectedKey);
    if (at === undefined) return REVIEWS_COPY.noLongerWaiting.message;
    // The two formatters the approval card says an expiry with.
    return REVIEWS_COPY.noLongerWaiting.expired(
      `${formatTimeOfDay(at)} ${formatTimeZoneLabel(at)}`,
    );
  });

  // The open review left the list without this page deciding it: it lingers before it goes.
  $effect(() => {
    const listed = items;
    untrack(() => {
      if (mode === 'waiting' && phase === 'ready') {
        const left = lastListed.find(
          (item) => item.key === selectedKey && !listed.some((other) => other.key === item.key),
        );
        const deadline = left === undefined ? undefined : deadlineOf(left.review);
        if (left !== undefined && deadline !== undefined && deadline <= Date.now()) {
          void readWhetherExpired(left.key, left.review.id, deadline);
        }
      }
      const key = selectedKey;
      if (
        mode === 'waiting' &&
        phase === 'ready' &&
        key !== null &&
        advancingKey !== key &&
        !decided.has(key) &&
        lastListed.some((item) => item.key === key) &&
        !listed.some((item) => item.key === key)
      ) {
        linger(key);
      }
      lastListed = listed;
    });
  });

  // A decision the Bureau refused because the review was already resolved (row 26g).
  $effect(() => {
    const key = refusedKey;
    if (key === null) return;
    untrack(() => {
      if (key === selectedKey) linger(key);
    });
  });
  let lastListedSelection: string | null = null;
  $effect(() => {
    if (selected !== undefined) lastListedSelection = selected.key;
  });

  // Clear a selection that was visible when its queue drains. A missing deep link keeps its detail.
  $effect(() => {
    if (phase !== 'ready' || visible.length > 0) return;
    untrack(() => {
      const requested = selection.read('review');
      if (lastListedSelection === null || (requested ?? selectedKey) !== lastListedSelection) {
        return;
      }
      lastListedSelection = null;
      selectedKey = null;
      if (requested !== null) selection.write('review', null);
    });
  });
  $effect(() => {
    if (!gone || selectedKey === null) return;
    const key = selectedKey;
    // One that lingers is announced as it leaves the list.
    if (lingering.has(key) || departed.has(key)) return;
    untrack(() => {
      announcement = REVIEWS_COPY.announce(REVIEWS_COPY.announced.gone, titleOf(key));
    });
  });

  /**
   * Whether the keys that decide (A, D, 1 to 9) act. A decision opens the review after it at once,
   * and a key pressed while that review was still coming up, or a press already queued behind the
   * deciding one, would decide a review the person has not seen. The keys stay off from the
   * advance until the next review has rendered and been painted, so the next decision is a press
   * made after the person could see it.
   */
  let decisionKeysArmed = $state(true);

  /** Turns the deciding keys back on once the review that just opened has rendered and painted. */
  async function armDecisionKeysWhenSeen(): Promise<void> {
    decisionKeysArmed = false;
    await tick();
    requestAnimationFrame(() => requestAnimationFrame(() => (decisionKeysArmed = true)));
  }

  /** Moves focus to the row of the review at `key`, so its ring says where the list now is. */
  async function focusRow(key: string): Promise<void> {
    await tick();
    const rows = frameElement?.querySelectorAll<HTMLElement>('[data-review-row]') ?? [];
    const row = [...rows].find((element) => element.getAttribute('data-review-row') === key);
    // `data-review-row` lands on the row's primary button itself, so the row is what takes focus.
    (row?.querySelector<HTMLElement>('.cinder-selectable-row__primary') ?? row)?.focus();
  }

  /**
   * The function that opens the review after `key` once `key` is decided, and says `message`
   * politely. It opens that review only if `key` is still the open one then.
   */
  function advancer(key: string, message: string): () => void {
    const next = neighbourKey(visible, key);
    advancingKey = key;
    const held = frameElement?.contains(document.activeElement) === true;
    return () => {
      if (advancingKey === key) advancingKey = null;
      decided.add(key);
      announcement = message;
      // The list is read again as the decision lands, so the review chosen to follow may be gone too.
      if (selectedKey === key) {
        const target = visible.some((item) => item.key === next) ? next : null;
        selectedKey = target;
        void armDecisionKeysWhenSeen();
        if (target !== null) void focusRow(target);
        else focusOwed = held;
      }
    };
  }

  /** Opens the oldest review still waiting, from the place a review that left was shown. */
  function openNext(): void {
    const first = visible[0]?.key ?? null;
    selectedKey = first;
    if (first !== null) void focusRow(first);
  }

  /** Sends a decision on the open approval, then opens the review after it. */
  function decide(
    review: Extract<BureauReview, { kind: 'tool-approval' }>,
    resolution: ApprovalResolution,
  ): void {
    if (mode !== 'waiting' || resolving || review.status !== 'pending') return;
    if (resolution.decision !== 'approve' && resolution.decision !== 'deny') return;
    const actions = actionsFor(review);
    if (actions.disabled) return;
    inFlightApproval = {
      reviewId: review.id,
      round: review.round,
      decision: resolution.decision,
    };
    const note = resolution.reason;
    const denied = resolution.decision === 'deny';
    const word = denied ? REVIEWS_COPY.announced.denied : REVIEWS_COPY.announced.approved;
    const advance = advancer(
      `bureau:${review.id}`,
      REVIEWS_COPY.announce(word, reviewTitle(review)),
    );
    const onDone = (): void => {
      notes.delete(`${review.id}:${review.round}`);
      advance();
    };
    pendingAdvance = {
      id: review.id,
      round: review.round,
      decision: denied ? 'deny' : 'approve',
      run: onDone,
    };
    if (denied) actions.deny(note);
    else if (resolution.remember) actions.remember(note);
    else actions.approve(note);
  }

  /** Uses the same controls for keys and pointer input, including the confirmation step. */
  function pressApprovalControl(action: 'approve' | 'deny'): void {
    if (!decisionKeysArmed || selected?.review.kind !== 'tool-approval') return;
    const selector =
      action === 'approve'
        ? 'button[data-cinder-approval-approve], .cinder-inline-confirm__two-press button'
        : 'button[data-cinder-approval-deny]';
    detailElement?.querySelector<HTMLButtonElement>(selector)?.click();
  }

  /** Moves focus to the first control of the open review's decision or answer, and presses none. */
  function focusDecision(): void {
    const region = detailElement?.querySelector<HTMLElement>(
      '.cinder-approval-card__actions, .ib-review-detail__decision, .ib-review-detail__answer',
    );
    region
      ?.querySelector<HTMLElement>(
        '[role="radio"]:not([aria-disabled="true"]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled])',
      )
      ?.focus();
  }

  /**
   * Enter on a row opens it (ListDetail's own), and here also takes focus into its first control:
   * the note field or the first choice. It never decides: a review is decided by a click, or by
   * activating a focused button. ListDetail has opened the row by the time this runs, and the key's
   * own default is cancelled: a browser sends what follows a keydown (Enter's keypress, which presses
   * a button and submits a form) to whatever holds focus then, and by then focus is in the review.
   */
  function handleFrameKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' || mode !== 'waiting') return;
    const target = event.target;
    if (
      !(target instanceof Element) ||
      target.closest('.cinder-selectable-row__primary') === null
    ) {
      return;
    }
    event.preventDefault();
    void tick().then(focusDecision);
  }

  onMount(() => {
    if (mode !== 'waiting') return;
    const group = REVIEWS_COPY.shortcutGroup;
    const scope = { route: '/reviews' } as const;
    const removals = [
      shortcuts.register({
        keys: ['a'],
        label: REVIEWS_COPY.approveShortcut,
        group,
        scope,
        handler: () => pressApprovalControl('approve'),
      }),
      shortcuts.register({
        keys: ['d'],
        label: REVIEWS_COPY.denyShortcut,
        group,
        scope,
        handler: () => pressApprovalControl('deny'),
      }),
      ...Array.from({ length: 9 }, (_, index) =>
        shortcuts.register({
          keys: [String(index + 1)],
          label: REVIEWS_COPY.pickShortcut(index + 1),
          group,
          scope,
          handler: () => {
            if (selected?.review.kind === 'human-wait' && decisionKeysArmed) {
              pickChoice(detailElement, index + 1);
            }
          },
        }),
      ),
    ];
    return () => {
      for (const remove of removals) remove();
    };
  });

  /** What a workflow review's decision is announced as. */
  function engineDecisionWord(decision: ReviewDecisionSubmission['decision']): string {
    if (decision === 'approved') return REVIEWS_COPY.announced.approved;
    if (decision === 'needs-changes') return REVIEWS_COPY.announced.sentBack;
    return REVIEWS_COPY.decided.rejected;
  }

  const displayName = useAgentDisplayName();

  function agentOf(review: ListedReview): string | undefined {
    return review.kind === 'engine-review' ? undefined : review.agentName;
  }

  /** The day a decided review is listed under: "Today", "Yesterday", then the date, with the zone at the right. */
  function dayGroup(item: InboxItem): DataListGroup {
    const now = Date.now();
    const at = item.review.resolution?.decidedAt ?? item.review.requestedAt;
    const detail = zoneLabel(now, zone);
    const days = calendarDay(now, zone) - calendarDay(at, zone);
    if (days <= 0) return { key: 'today', label: REVIEWS_COPY.day.today, detail };
    if (days === 1) return { key: 'yesterday', label: REVIEWS_COPY.day.yesterday, detail };
    return { key: `day-${String(calendarDay(at, zone))}`, label: dateLine(at, zone), detail };
  }

  /** The band a waiting review is listed under when both kinds wait. */
  function askerGroup(item: InboxItem): DataListGroup {
    const asker = outsideAskerOf(item.review) === undefined ? 'own' : 'outside';
    return { key: asker, label: REVIEWS_COPY.asker[asker] };
  }

  /** Whether the empty state is the panel: nothing is listed and no review is open or named. */
  const emptied = $derived(
    phase === 'ready' &&
      visible.length === 0 &&
      selectedKey === null &&
      selection.read('review') === null &&
      !(mode === 'waiting' && hasSupplementalWaiting),
  );
  /*
   * A decision takes the focused button away before the panel is redrawn as the empty state, so
   * whether focus was in the panel is read when the decision is sent (COR-3457).
   */
  $effect(() => {
    if (!emptied || !focusOwed) return;
    focusOwed = false;
    void holdDroppedFocus(() => document.querySelector('[data-list-empty="reviews"]'));
  });
</script>

<!-- Said politely when a decision lands or a review leaves, so it is told whatever the screen shows
     (it outlives the list, which the last decision empties). -->
<p class="cinder-sr-only" role="status" aria-live="polite" data-testid="reviews-announcement">
  {announcement}
</p>

{#snippet goneDetail()}
  <div class="ib-review-gone" data-testid="review-gone">
    <p class="ib-review-gone__message">
      <Check aria-hidden="true" size={18} />
      <span>{goneMessage}</span>
    </p>
    <Button variant="primary" onclick={openNext} label={REVIEWS_COPY.noLongerWaiting.next} />
  </div>
{/snippet}

{#snippet keysHint()}
  <p class="ib-reviews__hint">{REVIEWS_COPY.keysHint}</p>
{/snippet}

{#if emptied}
  <!-- The one list-page empty state (owner report, 2026-11-19), with the Reviews icon. Nothing is
       made here, so it has no create action. -->
  {#if mode === 'waiting'}
    <ListPageEmpty
      view="reviews"
      kind="done"
      title={REVIEWS_COPY.allCaughtUp}
      description={REVIEWS_COPY.nothingWaiting}
    >
      {#snippet children()}
        {#if pastDecisionsHref !== undefined}
          <Link variant="more" href={pastDecisionsHref} onclick={onSeePastDecisions}
            >{REVIEWS_COPY.pastDecisions}</Link
          >
        {/if}
      {/snippet}
    </ListPageEmpty>
  {:else}
    <ListPageEmpty
      view="reviews"
      title={REVIEWS_COPY.nothingDecided}
      description={REVIEWS_COPY.nothingDecidedDescription}
    />
  {/if}
{:else if phase !== 'failed'}
  <!-- The host is measured, so the frame below can follow the page once ListDetail shows one pane
       at a time (below its `pushBelow`, 600px of its own width, the frame's width): reviews.css. -->
  <EdgeToEdgeList gutter="var(--weft-outlet-gutter)" class="ib-reviews__frame-host">
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="ib-reviews__frame"
      data-shortcut-region="list-detail"
      data-mode={mode}
      bind:this={frameElement}
      onkeydown={handleFrameKeydown}
    >
      <ListDetail
        pushBelow={600}
        items={visible}
        key={(item: InboxItem) => item.key}
        label={REVIEWS_COPY.listLabel[mode]}
        detailLabel={REVIEWS_COPY.detailLabel}
        backLabel={REVIEWS_COPY.heading}
        emptyTitle={REVIEWS_COPY.noReviewSelected}
        emptyDescription={REVIEWS_COPY.chooseReview}
        loading={phase === 'loading'}
        loadingRows={3}
        loadingLabel={REVIEWS_COPY.loading}
        openFirst
        reopenFirst={mode !== 'waiting'}
        defaultListWidth={listWidth}
        bind:selectedKey
        selectionParameter="review"
        selectionLocation={selection}
        storageKey="interborough-reviews"
        {...phoneViewport.current ? {} : { header: keysHint }}
        {...gone ? { notFound: goneDetail } : {}}
        {...mode === 'done' ? { groupBy: dayGroup } : bothAskers ? { groupBy: askerGroup } : {}}
      >
        {#snippet list(item, row)}
          <SelectableRow
            layout="status"
            selected={row.selected}
            selectedState="current"
            onclick={row.open}
            data-review-row={item.key}
            data-kind={item.review.kind}
          >
            {#snippet status()}
              {#if mode === 'done'}
                <StatusDot
                  status={resolutionTone(item.review)}
                  label={resolutionWord(item.review, viewer)}
                />
              {:else if lingering.has(item.key)}
                <StatusDot status="neutral" label={REVIEWS_COPY.announced.gone} />
              {:else}
                <StatusDot word={REVIEWS_COPY.listLabel.waiting} />
              {/if}
            {/snippet}
            {#snippet title()}<span class="ib-review-row__title">{reviewTitle(item.review)}</span
              >{/snippet}
            {#snippet description()}
              {@const agent = agentOf(item.review)}
              {@const agentName =
                agent === undefined ? undefined : agentLabel(displayName(agent), undefined)}
              {@const line = reviewLineTwo(item.review, undefined)}
              {@const from = line.from ?? agentName}
              {@const outside = outsideFactOf(item.review)}
              {@const callerName = callerNameOf(item.review)}
              <!-- The agent's name takes the ellipsis; the irreversible consequence stays separate. -->
              <span
                class="ib-review-row__kind"
                class:ib-review-row__kind--outside={outside !== undefined}
              >
                <span class="ib-review-row__from"
                  ><RowFacts
                    facts={[
                      line.kind,
                      ...(outside === undefined ? [] : [outside]),
                      ...(from === undefined ? [] : [from]),
                    ]}
                    prose
                    >{#snippet fact(
                      text,
                    )}{#if text === outside && callerName !== undefined}<RemoteAgentName
                          name={callerName}
                          around={REVIEWS_COPY.outside.remoteAgent.namedFact}
                        />{:else}{text}{/if}{/snippet}</RowFacts
                  ></span
                >
              </span>
            {/snippet}
            {#snippet time()}
              {@const deadline = lingering.has(item.key) ? undefined : deadlineOf(item.review)}
              {@const left =
                deadline === undefined ? undefined : lastHourLeft(deadline, displayedAt)}
              {#if mode === 'done'}
                {@const decidedAt = item.review.resolution?.decidedAt ?? item.review.requestedAt}
                <time datetime={new Date(decidedAt).toISOString()}
                  >{clockTime(decidedAt, zone)}</time
                >
              {:else if left !== undefined && deadline !== undefined}
                <time
                  class="ib-review-row__expires"
                  datetime={new Date(deadline).toISOString()}
                  title={formatDateTime(deadline, { now: displayedAt, timeZone: zone })}
                  >{REVIEWS_COPY.expiresIn(left)}</time
                >
              {:else}
                <time
                  datetime={new Date(item.review.requestedAt).toISOString()}
                  title={formatDateTime(item.review.requestedAt, {
                    now: displayedAt,
                    timeZone: zone,
                  })}
                  >{formatCompactAge(item.review.requestedAt, {
                    now: displayedAt,
                    timeZone: zone,
                  })}</time
                >
              {/if}
            {/snippet}
            {#snippet meta()}
              {@const risk = reviewLineTwo(item.review, undefined).risk}
              <span
                class="ib-review-row__risk"
                hidden={risk === undefined}
                data-testid="review-row-risk">{risk ?? ''}</span
              >
            {/snippet}
          </SelectableRow>
          {#if mode === 'done' && item.key === lastKey && onLoadMore !== undefined}
            <LoadMore
              {hasMore}
              loading={loadingMore}
              {onLoadMore}
              buttonLabel={REVIEWS_COPY.loadMore}
              endOfListMessage=""
            />
          {/if}
        {/snippet}
        {#snippet detail(item)}
          <div class="ib-reviews__detail" bind:this={detailElement}>
            <!-- One pane per review: a draft, a note or a section decision made on one never carries to
               the next, so the answer posted always belongs to the review shown. -->
            {#key item.key}
              {#if lingering.has(item.key)}
                <!-- No longer waiting, while its row stays a moment (rows 26g, 26h). -->
                {@render goneDetail()}
              {:else if item.review.kind === 'tool-approval'}
                {@const review = item.review}
                <ApprovalPane
                  {review}
                  now={displayedAt}
                  actions={actionsFor(review)}
                  bind:note={
                    () => notes.get(`${review.id}:${review.round}`) ?? '',
                    (value) => notes.set(`${review.id}:${review.round}`, value)
                  }
                  deciding={inFlightApproval?.reviewId === review.id &&
                  inFlightApproval.round === review.round
                    ? inFlightApproval.decision
                    : undefined}
                  outcome={outcome?.reviewId === review.id ? outcome : undefined}
                  onDecide={(resolution) => decide(review, resolution)}
                />
              {:else if item.review.kind === 'human-wait'}
                {@const review = item.review}
                <QuestionPane
                  {review}
                  now={displayedAt}
                  bind:saidOpen
                  answering={resolving}
                  outcome={outcome?.reviewId === review.id ? outcome : undefined}
                  onAnswer={(answer) =>
                    onAnswer(
                      review,
                      answer,
                      advancer(
                        item.key,
                        REVIEWS_COPY.announce(REVIEWS_COPY.announced.answered, reviewTitle(review)),
                      ),
                    )}
                />
              {:else}
                <EngineReviewPane
                  review={item.review}
                  now={displayedAt}
                  {submitting}
                  {submitGate}
                  {viewer}
                  onSubmit={(reviewId, submission) =>
                    onSubmit(
                      reviewId,
                      submission,
                      advancer(
                        item.key,
                        REVIEWS_COPY.announce(
                          engineDecisionWord(submission.decision),
                          reviewTitle(item.review),
                        ),
                      ),
                    )}
                />
              {/if}
            {/key}
          </div>
        {/snippet}
      </ListDetail>
    </div>
  </EdgeToEdgeList>
{/if}
