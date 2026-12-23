import type { ApprovalState } from '@lostgradient/cinder';
import type { Message } from '../conversation-model.ts';

/**
 * The words the composer drawer says while an approval waits on the person: the words of the
 * approval row's waiting badge (`toolCallStatusText('waiting')`), as a sentence (COR-3315).
 */
export const APPROVAL_DRAWER_TEXT = 'Waiting for approval.';

/** The drawer's action: it takes the person to the approval that waits. */
export const APPROVAL_DRAWER_ACTION = 'Review approval';
/** Accessible name for the compact group that points to the waiting approval. */
export const APPROVAL_DRAWER_LABEL = 'Approval waiting';

/** Returns whether the whole approval context fits, allowing space reclaimable by the drawer. */
export function approvalCardFitsViewport(
  card: Pick<DOMRectReadOnly, 'top' | 'bottom' | 'left' | 'right'>,
  viewport: Pick<DOMRectReadOnly, 'top' | 'bottom' | 'left' | 'right'>,
  reclaimableBlockSize = 0,
): boolean {
  return (
    card.top >= viewport.top - 1 &&
    card.bottom <= viewport.bottom + reclaimableBlockSize + 1 &&
    card.left >= viewport.left - 1 &&
    card.right <= viewport.right + 1
  );
}

/**
 * The transcript's visible box for an approval, measured the same whether the reminder is on screen
 * or not: the box the transcript has with the reminder absent (the "tall" box). The reminder sits
 * in the composer's column and takes room from the transcript while it shows, so the box the
 * transcript reports depends on the reminder; judging the row against that box makes the
 * reminder's presence an input to its own cause, and the reminder flaps at the end of the
 * transcript. `reminderBlockSize` is the room the reminder takes (its height and margins), added
 * back to the bottom only while `reminderShown` says `viewport` excludes it.
 */
export function approvalVisibleBox<T extends Pick<DOMRectReadOnly, 'top' | 'bottom'>>(
  viewport: T & Pick<DOMRectReadOnly, 'left' | 'right'>,
  reminderShown: boolean,
  reminderBlockSize: number,
): Pick<DOMRectReadOnly, 'top' | 'bottom' | 'left' | 'right'> {
  return {
    top: viewport.top,
    bottom: viewport.bottom + (reminderShown ? reminderBlockSize : 0),
    left: viewport.left,
    right: viewport.right,
  };
}

/**
 * Whether a pending approval's row of decision buttons (or the whole card, when it draws none) is
 * wholly inside the transcript's tall box, the single predicate that decides whether the reminder
 * shows: it shows when this is false. It gives the same answer with the reminder on screen and off,
 * because the box is the reminder-absent one in both.
 *
 * Jump to latest is not drawn while the reminder shows, and the band it floats in goes with it, so
 * the band is judged as it would be with the reminder off: `jumpBandShift` is the room to take off
 * the box for a band that would be drawn but is not laid out now (negative), or to give back for
 * one laid out now that would not be drawn (positive). Judged on what is laid out, the reminder
 * would hide the band, the row would fit the taller box, the reminder would go, and the band would
 * come back over the row.
 */
export function approvalRowVisible(
  row: Pick<DOMRectReadOnly, 'top' | 'bottom' | 'left' | 'right'>,
  viewport: Pick<DOMRectReadOnly, 'top' | 'bottom' | 'left' | 'right'>,
  reminderShown: boolean,
  reminderBlockSize: number,
  jumpBandShift = 0,
): boolean {
  return approvalCardFitsViewport(
    row,
    viewport,
    (reminderShown ? reminderBlockSize : 0) + jumpBandShift,
  );
}

/**
 * The room kept clear below a pending approval card, in pixels: the visible gap of `--cinder-space-3`
 * (0.75rem at the root size). The decision buttons' hit area reaches below their painted edge, so a
 * card pressed against the composer would leave that overhang under the composer.
 */
export const APPROVAL_BOTTOM_CLEARANCE = 12;

/**
 * How far a small decision button's 44px hit area reaches below its 28px painted edge, in pixels:
 * the least room the decision row can keep above the transcript's end without its buttons' hit
 * area passing under the composer.
 */
