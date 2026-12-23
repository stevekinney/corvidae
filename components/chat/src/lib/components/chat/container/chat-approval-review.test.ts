/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import type { ApprovalState } from '@lostgradient/cinder';
import { setupHappyDom } from '@lostgradient/testing';
import {
  appendToolCall,
  appendToolResult,
  appendUserMessage,
  createConversationHistory,
} from '../builders.ts';
import { DEFAULT_CHAT_LABELS } from '../chat-labels.ts';
import type { Message } from '../conversation-model.ts';
import { toolCallStatusText } from '../message/tool-call-summary.ts';
import { getMessages } from '../utilities/index.ts';
import {
  APPROVAL_BOTTOM_CLEARANCE,
  APPROVAL_DRAWER_ACTION,
  APPROVAL_DRAWER_TEXT,
  approvalActionRowShift,
  approvalArrivalBox,
  approvalArrivalRestShift,
  approvalArrivalShift,
  approvalCardFitsViewport,
  approvalPlacementReleased,
  approvalPlacementShift,
  approvalReviewBox,
  approvalRowVisible,
  approvalTallerThanTranscript,
  approvalUnitBox,
  approvalVisibleBox,
  findPendingApprovalMessageId,
  focusPendingApproval,
  heldApprovalLayoutChanged,
  holdApprovalPlacement,
  nextPendingApprovalDeadline,
  pendingApprovalCard,
  pendingApprovalMessageIds,
  releaseApprovalPlacement,
} from './chat-approval-review.ts';

setupHappyDom();

afterEach(() => {
  document.body.replaceChildren();
});

function conversationWith(
  callIds: string[],
  paired: boolean,
  expiresAt?: string,
): readonly Message[] {
  let history = appendUserMessage(createConversationHistory({ id: 'review' }), 'go');
  for (const callId of callIds) {
    // The conversation model rejects a result with no call, so an unpaired row is made by
    // dropping the call row from the finished history below.
    history = appendToolCall(history, { id: callId, name: 'tool', arguments: {} });
    history = appendToolResult(history, {
      callId,
      outcome: 'action_required',
      content: null,
      action: {
        type: 'approval',
        risk: 'low',
        operation: { kind: 'other' },
        policyVersion: 'policy',
        idempotencyKey: `key-${callId}`,
        ...(expiresAt === undefined ? {} : { expiresAt }),
      },
    });
  }
  const messages = getMessages(history);
  return paired ? messages : messages.filter((message) => message.role !== 'tool-call');
}

/** Gives every waiting approval a deadline the conversation model would refuse to store. */
function withDeadline(messages: readonly Message[], expiresAt: string): readonly Message[] {
  return messages.map((message) => {
    const action = message.toolResult?.action;
    if (message.toolResult === undefined || action === undefined) return message;
    return { ...message, toolResult: { ...message.toolResult, action: { ...action, expiresAt } } };
  });
}

describe('approval drawer words', () => {
  test('say exactly what is waiting and what the action does', () => {
    // Short enough to sit on one line beside Review on a 320px phone (COR-2327).
    // The reminder and the approval row's badge name the waiting state in the same words, and the
    // default label a host can replace is the same sentence (COR-3315).
    expect(APPROVAL_DRAWER_TEXT).toBe(`${toolCallStatusText('waiting')}.`);
    expect(DEFAULT_CHAT_LABELS.approvalWaitingText).toBe(APPROVAL_DRAWER_TEXT);
    expect(APPROVAL_DRAWER_ACTION).toBe('Review approval');
    expect(APPROVAL_DRAWER_TEXT).not.toContain(String.fromCodePoint(0xb7));
  });
});

describe('approval card viewport criterion', () => {
  test('keeps the drawer for a top-clipped tall card even when its actions fit', () => {
    expect(
      approvalCardFitsViewport(
        { top: -24, bottom: 180, left: 12, right: 308 },
        { top: 0, bottom: 200, left: 0, right: 320 },
        80,
      ),
    ).toBe(false);
  });

  test('reclaims the drawer height without weakening the full-card criterion', () => {
    expect(
      approvalCardFitsViewport(
        { top: 20, bottom: 280, left: 12, right: 308 },
        { top: 0, bottom: 220, left: 0, right: 320 },
        64,
      ),
    ).toBe(true);
  });

  test('keeps the drawer for a horizontally clipped card', () => {
    expect(
      approvalCardFitsViewport(
        { top: 20, bottom: 180, left: -8, right: 308 },
        { top: 0, bottom: 220, left: 0, right: 320 },
      ),
    ).toBe(false);
  });
});

describe('findPendingApprovalMessageId', () => {
  test('finds nothing when no approval waits', () => {
    expect(findPendingApprovalMessageId(conversationWith([], true), undefined)).toBeUndefined();
  });

  test('finds the call row that carries a paired approval', () => {
    const messages = conversationWith(['a'], true);
    const callRow = messages.find((message) => message.role === 'tool-call');

    expect(findPendingApprovalMessageId(messages, undefined)).toBe(callRow?.id);
  });

  test('finds the result row of an unpaired approval', () => {
    const messages = conversationWith(['a'], false);
    const resultRow = messages.find((message) => message.role === 'tool-result');

    expect(findPendingApprovalMessageId(messages, undefined)).toBe(resultRow?.id);
  });

  test('skips an approval that has a decision and finds the next that waits', () => {
    const messages = conversationWith(['a', 'b'], true);
    const callRowB = messages.find(
      (message) => message.role === 'tool-call' && message.toolCall?.id === 'b',
    );

    expect(
      findPendingApprovalMessageId(messages, new Map<string, ApprovalState>([['a', 'approved']])),
    ).toBe(callRowB?.id);
    expect(
      findPendingApprovalMessageId(
        messages,
        new Map<string, ApprovalState>([
          ['a', 'approved'],
          ['b', 'denied'],
        ]),
      ),
    ).toBeUndefined();
  });

  test('lists both pending card rows and drops either row once decided', () => {
    const messages = conversationWith(['a', 'b'], true);
    const calls = messages.filter((message) => message.role === 'tool-call');
    expect(pendingApprovalMessageIds(messages, undefined, 0)).toEqual(
      calls.map((message) => message.id),
    );
    expect(
      pendingApprovalMessageIds(messages, new Map<string, ApprovalState>([['b', 'denied']]), 0),
    ).toEqual(calls.slice(0, 1).map((message) => message.id));
  });

  test('keeps finding an approval whose state reads pending while its answer is on the way', () => {
    const messages = conversationWith(['a'], true);

    expect(
      findPendingApprovalMessageId(messages, new Map<string, ApprovalState>([['a', 'pending']])),
    ).toBeDefined();
  });
});