export const APPROVAL_BUTTON_HIT_OVERHANG = 8;

/**
 * The room kept under the decision row at the transcript's end, in pixels, while the transcript
 * can still scroll: the end edge's fade (24px, `--cinder-space-6`) and an 8px margin, so the row
 * is neither washed out by the fade nor on the edge of where the reminder shows.
 */
export const APPROVAL_END_FADE_CLEARANCE = 32;

/**
 * The box an approval must show inside the transcript: from the decision row's top down to the
 * card's bottom edge plus the clearance, so the buttons and their hit overhang clear the composer.
 * A card that draws no row, or one taller than the transcript box, is judged by the row alone.
 */
export function approvalReviewBox(
  row: Pick<DOMRectReadOnly, 'top' | 'bottom' | 'left' | 'right'>,
  card: Pick<DOMRectReadOnly, 'top' | 'bottom'>,
  boxBlockSize: number,
): Pick<DOMRectReadOnly, 'top' | 'bottom' | 'left' | 'right'> {
  const bottom = card.bottom + APPROVAL_BOTTOM_CLEARANCE;
  if (bottom - row.top > boxBlockSize) return row;
  return { top: row.top, bottom: Math.max(row.bottom, bottom), left: row.left, right: row.right };
}

/**
 * Whether a waiting approval card, with the clearance kept under it, is taller than the transcript's
 * box: then it cannot be shown whole, and its decision buttons are what the page shows.
 */
export function approvalTallerThanTranscript(
  card: Pick<DOMRectReadOnly, 'top' | 'bottom'>,
  viewport: Pick<DOMRectReadOnly, 'top' | 'bottom'>,
  clearance = APPROVAL_BOTTOM_CLEARANCE,
): boolean {
  return card.bottom + clearance - card.top > viewport.bottom - viewport.top + 0.5;
}

/**
 * How far the transcript scrolls, in pixels (positive scrolls down), to bring a waiting approval
 * into view when it opens or the chat opens on it (COR-2327). A card that fits the transcript with
 * the clearance under it is shown whole: scrolled down until its bottom and the clearance are in
 * view, or up until its top is. A card taller than the transcript has its bottom, where Deny and
 * Approve are, aligned to the transcript's bottom with the clearance to spare; its top may scroll
 * off. Half a pixel of rounding is no shift.
 */
export function approvalArrivalShift(
  card: Pick<DOMRectReadOnly, 'top' | 'bottom'>,
  viewport: Pick<DOMRectReadOnly, 'top' | 'bottom'>,
  clearance = APPROVAL_BOTTOM_CLEARANCE,
): number {
  const below = card.bottom + clearance - viewport.bottom;
  let shift = 0;
  if (approvalTallerThanTranscript(card, viewport, clearance)) shift = below;
  else if (below > 0) shift = below;
  else if (card.top < viewport.top) shift = card.top - viewport.top;
  return Math.abs(shift) <= 0.5 ? 0 : shift;
}

/**
 * Where a waiting approval's arrival placement rests (COR-2327): `approvalArrivalShift`, except that
 * a card that fits the transcript rests at the transcript's end whenever the end still shows it
 * whole. `toEnd` is how far the transcript can still scroll down. The end is where the transcript's
 * own pin to its last message puts it, so the placement and the pin come to rest in one place
 * whichever of them runs last; a card stopped with its bottom on the clearance would rest the
 * transcript's end padding, less the clearance, above the pin.
 */
export function approvalArrivalRestShift(
  card: Pick<DOMRectReadOnly, 'top' | 'bottom'>,
  viewport: Pick<DOMRectReadOnly, 'top' | 'bottom'>,
  toEnd: number,
  clearance = APPROVAL_BOTTOM_CLEARANCE,
  keepTopClear = false,
): number {
  const shift = approvalArrivalShift(card, viewport, clearance);
  let result = shift;
  if (
    shift >= 0 &&
    toEnd > 0.5 &&
    toEnd >= shift &&
    !approvalTallerThanTranscript(card, viewport, clearance)
  ) {
    // Scrolled to the end the card moves up by `toEnd`, past where its bottom and the clearance
    // show, so it is whole there while its top is still in view.
    result = card.top - toEnd >= viewport.top - 0.5 ? toEnd : shift;
  }
  if (!keepTopClear) return result;
  // Under a header laid over the transcript (`viewport.top` is already below it), ranked:
  //   1. The decision row, whose bottom is the card's, rests whole above the transcript's end fade
  //      and so above where the reminder would stand (the transcript's end, which the reminder
  //      shows below). This always wins, and it is a shift down only as far as the transcript can
  //      still scroll (at its end the fade is off).
  //   2. When the unit also fits there, its top rests on the header's line (the shift above,
  //      limited so the top never passes it).
  //   3. When it does not fit, it shifts by only the deficit: the label row passes under the header
  //      and the top fade, and the card, below it, stays clear.
  //
  // Each case names one resting position, so a second pass from there is no shift: a rule that
  // pulled the decision row down in one pass and the label row back up in the next never settled.
  const toTop = card.top - viewport.top;
  const toFadeLine = card.bottom - (viewport.bottom - APPROVAL_END_FADE_CLEARANCE);
  const limited = (wanted: number): number => {
    const reachable = Math.min(wanted, Math.max(toEnd, 0));
    return Math.abs(reachable) <= 0.5 ? 0 : reachable;
  };
  // Does not fit between the header's line and the fade line: the label row is what passes under
  // the header. A decision row below the fade line comes up to it. One already above the line, in
  // the box's lower half, rests where it is, which at the transcript's end is the end: scrolling
  // up off the end to give the label back a few pixels brings Jump to latest, whose band shrinks
  // the transcript and feeds this placement until the card has left the view. Only a decision row
  // higher than that, scrolled off the top, comes down to the line.
  if (toFadeLine > toTop + 0.5) {
    if (toFadeLine > 0) return limited(toFadeLine);
    const lowerHalf = card.bottom >= (viewport.top + viewport.bottom) / 2;
    return lowerHalf ? 0 : limited(toFadeLine);
  }
  // Fits: its top on the header's line, or the transcript's end where that comes first. One place,
  // from wherever the unit starts: resting it wherever it happened to stand between the two lines
  // left it on the fade line when it came from below and on the header's line when it came from the
  // end, so the same card in the same box rested in two places.
  return limited(toTop);
}

/**
 * How far the transcript scrolls to place the waiting approval `card` (positive scrolls down), by
 * the one rule Chat and a host that brings the approval into view itself both use: the card and the
 * row that labels it as one unit, in the transcript's arrival box, resting at the transcript's end
 * where that clears any header laid over the top, and never with the unit's top under that header.
 * `null` while the layout is not measured.
 */
export function approvalPlacementShift(transcript: HTMLElement, card: HTMLElement): number | null {
  const unit = approvalUnitBox(card);
  // A trailing host affordance (such as Review in deck) may sit after the decision row. When the
  // card is taller than the arrival box the placement is judged by the decision row alone.
  const actionRow = approvalActionRow(card);
  const box = approvalArrivalBox(transcript);
  // Keep the full labeled unit at its established resting place whenever it fits. Under an overlay
  // the transcript's end fade is the protected edge; elsewhere the ordinary button clearance is.
  const fullUnitClearance =
    approvalOverlayCovered(transcript) > 0
      ? APPROVAL_END_FADE_CLEARANCE
      : APPROVAL_BOTTOM_CLEARANCE;
  const fullUnitFits = unit.bottom + fullUnitClearance - unit.top <= box.bottom - box.top + 0.5;
  // The card itself, with the clearance, fits the box when only the label row above it is what
  // makes the unit too tall. Then the card is placed whole, its bottom edge and any trailing
  // affordance clear of the end fade and the docked bar, and the label row passes under the
  // header by the deficit (rank 3 below), rather than leaving the card's bottom cut off. Only a
  // card taller than the box is judged by its decision row.
  const cardBox = card.getBoundingClientRect();
  const cardFits = cardBox.bottom + fullUnitClearance - cardBox.top <= box.bottom - box.top + 0.5;
  const placementUnit =
    actionRow === null || fullUnitFits || cardFits
      ? unit
      : { ...unit, bottom: Math.max(unit.top, actionRow.getBoundingClientRect().bottom) };
  if (placementUnit.bottom - placementUnit.top <= 0 || box.bottom - box.top <= 0) return null;
  const toEnd = transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop;
  const shift = approvalArrivalRestShift(
    placementUnit,
    box,
    toEnd,
    APPROVAL_BOTTOM_CLEARANCE,
    approvalOverlayCovered(transcript) > 0,
  );
  if (shift === null || placementUnit === unit || actionRow === null) return shift;
  return keepFirstQuestionClear(transcript, card, actionRow, box, shift);
}