describe('an approval with a deadline', () => {
  const deadline = Date.parse('2026-11-02T10:00:00.000Z');
  const messages = conversationWith(['a'], true, '2026-11-02T10:00:00.000Z');

  test('waits until its deadline, and stops waiting from the deadline on', () => {
    expect(findPendingApprovalMessageId(messages, undefined, deadline - 1)).toBeDefined();
    expect(findPendingApprovalMessageId(messages, undefined, deadline)).toBeUndefined();
    expect(findPendingApprovalMessageId(messages, undefined, deadline + 1)).toBeUndefined();
  });

  test('names the next deadline ahead, and none once it passed or was decided', () => {
    expect(nextPendingApprovalDeadline(messages, undefined, deadline - 5)).toBe(deadline);
    expect(nextPendingApprovalDeadline(messages, undefined, deadline)).toBeUndefined();
    expect(
      nextPendingApprovalDeadline(
        messages,
        new Map<string, ApprovalState>([['a', 'approved']]),
        deadline - 5,
      ),
    ).toBeUndefined();
  });

  test('names the earliest of several deadlines', () => {
    const later = conversationWith(['a', 'b'], true, '2026-11-02T10:00:00.000Z');

    expect(nextPendingApprovalDeadline(later, undefined, deadline - 5)).toBe(deadline);
  });

  test('reads an unparseable deadline as none', () => {
    const odd = withDeadline(conversationWith(['a'], true), 'not a time');

    expect(nextPendingApprovalDeadline(odd, undefined, deadline)).toBeUndefined();
    expect(findPendingApprovalMessageId(odd, undefined, deadline)).toBeDefined();
  });
});

describe('focusPendingApproval', () => {
  test('focuses the first card that still waits and can be focused by script, and never one that is decided', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <article class="cinder-approval-card" data-cinder-state="approved" tabindex="-1" id="done"></article>
      <article class="cinder-approval-card" data-cinder-state="pending" id="static"></article>
      <article class="cinder-approval-card" data-cinder-state="pending" tabindex="-1" id="waiting"></article>
    `;
    document.body.append(root);

    expect(focusPendingApproval(root)).toBe(true);
    expect(document.activeElement?.id).toBe('waiting');
  });

  test('says so when there is no card to focus', () => {
    const root = document.createElement('div');
    document.body.append(root);

    expect(focusPendingApproval(root)).toBe(false);
    expect(focusPendingApproval(null)).toBe(false);
  });
});

describe('pendingApprovalCard', () => {
  test('selects the waiting card from its message and ignores other pending cards', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <article data-message-id="older">
        <div class="cinder-approval-card" data-cinder-state="pending" id="older-card"></div>
      </article>
      <article data-message-id="waiting">
        <div class="cinder-approval-card" data-cinder-state="approved" id="decided"></div>
        <div class="cinder-approval-card" data-cinder-state="pending" id="waiting-card"></div>
      </article>
    `;

    expect(pendingApprovalCard(root, 'waiting')?.id).toBe('waiting-card');
    expect(pendingApprovalCard(root, 'older')?.id).toBe('older-card');
  });

  test('falls back to the first pending card when the waiting message draws none of its own (COR-2327 B1)', () => {
    // A host that folds a step's calls into the step's reply draws the card under that reply, not
    // under the call's own message, which has no article.
    const root = document.createElement('div');
    root.innerHTML = `
      <article data-message-id="reply">
        <div class="cinder-approval-card" data-cinder-state="approved" id="decided"></div>
        <article class="cinder-approval-card" data-cinder-state="pending" id="host-card"></article>
      </article>
    `;

    expect(pendingApprovalCard(root, 'call-row')?.id).toBe('host-card');
    expect(pendingApprovalCard(document.createElement('div'), 'call-row')).toBeNull();
    expect(pendingApprovalCard(null, 'call-row')).toBeNull();
  });
});

describe('approval action row shift', () => {
  const viewport = { top: 0, bottom: 400 };

  test('scrolls down just far enough for a row below the transcript to clear its inset', () => {
    expect(approvalActionRowShift({ top: 380, bottom: 430 }, viewport, 8)).toBe(38);
  });

  test('leaves a row that already fits where it is', () => {
    expect(approvalActionRowShift({ top: 300, bottom: 340 }, viewport, 8)).toBe(0);
  });

  test('scrolls up for a row above the top', () => {
    expect(approvalActionRowShift({ top: -30, bottom: 10 }, viewport, 8)).toBe(-30);
  });

  test('does nothing when the row cannot fit the viewport with its inset', () => {
    expect(approvalActionRowShift({ top: 100, bottom: 500 }, viewport, 8)).toBe(0);
  });
});