/** The text a pending approval row asks, which the person reads before deciding. */
const APPROVAL_QUESTION_SELECTOR = '.cinder-approval-card__row-question';

/**
 * Where the placement rests when it is judged by the decision row alone (the card is taller than
 * the box), kept from hiding the card's first question under the header. Resting the decision row
 * on the end fade's clearance can leave the question a few pixels under the top edge of the box,
 * where the header's fade washes it out: at 320 by 640 the first of two approvals rested with its
 * question 8.5px above the box (COR-3328). The question is the one line the person must read, and
 * the decision row needs only its buttons' whole hit area above the end, so the shift is cut to bring
 * the question to the box's top where the row then still clears the box's end by
 * {@link APPROVAL_BUTTON_HIT_OVERHANG}; where it would not, the question and the row cannot both show
 * and the shift stands. A card with no question, or no shift, is left as it was.
 *
 * A browser can round a scroll position to a whole pixel, either way. A shift that rested the
 * question exactly on the box's top then left it half a pixel above, so the shift ends on the last
 * whole scroll position that still has the question clear.
 */
function keepFirstQuestionClear(
  transcript: HTMLElement,
  card: HTMLElement,
  actionRow: HTMLElement,
  box: Pick<DOMRectReadOnly, 'top' | 'bottom'>,
  shift: number,
): number {
  if (shift === 0) return shift;
  const question = card.querySelector<HTMLElement>(APPROVAL_QUESTION_SELECTOR);
  if (question === null) return shift;
  // The shift that rests the question on the box's top, that shift cut to a whole scroll position,
  // and the least the row can be shifted and still keep its buttons' hit area above the box's end.
  const questionShift = question.getBoundingClientRect().top - box.top;
  const { scrollTop } = transcript;
  const clearShift = Math.floor(scrollTop + questionShift) - scrollTop;
  if (clearShift >= shift) return shift;
  const rowFloorShift =
    actionRow.getBoundingClientRect().bottom - (box.bottom - APPROVAL_BUTTON_HIT_OVERHANG);
  // Where the question and the decision row cannot both be shown, cutting the shift would only drop
  // the row into the end fade with the question still hidden.
  return rowFloorShift <= clearShift ? clearShift : shift;
}

/**
 * The room a drawn approval reminder takes from the transcript under `root`: its height and its
 * block margins, or 0 when none is drawn. Read from the page, so it is what is drawn now.
 */
export function approvalReminderRoom(root: ParentNode | null | undefined): number {
  const reminder = root?.querySelector<HTMLElement>('[data-chat-approval-drawer]');
  if (reminder === null || reminder === undefined) return 0;
  const style = getComputedStyle(reminder);
  return (
    reminder.getBoundingClientRect().height +
    (Number.parseFloat(style.marginTop) || 0) +
    (Number.parseFloat(style.marginBottom) || 0)
  );
}

/**
 * The custom property a host sets, on Chat or any ancestor of it, to the height of a header it
 * lays over the top of the transcript. Chat owns the name; a host writes it through this constant.
 */
export const CHAT_OVERLAY_INSET_START_PROPERTY = '--cinder-chat-overlay-inset-start';

/**
 * The height of a header the host lays over the top of the transcript
 * (`--cinder-chat-overlay-inset-start`), or 0 when none is.
 */
export function approvalOverlayCovered(transcript: HTMLElement): number {
  const covered = Number.parseFloat(
    getComputedStyle(transcript).getPropertyValue(CHAT_OVERLAY_INSET_START_PROPERTY),
  );
  return Number.isFinite(covered) && covered > 0 ? covered : 0;
}

/**
 * The transcript's visible box for placing a waiting approval, measured without the reminder:
 * the reminder takes room from the transcript while it shows, so a placement judged against the
 * box it leaves would move the card the reminder is about, and the two would feed each other
 * (COR-2327). A host that brings the approval into view itself reads this same box.
 */
export function approvalArrivalBox(
  transcript: HTMLElement,
): Pick<DOMRectReadOnly, 'top' | 'bottom' | 'left' | 'right'> {
  const box = transcript.getBoundingClientRect();
  const room = approvalReminderRoom(
    transcript.closest('.chat-container') ?? transcript.parentElement,
  );
  // A header the host lays over the top of the transcript (`--cinder-chat-overlay-inset-start`)
  // hides that much of the box. The box starts below it by the transcript's own top padding, which
  // is the overlay's height plus the timeline's padding: the gap the first row of a short chat
  // gets, so a card is never placed flush against, or under, the header.
  const style = getComputedStyle(transcript);
  const padding = Number.parseFloat(style.paddingTop);
  const clear = approvalOverlayCovered(transcript);
  return {
    top: box.top + (clear > 0 && Number.isFinite(padding) ? Math.max(padding, clear) : 0),
    bottom: box.bottom + room,
    left: box.left,
    right: box.right,
  };
}

/** The selector of a pending approval card's row of decision buttons. */
const APPROVAL_ACTION_ROW_SELECTOR =
  '.cinder-approval-card__row-actions, .cinder-approval-card__action-row';

/** Returns a card's row of decision buttons, or `null` when the card draws none. */
export function approvalActionRow(card: ParentNode): HTMLElement | null {
  return card.querySelector<HTMLElement>(APPROVAL_ACTION_ROW_SELECTOR);
}

/**
 * How far the transcript scrolls, in pixels (positive scrolls down), so a card's row of decision
 * buttons sits wholly inside the transcript with `inset` to spare below it, clear of the composer
 * and any notice above it. It is 0 when the row already fits or the viewport is too short to hold
 * it with its inset, and a row above the top scrolls up just far enough to show it.
 */
export function approvalActionRowShift(
  row: Pick<DOMRectReadOnly, 'top' | 'bottom'>,
  viewport: Pick<DOMRectReadOnly, 'top' | 'bottom'>,
  inset = 0,
): number {
  const rowHeight = row.bottom - row.top;
  if (rowHeight + inset > viewport.bottom - viewport.top) return 0;
  const below = row.bottom + inset - viewport.bottom;
  if (below > 0) return below;
  const above = viewport.top - row.top;
  return above > 0 ? -above : 0;
}

/** The selector of an approval card still waiting on the person. */
export const PENDING_APPROVAL_CARD_SELECTOR = '.cinder-approval-card[data-cinder-state="pending"]';

/**
 * Returns the pending approval card rendered by the message that is waiting. A host that draws its
 * calls in a row of its own (Interborough folds a step's calls into the step's reply) renders no
 * card under that message, so the first pending card in the transcript stands for it: the message
 * is the first approval still waiting, so the first pending card is the one it means. Without the
 * fallback the reminder could never tell that the card's decision row is in view, and stayed.
 */
export function pendingApprovalCard(
  root: ParentNode | null | undefined,
  messageId: string,
): HTMLElement | null {
  const message = root?.querySelector<HTMLElement>(
    `article[data-message-id="${CSS.escape(messageId)}"]`,
  );
  return (
    message?.querySelector<HTMLElement>(PENDING_APPROVAL_CARD_SELECTOR) ??
    root?.querySelector<HTMLElement>(PENDING_APPROVAL_CARD_SELECTOR) ??
    null
  );
}

/** Where the row that labels an approval card is looked for, nearest container first. */
const LABEL_SCOPES = [
  '.chat-tool-call-group',
  'article[data-message-id]',
  '.chat-timeline > *',
] as const;

/**
 * The box of a pending approval to keep clear of the header and the composer: the card and the step
 * of the timeline that labels it ("Issue refund 4471, Waiting for approval"), or the header of its
 * closed group, the one above it, as one unit. The labelling row sits above the card, so a card placed on its own top leaves the row's
 * top under the header, where it takes no tap.
 *
 * The row is searched for in the closest container that holds both, in the order the markup really
 * has them: the group of tool calls Chat draws the card in, the message article (a card on a row of
 * its own), and the timeline's row wrapper.
 */