describe('the box an arriving approval is placed against (COR-2327)', () => {
  /** A rectangle that reads as `top` to `bottom`, whatever the DOM implementation measures. */
  function stubBox(element: Element, top: number, bottom: number): void {
    element.getBoundingClientRect = () =>
      ({
        top,
        bottom,
        left: 0,
        right: 320,
        x: 0,
        y: top,
        width: 320,
        height: bottom - top,
      }) as DOMRect;
  }

  test('is the transcript without the reminder, so the reminder cannot move the card it is about', () => {
    const container = document.createElement('div');
    container.className = 'chat-container';
    const transcript = document.createElement('div');
    container.append(transcript);
    document.body.append(container);
    stubBox(transcript, 160, 380);

    // No reminder drawn: the transcript's own box.
    expect(approvalArrivalBox(transcript)).toMatchObject({ top: 160, bottom: 380 });

    // A reminder 46px tall with 4px and 12px margins takes 62px from the transcript; the box the
    // card is placed against is the same one either way.
    const reminder = document.createElement('div');
    reminder.setAttribute('data-chat-approval-drawer', '');
    reminder.style.marginTop = '4px';
    reminder.style.marginBottom = '12px';
    container.append(reminder);
    stubBox(reminder, 322, 368);
    stubBox(transcript, 160, 318);
    expect(approvalArrivalBox(transcript)).toMatchObject({ top: 160, bottom: 380 });
    container.remove();
  });

  test('starts under a header the host lays over the transcript, so a card is not placed beneath it', () => {
    const container = document.createElement('div');
    container.className = 'chat-container';
    const transcript = document.createElement('div');
    container.append(transcript);
    document.body.append(container);
    stubBox(transcript, 160, 380);
    transcript.style.setProperty('--cinder-chat-overlay-inset-start', '96px');
    // The transcript's top padding is the overlay plus the timeline's padding (12px at 320).
    transcript.style.paddingTop = '108px';

    // The box starts where the first row of a short chat starts, 12px under the header.
    expect(approvalArrivalBox(transcript)).toMatchObject({ top: 268, bottom: 380 });
    container.remove();
  });

  test('a unit too tall for the room under the header is placed with its top on the header line, never above it (320 by 640)', () => {
    // The 320 by 640 phone: the transcript starts at 52, the header overlay reaches 167, and the
    // timeline's 12px padding puts the box's top at 179; the composer dock starts at 487. The unit
    // is the rail row (52px) and the card 5px under it (245px): 302px, and with the 12px
    // clearance 314px, 6px more than the 308px of room.
    const container = document.createElement('div');
    container.className = 'chat-container';
    const transcript = document.createElement('div');
    const message = document.createElement('article');
    message.setAttribute('data-message-id', 'm1');
    const label = document.createElement('button');
    label.className = 'chat-tool-call-row';
    const card = document.createElement('div');
    message.append(label, card);
    transcript.append(message);
    container.append(transcript);
    document.body.append(container);
    stubBox(transcript, 52, 487);
    transcript.style.setProperty('--cinder-chat-overlay-inset-start', '115px');
    transcript.style.paddingTop = '127px';
    Object.defineProperty(transcript, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(transcript, 'clientHeight', { value: 800, configurable: true });
    stubBox(label, 300, 352);
    stubBox(card, 357, 602);

    const shift = approvalPlacementShift(transcript, card);
    // The decision row wins: the card's bottom (602) rests 32px above the transcript's end (487),
    // the end fade and its margin, so the shift is 602 - 455 = 147. The label row (300) then stands
    // at 153, 26px above the 179 line, under the header and its top fade, and the card (357 - 147 =
    // 210) stays clear of the header. Before the decision row ranked first the shift was 121.
    expect(shift).toBe(147);
    expect(602 - shift!).toBeLessThanOrEqual(487 - 32);
    expect(357 - shift!).toBeGreaterThanOrEqual(179);
    container.remove();
  });

  test('at 320 by 640 the decision row rests whole above the end fade and the reminder is not shown, in the page’s real markup', () => {
    // Chat's shape for a card with calls: a group holding the step's row and, in a slot, the card,
    // no article. The transcript ends at 476, the header's bottom is 167 and the padding 12 (line
    // 179); the unit is 300px (row 52, card 243 under a 5px gap), too tall for the 297px between
    // the line and the end.
    const timeline = document.createElement('div');
    const rail = document.createElement('div');
    const item = document.createElement('div');
    item.className = 'chat-tool-call-group';
    const label = document.createElement('button');
    label.className = 'chat-tool-call-row';
    const nested = document.createElement('div');
    nested.className = 'chat-approval-group-rows';
    const card = document.createElement('div');
    const actionRow = document.createElement('div');
    actionRow.className = 'cinder-approval-card__action-row';
    card.append(actionRow);
    nested.append(card);
    item.append(label, nested);
    rail.append(item);
    timeline.append(rail);
    document.body.append(timeline);
    stubBox(timeline, 52, 476);
    timeline.style.setProperty('--cinder-chat-overlay-inset-start', '115px');
    timeline.style.paddingTop = '127px';
    Object.defineProperty(timeline, 'scrollHeight', { value: 800, configurable: true });
    Object.defineProperty(timeline, 'clientHeight', { value: 424, configurable: true });
    // Placed before arrival at the bottom of the room: label 300, card 357 to 600.
    stubBox(label, 300, 352);
    stubBox(card, 357, 600);
    stubBox(actionRow, 540, 600);

    const shift = approvalPlacementShift(timeline, card);
    // The card's bottom lands on 476 - 32 = 444: the shift is 600 - 444 = 156.
    expect(shift).toBe(156);
    const cardBottom = 600 - shift!;
    expect(cardBottom).toBeLessThanOrEqual(476 - 24);
    expect(357 - shift!).toBeGreaterThanOrEqual(179);
    // The reminder shows only while the action row is not wholly inside the transcript's box; at the
    // placed position the row (bottom 444) is whole with 32px to spare, in light and dark alike.
    const row = { top: 540 - shift!, bottom: cardBottom, left: 0, right: 320 };
    expect(approvalRowVisible(row, { top: 52, bottom: 476, left: 0, right: 320 }, false, 0)).toBe(
      true,
    );
    timeline.remove();
  });

  test('a card too tall for the box keeps its first question below the header, the decision row still clear of the end (COR-3328)', () => {
    // The 320 by 640 reading of two approvals in one run: the transcript starts at 52 and ends at
    // 425, the box under the header starts at 113. Resting the first decision row on the end fade's
    // clearance (425 - 32 = 393) left the first question at 104.5, 8.5px inside the header's fade.
    const timeline = document.createElement('div');
    const item = document.createElement('div');
    item.className = 'chat-tool-call-group';
    const label = document.createElement('button');
    label.className = 'chat-tool-call-row';
    const card = document.createElement('div');
    const question = document.createElement('p');
    question.className = 'cinder-approval-card__row-question';
    const actionRow = document.createElement('div');
    actionRow.className = 'cinder-approval-card__action-row';
    card.append(question, actionRow);
    item.append(label, card);
    timeline.append(item);
    document.body.append(timeline);
    stubBox(timeline, 52, 425);
    timeline.style.setProperty('--cinder-chat-overlay-inset-start', '61px');
    timeline.style.paddingTop = '61px';
    Object.defineProperty(timeline, 'scrollHeight', { value: 904, configurable: true });
    Object.defineProperty(timeline, 'clientHeight', { value: 373, configurable: true });
    stubBox(label, 240, 262);
    stubBox(card, 270, 600);
    stubBox(question, 290, 310);
    stubBox(actionRow, 540, 580);

    const shift = approvalPlacementShift(timeline, card);
    // The decision row alone would shift 580 - 393 = 187 and leave the question at 103. The question
    // rests on the box's top (290 - 113 = 177), and the row (403) still clears the end by 22.
    expect(shift).toBe(177);
    expect(290 - shift!).toBeGreaterThanOrEqual(113);
    expect(580 - shift!).toBeLessThanOrEqual(425 - 12);

    // Fractional layouts, rested by a browser that keeps whole scroll positions only and may round
    // either way. The capture rested at 207 with the question at 112.5, half a pixel inside the fade
    // (the second start here), because 206.5 was asked for; from there no pass moved it.
    for (const start of [
      { scrollTop: 177, questionTop: 142.5, rowBottom: 431 },
      { scrollTop: 207, questionTop: 112.5, rowBottom: 401 },
      { scrollTop: 0, questionTop: 289.75, rowBottom: 578.25 },
      { scrollTop: 20.5, questionTop: 289.25, rowBottom: 577.75 },
    ]) {
      const place = (scrollTop: number): void => {
        const moved = scrollTop - start.scrollTop;
        timeline.scrollTop = scrollTop;
        stubBox(label, start.questionTop - 50 - moved, start.questionTop - 28 - moved);
        stubBox(card, start.questionTop - 20 - moved, start.rowBottom + 20 - moved);
        stubBox(question, start.questionTop - moved, start.questionTop + 20 - moved);
        stubBox(actionRow, start.rowBottom - 40 - moved, start.rowBottom - moved);
      };
      for (const round of [Math.floor, Math.ceil]) {
        place(start.scrollTop);
        const rested = round(start.scrollTop + approvalPlacementShift(timeline, card)!);
        const moved = rested - start.scrollTop;
        expect(start.questionTop - moved).toBeGreaterThanOrEqual(113);
        expect(start.questionTop - moved).toBeLessThan(114);
        expect(start.rowBottom - moved).toBeLessThanOrEqual(425 - 12);
        // It rests there: a second pass moves nothing.
        place(rested);
        expect(approvalPlacementShift(timeline, card)).toBe(0);
      }
    }
    // The capture's reading once each row carries its risk line (COR-3427): the row ends 300.8px
    // under the question's top, so 0.8px short of the normal 12px clearance. The question still
    // rests clear, and the buttons' hit area, 8px past their painted edge, stays above the end.
    timeline.scrollTop = 0;
    stubBox(label, 277, 299);
    stubBox(card, 307.5, 632.25);
    stubBox(question, 319.5, 340.5);
    stubBox(actionRow, 552.25, 620.25);
    expect(approvalPlacementShift(timeline, card)).toBe(206);
    expect(319.5 - 206).toBeGreaterThanOrEqual(113);
    expect(620.25 - 206).toBeLessThanOrEqual(425 - 8);

    // A card whose question and decision row cannot both be shown: resting the question on the box's
    // top (150 - 113 = 37) would leave the row below the box. The row keeps its place on the end
    // fade's clearance (580 - 393 = 187) rather than dropping into the fade to 413, which hides the
    // question all the same.
    timeline.scrollTop = 0;
    stubBox(label, 100, 122);
    stubBox(card, 130, 600);
    stubBox(question, 150, 170);
    stubBox(actionRow, 540, 580);
    expect(approvalPlacementShift(timeline, card)).toBe(187);
    timeline.remove();
  });

  test('a card with a trailing deck trigger rests whole above the end fade, the tool row passing under the header (owner, 2026-12-02)', () => {
    const timeline = document.createElement('div');
    const item = document.createElement('div');
    item.className = 'chat-tool-call-group';
    const label = document.createElement('button');
    label.className = 'chat-tool-call-row';
    const card = document.createElement('div');
    const actions = document.createElement('div');
    actions.className = 'cinder-approval-card__row-actions';
    const deck = document.createElement('div');
    card.append(actions, deck);
    item.append(label, card);
    timeline.append(item);
    document.body.append(timeline);
    stubBox(timeline, 52, 473.5);
    timeline.style.setProperty('--cinder-chat-overlay-inset-start', '71px');
    timeline.style.paddingTop = '83px';
    Object.defineProperty(timeline, 'scrollHeight', { value: 893, configurable: true });
    Object.defineProperty(timeline, 'clientHeight', { value: 422, configurable: true });
    Object.defineProperty(timeline, 'scrollTop', { value: 454, configurable: true });
    stubBox(label, 103, 147);
    stubBox(card, 151, 441.5);
    stubBox(actions, 360.5, 388.5);
    stubBox(deck, 400.5, 428.5);

    // The card (290px, plus the 32px fade) fits the 338.5px box, so it is placed whole: its bottom
    // (441.5) is already on the fade line, so no shift. The old action-row rule scrolled 32px up
    // to keep the label on the header line, which pushed the deck trigger (to 460.5) into the end
    // fade and the card's edge under the docked bar.
    expect(approvalPlacementShift(timeline, card)).toBe(0);
    timeline.remove();
  });

  test('at 320 by 640 with a deck trigger the card bottom and the trigger clear the end fade above the docked bar', () => {
    const timeline = document.createElement('div');
    const item = document.createElement('div');
    item.className = 'chat-tool-call-group';
    const label = document.createElement('button');
    label.className = 'chat-tool-call-row';
    const card = document.createElement('div');
    const actions = document.createElement('div');
    actions.className = 'cinder-approval-card__row-actions';
    const deck = document.createElement('div');
    card.append(actions, deck);
    item.append(label, card);
    timeline.append(item);
    document.body.append(timeline);
    stubBox(timeline, 52, 485);
    timeline.style.setProperty('--cinder-chat-overlay-inset-start', '38px');
    timeline.style.paddingTop = '50px';
    Object.defineProperty(timeline, 'scrollHeight', { value: 700, configurable: true });
    Object.defineProperty(timeline, 'clientHeight', { value: 433, configurable: true });
    Object.defineProperty(timeline, 'scrollTop', { value: 207, configurable: true });
    stubBox(label, 110, 150);
    stubBox(card, 185, 480);
    stubBox(actions, 395, 430);
    stubBox(deck, 440, 468);

    // The unit (370px) plus the fade is taller than the box, but the card is not: it rests with its
    // bottom on the fade line (485 - 32), a 27px shift, so the trigger ends at 441.
    const shift = approvalPlacementShift(timeline, card);
    expect(shift).toBe(27);
    expect(480 - shift!).toBeLessThanOrEqual(485 - 32);
    timeline.remove();
  });

  test('a trailing deck trigger keeps the full labeled unit at the transcript end when it fits', () => {
    const timeline = document.createElement('div');
    const item = document.createElement('div');
    item.className = 'chat-tool-call-group';
    const label = document.createElement('button');
    label.className = 'chat-tool-call-row';
    const card = document.createElement('div');
    const actions = document.createElement('div');
    actions.className = 'cinder-approval-card__row-actions';
    const deck = document.createElement('div');
    card.append(actions, deck);
    item.append(label, card);
    timeline.append(item);
    document.body.append(timeline);
    stubBox(timeline, 52, 473.5);
    timeline.style.setProperty('--cinder-chat-overlay-inset-start', '71px');
    timeline.style.paddingTop = '83px';
    Object.defineProperty(timeline, 'scrollHeight', { value: 893, configurable: true });
    Object.defineProperty(timeline, 'clientHeight', { value: 422, configurable: true });
    Object.defineProperty(timeline, 'scrollTop', { value: 454, configurable: true });
    stubBox(label, 170, 214);
    stubBox(card, 218, 430);
    stubBox(actions, 330, 358);
    stubBox(deck, 370, 398);

    // The 260px labeled unit plus the 32px overlay fade fits the 338.5px arrival box, so the
    // established 17px end-rest remains instead of using the shorter action-row fallback.
    expect(approvalPlacementShift(timeline, card)).toBe(17);
    timeline.remove();
  });

  test('the labelling row is found in Chat’s group of tool calls: the step’s row and the card, with no message article', () => {
    // Chat draws a turn's calls as one group: each step's row, and under them the approval card.
    // There is no `article[data-message-id]` around them.
    const timeline = document.createElement('div');
    timeline.className = 'chat-timeline';
    const wrapper = document.createElement('div');
    const rail = document.createElement('div');
    const earlierItem = document.createElement('div');
    earlierItem.className = 'chat-tool-call-group';
    const earlier = document.createElement('button');
    earlier.className = 'chat-tool-call-row';
    earlierItem.append(earlier);
    const item = document.createElement('div');
    item.className = 'chat-tool-call-group';
    const label = document.createElement('button');
    label.className = 'chat-tool-call-row';
    const nested = document.createElement('div');
    nested.className = 'chat-approval-group-rows';
    const card = document.createElement('div');
    nested.append(card);
    item.append(label, nested);
    rail.append(earlierItem, item);
    wrapper.append(rail);
    timeline.append(wrapper);
    document.body.append(timeline);
    stubBox(earlier, 60, 100);
    stubBox(label, 123, 175);
    stubBox(card, 180, 425);

    expect(card.closest('article[data-message-id]')).toBeNull();
    // The row of the card's own item leads the unit, not the earlier call's row.
    expect(approvalUnitBox(card)).toEqual({ top: 123, bottom: 425 });
    timeline.remove();
  });

  test('the card and the row that labels it are one unit to keep clear', () => {
    const message = document.createElement('article');
    message.setAttribute('data-message-id', 'm1');
    const earlier = document.createElement('div');
    earlier.className = 'chat-tool-call-row';
    const label = document.createElement('button');
    label.className = 'chat-tool-call-row';
    const card = document.createElement('div');
    message.append(earlier, label, card);
    document.body.append(message);
    stubBox(earlier, 100, 140);
    stubBox(label, 159, 211);
    stubBox(card, 215, 400);

    // The nearest row before the card labels it, so its top, not the card's, leads the unit.
    expect(approvalUnitBox(card)).toEqual({ top: 159, bottom: 400 });
    message.remove();
  });

  test('a closed group’s steps take no room, so its header labels the card, not a step it hides', () => {
    const group = document.createElement('div');
    group.className = 'chat-tool-call-group';
    const heading = document.createElement('h3');
    heading.className = 'chat-tool-call-heading';
    const list = document.createElement('ol');
    list.hidden = true;
    const hiddenRow = document.createElement('button');
    hiddenRow.className = 'chat-tool-call-row';
    list.append(hiddenRow);
    const card = document.createElement('div');
    group.append(heading, list, card);
    document.body.append(group);
    stubBox(heading, 170, 190);
    // A step in a closed list has no box at all.
    stubBox(hiddenRow, 0, 0);
    stubBox(card, 196, 420);

    expect(approvalUnitBox(card)).toEqual({ top: 170, bottom: 420 });
    group.remove();
  });
});

describe('where a waiting approval lands when it opens (COR-2327)', () => {
  // A transcript 286px tall, as on a 320 by 640 phone, and the 12px clearance under a card.
  const viewport = { top: 100, bottom: 386 };

  test('a card that fits is shown whole: scrolled down until its bottom and the clearance show', () => {
    const card = { top: 300, bottom: 540 };
    expect(approvalTallerThanTranscript(card, viewport)).toBe(false);
    expect(approvalArrivalShift(card, viewport)).toBe(540 + APPROVAL_BOTTOM_CLEARANCE - 386);
  });

  test('a card that fits with its top above the transcript scrolls up to its top', () => {
    expect(approvalArrivalShift({ top: 40, bottom: 200 }, viewport)).toBe(-60);
  });

  test('a card that fits and is in view stays where it is', () => {
    expect(approvalArrivalShift({ top: 120, bottom: 360 }, viewport)).toBe(0);
  });

  test('a card taller than the transcript has its actions aligned to the bottom, its top off', () => {
    const below = { top: 200, bottom: 585 };
    expect(approvalTallerThanTranscript(below, viewport)).toBe(true);
    expect(approvalArrivalShift(below, viewport)).toBe(585 + APPROVAL_BOTTOM_CLEARANCE - 386);
    // Shown from its top (as a lift would), it scrolls down until the bottom is at the bottom.
    const fromTop = { top: 108, bottom: 493 };
    expect(approvalArrivalShift(fromTop, viewport)).toBe(493 + APPROVAL_BOTTOM_CLEARANCE - 386);
    // Already aligned, it stays.
    expect(approvalArrivalShift({ top: -11, bottom: 374 }, viewport)).toBe(0);
  });

  test('a card that fits rests at the end the transcript pins to, reached from above or from the end', () => {
    // The transcript ends 15px under the card: its end padding, more than the clearance.
    const atEnd = { top: 131, bottom: 371 };
    // From above, 169px short of the end: it scrolls to the end, not 3px short of it.
    const fromAbove = { top: 300, bottom: 540 };
    expect(approvalArrivalShift(fromAbove, viewport)).toBe(166);
    expect(approvalArrivalRestShift(fromAbove, viewport, 169)).toBe(169);
    // Already at the end, where the transcript's pin put it, it stays: one resting place.
    expect(approvalArrivalRestShift(atEnd, viewport, 0)).toBe(0);
    // Whole in view but short of the end, it goes on to the end while the end keeps it whole.
    expect(approvalArrivalRestShift({ top: 151, bottom: 359 }, viewport, 20)).toBe(20);
  });

  test('a card rests short of the end when the end would scroll its top off', () => {
    const card = { top: 120, bottom: 360 };
    expect(approvalArrivalRestShift(card, viewport, 40)).toBe(0);
    expect(approvalArrivalRestShift({ top: 300, bottom: 540 }, viewport, 400)).toBe(166);
  });

  test('a card with its labelling row above it rests at the end only while the whole unit clears the overlay', () => {
    // `viewport` here starts below the header overlay. The labelling row (top 159) leads the unit.
    const unit = { top: 159, bottom: 340 };
    // The end moves the unit up 20px: its top lands at 139, still below the box's top (100).
    expect(approvalArrivalRestShift(unit, viewport, 20)).toBe(20);
    // The end would move it up 80px, its top to 79: under the header, so it stays where it is.
    expect(approvalArrivalRestShift(unit, viewport, 80)).toBe(0);
  });

  test('under a header, the place a unit is put is a place it rests: a second pass moves nothing', () => {
    // 320 by 640: the box runs from 179, under the header, to 476. A unit of 300px does not fit
    // above the end fade, and one of 200px does; each starts below, above and astride its rest.
    const box = { top: 179, bottom: 476 };
    for (const blockSize of [300, 200]) {
      for (const top of [-200, 60, 144, 179, 240, 520]) {
        const unit = { top, bottom: top + blockSize };
        const shift = approvalArrivalRestShift(unit, box, 1000, APPROVAL_BOTTOM_CLEARANCE, true);
        const placed = { top: unit.top - shift, bottom: unit.bottom - shift };
        const again = approvalArrivalRestShift(
          placed,
          box,
          1000 - shift,
          APPROVAL_BOTTOM_CLEARANCE,
          true,
        );
        expect(again, `${blockSize}px unit from ${top}`).toBe(0);
        // The decision row, the unit's bottom, is whole above the end fade either way.
        expect(placed.bottom, `${blockSize}px unit from ${top}`).toBeLessThanOrEqual(476 - 24);
        if (blockSize === 200) expect(placed.top).toBeGreaterThanOrEqual(179);
        // The unit that does not fit keeps its decision row in the box's lower half: on the fade
        // line when it had to move, and where it was when it was already there.
        else expect(placed.bottom).toBeGreaterThanOrEqual((179 + 476) / 2);
      }
    }
  });

  test('a unit that does not fit and already shows its decision row is never scrolled up off the end', () => {
    // 320 by 640 at the transcript's end: the label row is at 123, under the header that ends at
    // 167, and the card's bottom is at 428, above the fade line (444). It rests there.
    const box = { top: 179, bottom: 476 };
    expect(
      approvalArrivalRestShift({ top: 123, bottom: 428 }, box, 0, APPROVAL_BOTTOM_CLEARANCE, true),
    ).toBe(0);
    // Jump to latest's band, were it to show, shrinks the box: still no shift, so nothing feeds.
    for (const bottom of [476, 440, 430]) {
      expect(
        approvalArrivalRestShift(
          { top: 123, bottom: 428 },
          { top: 179, bottom },
          0,
          APPROVAL_BOTTOM_CLEARANCE,
          true,
        ),
      ).toBe(0);
    }
  });

  test('a card above the transcript, or taller than it, keeps the shift that places it', () => {
    expect(approvalArrivalRestShift({ top: 40, bottom: 200 }, viewport, 100)).toBe(-60);
    const taller = { top: 200, bottom: 585 };
    expect(approvalArrivalRestShift(taller, viewport, 300)).toBe(
      585 + APPROVAL_BOTTOM_CLEARANCE - 386,
    );
  });

  test('the clearance counts: a card exactly the transcript tall is taller with it', () => {
    expect(approvalTallerThanTranscript({ top: 100, bottom: 386 }, viewport)).toBe(true);
    expect(approvalTallerThanTranscript({ top: 100, bottom: 374 }, viewport)).toBe(false);
  });
});

describe('approval review box', () => {
  const row = { top: 330, bottom: 370, left: 10, right: 290 };
  const viewport = { top: 0, bottom: 400, left: 0, right: 300 };

  test('reaches the card bottom plus the clearance when the card fits', () => {
    const box = approvalReviewBox(row, { top: 100, bottom: 380 }, 400);
    expect(box).toEqual({ ...row, bottom: 380 + APPROVAL_BOTTOM_CLEARANCE });
  });

  test('a row flush against the transcript bottom is not visible, so the reminder shows', () => {
    const flush = { top: 340, bottom: 380, left: 10, right: 290 };
    const box = approvalReviewBox(flush, { top: 100, bottom: 392 }, 400);
    expect(approvalRowVisible(box, viewport, false, 0)).toBe(false);
  });

  test('scrolls until the clearance sits below the card', () => {
    const flush = { top: 360, bottom: 400, left: 10, right: 290 };
    const box = approvalReviewBox(flush, { top: 100, bottom: 412 }, 400);
    expect(approvalActionRowShift(box, viewport, 0)).toBe(24);
  });

  test('falls back to the row when the card with its clearance is taller than the box', () => {
    expect(approvalReviewBox(row, { top: 0, bottom: 395 }, 70)).toBe(row);
  });
});

describe('approval row visibility with and without the reminder', () => {
  const reminder = 48;
  // The transcript's box with the reminder off screen, and the box it has while the reminder
  // takes its room from the bottom.
  const without = { top: 0, bottom: 400, left: 0, right: 300 };
  const withReminder = { top: 0, bottom: 400 - reminder, left: 0, right: 300 };
  const row = (top: number, bottom: number) => ({ top, bottom, left: 10, right: 290 });

  /** The answer must not depend on whether the box it reads already excludes the reminder. */
  function answers(rowBox: ReturnType<typeof row>): [boolean, boolean] {
    return [
      approvalRowVisible(rowBox, without, false, reminder),
      approvalRowVisible(rowBox, withReminder, true, reminder),
    ];
  }

  test('a row wholly in view is visible either way', () => {
    expect(answers(row(200, 244))).toEqual([true, true]);
  });

  test('a row partly under the composer is not visible either way', () => {
    expect(answers(row(380, 424))).toEqual([false, false]);
  });

  test('a row above the fold is not visible either way', () => {
    expect(answers(row(-20, 24))).toEqual([false, false]);
  });

  test('a row ending at or above the tall box bottom is visible in both reminder states', () => {
    expect(answers(row(330, 374))).toEqual([true, true]);
    expect(answers(row(356, 400))).toEqual([true, true]);
    expect(answers(row(358, 402))).toEqual([false, false]);
  });

  test('a row clipped on the side is not visible', () => {
    expect(
      approvalRowVisible({ top: 100, bottom: 140, left: -5, right: 290 }, without, false, 0),
    ).toBe(false);
  });

  test('the visible box is the reminder-absent box in both states', () => {
    expect(approvalVisibleBox(without, false, reminder).bottom).toBe(400);
    expect(approvalVisibleBox(withReminder, true, reminder).bottom).toBe(400);
  });

  test('the arrival scroll targets the same box, so a row it clears is a row the reminder accepts', () => {
    const rowBox = row(380, 424);
    const box = approvalVisibleBox(withReminder, true, reminder);
    const shift = approvalActionRowShift(rowBox, box, 8);
    const moved = row(rowBox.top - shift, rowBox.bottom - shift);
    expect(answers(moved)).toEqual([true, true]);
  });
});

describe('approvalArrivalRestShift, a unit that fits under a header', () => {
  test('rests in one place from wherever it starts: its top on the header line, or the end where that comes first', () => {
    // 320 by 640: the box runs from 179, under the header, to 476; the fade line is at 444.
    const box = { top: 179, bottom: 476 };
    for (const top of [-200, 60, 144, 179, 200, 240, 520]) {
      const unit = { top, bottom: top + 200 };
      const shift = approvalArrivalRestShift(unit, box, 1000, APPROVAL_BOTTOM_CLEARANCE, true);
      expect(unit.top - shift, `from ${String(top)}`).toBe(179);
    }
    // The transcript's end comes first: it rests there, with its top below the line.
    expect(
      approvalArrivalRestShift({ top: 240, bottom: 440 }, box, 20, APPROVAL_BOTTOM_CLEARANCE, true),
    ).toBe(20);
    expect(
      approvalArrivalRestShift({ top: 220, bottom: 420 }, box, 0, APPROVAL_BOTTOM_CLEARANCE, true),
    ).toBe(0);
  });
});

describe('a placement that holds the transcript is told when its layout changes', () => {
  /** A transcript, with a card that waits in it when `waiting`. */
  function transcriptWith(waiting: boolean): { transcript: HTMLElement; card: HTMLElement } {
    const transcript = document.createElement('div');
    const card = document.createElement('article');
    card.className = 'cinder-approval-card';
    card.dataset['cinderState'] = waiting ? 'pending' : 'approved';
    transcript.append(card);
    document.body.append(transcript);
    return { transcript, card };
  }

  test('nothing holds it: nothing is told, and the pin does not stand aside', () => {
    const { transcript } = transcriptWith(true);
    expect(heldApprovalLayoutChanged(transcript)).toBe(false);
  });

  test('every placement that holds it places again, once each, and the pin stands aside', () => {
    const { transcript } = transcriptWith(true);
    const placed: string[] = [];
    const chatLetsGo = holdApprovalPlacement(transcript, () => placed.push('chat'));
    const hostLetsGo = holdApprovalPlacement(transcript, () => placed.push('host'));
    expect(heldApprovalLayoutChanged(transcript)).toBe(true);
    expect(placed).toEqual(['chat', 'host']);
    // One lets go (the person took the transcript from it), twice over: the other still holds.
    chatLetsGo();
    chatLetsGo();
    expect(heldApprovalLayoutChanged(transcript)).toBe(true);
    expect(placed).toEqual(['chat', 'host', 'host']);
    hostLetsGo();
    expect(heldApprovalLayoutChanged(transcript)).toBe(false);
    expect(placed).toEqual(['chat', 'host', 'host']);
  });

  test('a hold with nothing to place with still holds, and two holds given one function are two', () => {
    const { transcript } = transcriptWith(true);
    const letGo = holdApprovalPlacement(transcript);
    expect(heldApprovalLayoutChanged(transcript)).toBe(true);
    letGo();
    let placed = 0;
    const place = (): void => {
      placed += 1;
    };
    const first = holdApprovalPlacement(transcript, place);
    const second = holdApprovalPlacement(transcript, place);
    first();
    expect(heldApprovalLayoutChanged(transcript)).toBe(true);
    expect(placed).toBe(1);
    second();
    expect(heldApprovalLayoutChanged(transcript)).toBe(false);
  });

  test('an approval decided somewhere else holds nothing, and no placement is told', () => {
    const { transcript, card } = transcriptWith(true);
    let placed = 0;
    holdApprovalPlacement(transcript, () => {
      placed += 1;
    });
    card.dataset['cinderState'] = 'approved';
    expect(heldApprovalLayoutChanged(transcript)).toBe(false);
    expect(placed).toBe(0);
  });

  test('a placement that lets go while it places leaves the others told', () => {
    const { transcript } = transcriptWith(true);
    const placed: string[] = [];
    let letGo = (): void => {};
    letGo = holdApprovalPlacement(transcript, () => {
      placed.push('first');
      letGo();
    });
    holdApprovalPlacement(transcript, () => placed.push('second'));
    expect(heldApprovalLayoutChanged(transcript)).toBe(true);
    expect(placed).toEqual(['first', 'second']);
  });

  test('the person taking it ends every hold at once, and none holds it again for the approvals that waited then (COR-3110)', () => {
    const { transcript, card } = transcriptWith(true);
    card.setAttribute('data-cinder-tool-approval-call-id', 'call-1');
    const said: string[] = [];
    holdApprovalPlacement(
      transcript,
      () => said.push('chat placed'),
      () => said.push('chat released'),
    );
    holdApprovalPlacement(
      transcript,
      () => said.push('host placed'),
      () => said.push('host released'),
    );
    releaseApprovalPlacement(transcript);
    expect(said).toEqual(['chat released', 'host released']);
    expect(approvalPlacementReleased(transcript)).toBe(true);
    // A placement that starts over for the same approval holds nothing, and the pin rests it.
    holdApprovalPlacement(transcript, () => said.push('chat placed again'))();
    holdApprovalPlacement(transcript, () => said.push('chat placed again'));
    expect(heldApprovalLayoutChanged(transcript)).toBe(false);
    expect(said).toEqual(['chat released', 'host released']);

    // A new approval waits: that is a new arrival, and it is held and placed.
    const next = document.createElement('article');
    next.className = 'cinder-approval-card';
    next.dataset['cinderState'] = 'pending';
    next.setAttribute('data-cinder-tool-approval-call-id', 'call-2');
    transcript.append(next);
    expect(approvalPlacementReleased(transcript)).toBe(false);
    holdApprovalPlacement(transcript, () => said.push('placed the new one'));
    expect(heldApprovalLayoutChanged(transcript)).toBe(true);
    expect(said.at(-1)).toBe('placed the new one');

    // With no card waiting there is nothing it was taken from: the next card drawn is placed.
    releaseApprovalPlacement(transcript);
    card.remove();
    next.remove();
    expect(approvalPlacementReleased(transcript)).toBe(false);
  });
});