export function approvalUnitBox(card: HTMLElement): Pick<DOMRectReadOnly, 'top' | 'bottom'> {
  const box = card.getBoundingClientRect();
  let label: HTMLElement | undefined;
  for (const selector of LABEL_SCOPES) {
    const scope = card.closest<HTMLElement>(selector);
    if (scope === null) continue;
    // The nearest drawn row before the card in document order is the one that labels it: a step
    // of an open group, or the header of one that is closed, whose steps take no room.
    for (const row of scope.querySelectorAll<HTMLElement>(
      '.chat-tool-call-heading, .chat-tool-call-row',
    )) {
      if (row.closest('[hidden]') !== null) continue;
      if (row.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING) label = row;
    }
    if (label !== undefined) break;
  }
  return {
    top: Math.min(box.top, label?.getBoundingClientRect().top ?? box.top),
    bottom: box.bottom,
  };
}

/** The time an approval's `expiresAt` names, in epoch milliseconds, or `undefined` for none. */
function approvalDeadline(expiresAt: string | undefined): number | undefined {
  if (expiresAt === undefined) return undefined;
  const deadline = Date.parse(expiresAt);
  return Number.isFinite(deadline) ? deadline : undefined;
}

/**
 * The next deadline still ahead of `now` among the approvals that wait, or `undefined` when none
 * waits on a deadline ahead. The drawer wakes then, once, to stop saying an approval waits.
 */
export function nextPendingApprovalDeadline(
  messages: readonly Message[],
  approvalStates: ReadonlyMap<string, ApprovalState> | undefined,
  now: number,
): number | undefined {
  let next: number | undefined;
  for (const message of messages) {
    const result = message.toolResult;
    if (
      message.role !== 'tool-result' ||
      result?.outcome !== 'action_required' ||
      result.action?.type !== 'approval'
    ) {
      continue;
    }
    const state = approvalStates?.get(result.callId);
    if (state !== undefined && state !== 'pending') continue;
    const deadline = approvalDeadline(result.action.expiresAt);
    if (deadline === undefined || deadline <= now) continue;
    if (next === undefined || deadline < next) next = deadline;
  }
  return next;
}

/**
 * The id of the message that shows the first approval still waiting on the person, or `undefined`
 * when none is. A paired approval draws under its call's row (the result row is folded into it), so
 * that row's id is returned; an unpaired result row draws its own.
 *
 * An approval is waiting until it has a decision in `approvalStates`, or until its `expiresAt`
 * passes `now`, from which time its card offers nothing to answer. A decision that is on its way is
 * not a decision, so the approval is still found.
 */
export function findPendingApprovalMessageId(
  messages: readonly Message[],
  approvalStates: ReadonlyMap<string, ApprovalState> | undefined,
  now: number = Date.now(),
): string | undefined {
  return pendingApprovalMessageIds(messages, approvalStates, now)[0];
}

/**
 * The approval states with each call in `lapsed` (approvals the host knows no run waits on any
 * more) read as `unavailable` where Chat holds no state of its own for it, so the approval waits on
 * nobody. The same map comes back when nothing is lapsed.
 */
export function withLapsedApprovals(
  approvalStates: ReadonlyMap<string, ApprovalState>,
  lapsed: ReadonlySet<string> | undefined,
): ReadonlyMap<string, ApprovalState> {
  if (lapsed === undefined || lapsed.size === 0) return approvalStates;
  const states = new Map(approvalStates);
  for (const callId of lapsed) {
    if (!states.has(callId) || states.get(callId) === 'pending') states.set(callId, 'unavailable');
  }
  return states;
}

/** Message ids of the cards that are waiting for a decision, in transcript order. */
export function pendingApprovalMessageIds(
  messages: readonly Message[],
  approvalStates: ReadonlyMap<string, ApprovalState> | undefined,
  now: number,
): string[] {
  const ids: string[] = [];
  for (const message of messages) {
    const result = message.toolResult;
    if (
      message.role !== 'tool-result' ||
      result?.outcome !== 'action_required' ||
      result.action?.type !== 'approval'
    ) {
      continue;
    }
    const state = approvalStates?.get(result.callId);
    if (state !== undefined && state !== 'pending') continue;
    const deadline = approvalDeadline(result.action.expiresAt);
    if (deadline !== undefined && deadline <= now) continue;
    const callRow = messages.find(
      (candidate) => candidate.role === 'tool-call' && candidate.toolCall?.id === result.callId,
    );
    ids.push(callRow?.id ?? message.id);
  }
  return ids;
}

/**
 * Moves focus to the first approval card under `root` that is still waiting (Cinder's card, left
 * focusable by script alone with a `tabindex`, whether Chat or the host draws it). The card is
 * focusable by script alone, so this never answers it. Returns whether a card took focus.
 */
export function focusPendingApproval(root: ParentNode | null | undefined): boolean {
  const card = root?.querySelector<HTMLElement>(
    '.cinder-approval-card[data-cinder-state="pending"][tabindex]',
  );
  if (!card) return false;
  const actions = approvalActionRow(card);
  actions?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  card.focus({ preventScroll: true });
  return card.ownerDocument.activeElement === card;
}

/** One arrival placement's hold on a transcript: how it places again, and how it is told to stop. */
type PlacementHold = { readonly placeAgain: () => void; readonly released: () => void };

/** The arrival placements that hold each transcript right now. */
const placementHolds = new WeakMap<HTMLElement, Set<PlacementHold>>();

/**
 * The approvals that waited in each transcript when the person took it, by their cards' call ids.
 * The transcript stays theirs while only those wait: a placement that starts again for one of them
 * (its wait restarts as a run's status arrives, or its message is read again) holds nothing. A new
 * approval is a new arrival, and is placed.
 */
const releasedApprovals = new WeakMap<HTMLElement, ReadonlySet<string>>();

/**
 * The inputs that are the person taking the transcript from an arrival placement: a wheel turn, a
 * touch, a press, a key. Every placement listens for the same ones, and each ends them all
 * (`releaseApprovalPlacement`).
 */
export const APPROVAL_PLACEMENT_RELEASE_INPUTS = [
  'wheel',
  'touchstart',
  'touchmove',
  'pointerdown',
  'keydown',
] as const;

/**
 * Where an arrival placement, Chat's or a host's, last left each transcript (its `scrollTop`), and
 * the layout it left it in (`transcriptLayout`).
 */
const placementRests = new WeakMap<
  HTMLElement,
  { readonly top: number; readonly layout: string }
>();

/** The transcript's box and the extent of its rows: what the browser scrolls it by as they change. */
function transcriptLayout(transcript: HTMLElement): string {
  return `${transcript.scrollHeight}:${transcript.clientHeight}:${transcript.clientWidth}`;
}

/**
 * An arrival placement scrolled `transcript` (or found it already resting): where it stands now is
 * where a placement left it, not where a person or a script took it. Chat's placement and a host's
 * both say so, so a scroll heard later is judged against the last placement whichever made it.
 */
export function approvalPlacementRested(transcript: HTMLElement): void {
  placementRests.set(transcript, {
    top: transcript.scrollTop,
    layout: transcriptLayout(transcript),
  });
}

/**
 * Where an arrival placement last left `transcript` (`approvalPlacementRested`), or `undefined`
 * when none has.
 */
export function approvalPlacementRestTop(transcript: HTMLElement): number | undefined {
  return placementRests.get(transcript)?.top;
}

/**
 * Whether the layout of `transcript` (its box, or the extent of its rows) changed since a
 * placement last rested it (`approvalPlacementRested`). A scroll heard then is the browser's: it
 * scrolls a transcript itself as its layout changes (anchoring a row other than the card, or
 * bringing it to a new end), and that scroll can be heard before the observers say the layout
 * changed. A script that scrolls another row into view changes no layout.
 */
export function approvalPlacementLayoutChanged(transcript: HTMLElement): boolean {
  const rest = placementRests.get(transcript);
  return rest !== undefined && rest.layout !== transcriptLayout(transcript);
}

/** The call ids of the approval cards that wait in `transcript`; a card that names none is `''`. */
function waitingApprovalIds(transcript: HTMLElement): string[] {
  return Array.from(
    transcript.querySelectorAll(PENDING_APPROVAL_CARD_SELECTOR),
    (card) => card.getAttribute('data-cinder-tool-approval-call-id') ?? '',
  );
}

/**
 * Whether the person took `transcript` from the arrival placements of every approval that waits in
 * it now (`releaseApprovalPlacement`): then no placement holds it or moves it again. With no card
 * waiting there is nothing to have taken it from, so a card drawn next is placed unless it waited
 * when the person took the transcript.
 */
export function approvalPlacementReleased(transcript: HTMLElement): boolean {
  const released = releasedApprovals.get(transcript);
  if (released === undefined) return false;
  const waiting = waitingApprovalIds(transcript);
  return waiting.length > 0 && waiting.every((id) => released.has(id));
}

/**
 * The person took `transcript` (one of `APPROVAL_PLACEMENT_RELEASE_INPUTS`, or a scroll that no
 * placement made once the arrival had settled): every placement that holds it is told to stop, at
 * once, and none holds it again for the approvals that wait now. Chat's placement and a host's
 * share this one release, so whichever hears the person, neither carries the transcript back.
 */
export function releaseApprovalPlacement(transcript: HTMLElement): void {
  releasedApprovals.set(transcript, new Set(waitingApprovalIds(transcript)));
  const holds = placementHolds.get(transcript);
  placementHolds.delete(transcript);
  for (const hold of Array.from(holds ?? [])) hold.released();
}

/**
 * Says a waiting approval's arrival placement holds `transcript`, until the function it returns is
 * called. While one does, it is the one thing that rests the transcript: the pin to the last row
 * stands aside (`approvalPlacementHeld`), so the card is never carried past its place and brought
 * back from the other side. Chat's own placement holds it, and so does a host that places the
 * approval itself by the same rule (`approvalPlacementShift`); each lets go when the person takes
 * the transcript, and `released` tells it when the person took it from another placement
 * (`releaseApprovalPlacement`). A transcript the person has taken is not held again
 * (`approvalPlacementReleased`): the function returned then holds and lets go of nothing.
 *
 * `placeAgain` places the approval again against the layout as it is now, before it returns. The
 * pin, which watches the transcript's box and the box of each of its rows, calls it in the frame
 * one of them changes, and when a message arrives (`heldApprovalLayoutChanged`), so no frame is
 * painted with the layout settled and the card where the layout before it had left it. A
 * placement's own observers see only the transcript and its card, and a pass that waits for an
 * animation frame comes a frame late: later still under a page clock that owns animation frames.
 */
export function holdApprovalPlacement(
  transcript: HTMLElement,
  placeAgain: () => void = () => {},
  released: () => void = () => {},
): () => void {
  if (approvalPlacementReleased(transcript)) return () => {};
  // Each hold is its own entry, whatever it was given to place with.
  const hold: PlacementHold = { placeAgain: () => placeAgain(), released: () => released() };
  const holds = placementHolds.get(transcript) ?? new Set<PlacementHold>();
  holds.add(hold);
  placementHolds.set(transcript, holds);
  return () => {
    holds.delete(hold);
    if (holds.size === 0 && placementHolds.get(transcript) === holds) {
      placementHolds.delete(transcript);
    }
  };
}

/**
 * Whether a waiting approval's arrival placement holds `transcript` (`holdApprovalPlacement`): a
 * placement holds it, and an approval still waits in it. A hold a host has not let go of once the
 * approval was decided (somewhere else, with no input here) holds nothing.
 */
function approvalPlacementHeld(transcript: HTMLElement): boolean {
  return (
    placementHolds.has(transcript) &&
    transcript.querySelector(PENDING_APPROVAL_CARD_SELECTOR) !== null
  );
}

/**
 * The layout of `transcript` changed, or a message arrived in it: every placement that holds it
 * places its approval again, now. Says whether one holds it, which is whether the pin stands
 * aside.
 */
export function heldApprovalLayoutChanged(transcript: HTMLElement): boolean {
  if (!approvalPlacementHeld(transcript)) return false;
  // A copy: a placement may let go while it places.
  for (const hold of Array.from(placementHolds.get(transcript) ?? [])) hold.placeAgain();
  return true;
}
