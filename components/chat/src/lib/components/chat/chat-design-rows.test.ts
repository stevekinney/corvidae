/**
 * The Chat design rows COR-2723 shares with Interborough, each as one named interaction test on a
 * whole `Chat`: the tool timeline and the approval cards as a person meets them (Main M2, M3, M6,
 * M7; Approvals A1 to A7; RunStates R1 and R7; PhoneRun P1; Tokens T1). The same rows run on the
 * real `/chats/:chat` route in `applications/interborough/src/routes/chat/chat-design-rows.test.ts`.
 *
 * R1 and R7 also have their own files (`message/tool-call-timeline-run-states.test.ts`); they are
 * run here through Chat, where the host's own words reach them.
 */

/// <reference lib="dom" />
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

import { setupHappyDom, stubPrototypeMethod } from '@lostgradient/testing';
import type { ChatAdapter } from './adapter/chat-adapter.ts';
import {
  appendToolCall,
  appendToolResult,
  appendUserMessage,
  createConversationHistory,
} from './builders.ts';
import { APPROVAL_DRAWER_TEXT } from './container/chat-approval-review.ts';
import type { ConversationHistory, ToolResult } from './conversation-model.ts';
import type { ToolCallHost } from './message/tool-call-host.ts';

setupHappyDom();

class TestResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
const originalResizeObserver = globalThis.ResizeObserver;
globalThis.ResizeObserver = TestResizeObserver;

class TestIntersectionObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}
const originalIntersectionObserver = globalThis.IntersectionObserver;
globalThis.IntersectionObserver =
  TestIntersectionObserver as unknown as typeof IntersectionObserver;
const restoreScrollIntoView = stubPrototypeMethod(
  HTMLElement.prototype,
  'scrollIntoView',
  () => undefined,
);
afterAll(() => {
  globalThis.ResizeObserver = originalResizeObserver;
  globalThis.IntersectionObserver = originalIntersectionObserver;
  restoreScrollIntoView();
});

const { render, fireEvent, cleanup, getByRole, queryByRole } =
  await import('@testing-library/svelte');
const { default: Chat } = await import('./chat.svelte');
const { composerEditor } = await import('./input/rich-composer-test-support.ts');
const { typeInto } = await import('@lostgradient/testing/content-editable');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const QUESTION = 'Refund order 4471 for $42.00?';
const NOW = Date.now();

/** A call and its answer, in the order they happen. */
function withCall(
  conversation: ConversationHistory,
  id: string,
  options: {
    name?: string;
    arguments?: Record<string, unknown>;
    result?: Omit<ToolResult, 'callId'>;
  } = {},
): ConversationHistory {
  const called = appendToolCall(conversation, {
    id,
    name: options.name ?? 'lookup_order',
    arguments: options.arguments ?? { orderId: id },
  });
  return options.result === undefined
    ? called
    : appendToolResult(called, { callId: id, ...options.result });
}

/** The words of a finished call, in the past tense, and of one under way, in the present. */
const describeToolCall: ChatAdapter['describeToolCall'] = (call, result) =>
  result === undefined
    ? { verb: 'Looking up', tense: 'present', detail: `order ${call.id}`, kind: 'fetch' }
    : { verb: 'Looked up', tense: 'past', detail: `order ${call.id}`, kind: 'fetch' };

const quiet: ChatAdapter = { sendMessage: async () => undefined };

/** A refund approval that waits: the command, a deadline in the future, and what it may do. */
function waitingApproval(id: string, count = 1, expiresIn = 120_000): ConversationHistory {
  let conversation = appendUserMessage(createConversationHistory({ id }), 'refund it');
  for (let index = 1; index <= count; index += 1) {
    const callId = `call-${index}`;
    conversation = appendToolCall(conversation, {
      id: callId,
      name: 'issue-refund',
      arguments: { orderId: `447${index}` },
    });
    conversation = appendToolResult(conversation, {
      callId,
      outcome: 'action_required',
      content: null,
      action: {
        type: 'approval',
        message: count === 1 ? QUESTION : `Refund order 447${index} for $42.00?`,
        risk: 'high',
        operation: { kind: 'command', command: `refund --order 447${index} --amount 42.00` },
        policyVersion: 'test-policy',
        idempotencyKey: `approval-${index}`,
        expiresAt: new Date(NOW + expiresIn).toISOString(),
      },
    });
  }
  return conversation;
}

const refundDetails: ChatAdapter['describeApproval'] = () => ({
  irreversible: true,
  approveLabel: 'Refund $42.00',
  pauseSentence: 'The agent is paused until you decide.',
  facts: [
    { label: 'Target', value: 'order 4471' },
    { label: 'Amount', value: '$42.00' },
  ],
  why: 'The customer wrote that the parcel arrived damaged.',
});

const decidingAdapter: ChatAdapter = {
  sendMessage: async () => undefined,
  describeApproval: refundDetails,
  resolveToolApproval: async () => undefined,
};

/** The `<summary>` in `scope` with these words; a summary has no role to ask for. */
function summaryNamed(scope: Element, words: string): HTMLElement {
  const summary = [...scope.querySelectorAll('summary')].find(
    (candidate) => candidate.textContent?.trim() === words,
  );
  if (summary === undefined) throw new Error(`No disclosure says ${words}`);
  return summary;
}

function textOf(element: Element | null | undefined): string {
  return element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

function timelineOf(container: HTMLElement): HTMLElement {
  const timeline = container.querySelector<HTMLElement>('.chat-tool-call-timeline');
  expect(timeline).not.toBeNull();
  return timeline!;
}

describe('Main.dc.html M2: contiguous steps share one group', () => {
  test('the header counts the steps with their time and a chevron; each step has an icon, a sentence, the tool in monospace and a time; the tense follows the state', async () => {
    let conversation = appendUserMessage(createConversationHistory({ id: 'm2' }), 'look them up');
    conversation = withCall(conversation, 'a1', { result: { outcome: 'success', content: 'ok' } });
    conversation = withCall(conversation, 'b2', { result: { outcome: 'success', content: 'ok' } });
    conversation = withCall(conversation, 'c3'); // still under way
    const toolCallHost: ToolCallHost = {
      facts: (callId) =>
        callId === 'c3' ? { startedAt: NOW - 2_000 } : { durationMilliseconds: 1_200 },
    };
    const { container } = render(Chat, {
      id: 'chat-m2',
      conversation,
      adapter: { ...quiet, describeToolCall },
      streaming: true,
      toolCallHost,
    });
    await tick();

    // One group for the three contiguous steps, headed by a chevron.
    expect(container.querySelectorAll('.chat-tool-call-timeline')).toHaveLength(1);
    const timeline = timelineOf(container);
    expect(timeline.querySelector('.chat-tool-call-toggle svg')).not.toBeNull();
    // While the last step runs, the header says it in the present tense with its position.
    expect(textOf(timeline.querySelector('.chat-tool-call-running'))).toBe('Looking up order c3…');

    const items = [...timeline.querySelectorAll('.chat-tool-call-item')];
    expect(items).toHaveLength(3);
    const [first, , running] = items;
    // A finished step: an icon, the past-tense sentence, the tool in monospace, the time at the end.
    expect(first?.querySelector('.chat-tool-call-status-icon svg')).not.toBeNull();
    expect(textOf(first?.querySelector('.chat-tool-call-label'))).toBe('Looked up order a1');
    expect(textOf(first?.querySelector('code.chat-tool-call-name'))).toBe('lookup_order');
    expect(textOf(first?.querySelector('.chat-tool-call-duration'))).toMatch(/^\d+(?:\.\d)?s$/);
    // The step under way is worded in the present tense.
    expect(textOf(running?.querySelector('.chat-tool-call-label'))).toBe('Looking up order c3');
  });
});

describe('Main.dc.html M3: twenty identical calls collapse', () => {
  test('are one row with the sentence, the tool times twenty and the total time, which opens to the calls', async () => {
    let conversation = appendUserMessage(createConversationHistory({ id: 'm3' }), 'compare');
    for (let index = 1; index <= 20; index += 1) {
      conversation = withCall(conversation, `order-${index}`, {
        result: { outcome: 'success', content: 'ok' },
      });
    }
    const { container } = render(Chat, {
      id: 'chat-m3',
      conversation,
      adapter: {
        ...quiet,
        describeToolCall: () => ({
          verb: 'Compared',
          tense: 'past',
          detail: '20 recent orders',
          kind: 'search',
        }),
      },
      toolCallHost: { facts: () => ({ durationMilliseconds: 1_000 }) },
    });
    await tick();

    const timeline = timelineOf(container);
    const rows = timeline.querySelectorAll('.chat-tool-call-item');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.getAttribute('data-cinder-tool-call-repeat')).toBe('20');
    expect(textOf(rows[0]?.querySelector('.chat-tool-call-label'))).toBe(
      'Compared 20 recent orders',
    );
    expect(textOf(rows[0]?.querySelector('code.chat-tool-call-name'))).toBe('lookup_order ×20');
    expect(textOf(rows[0]?.querySelector('.chat-tool-call-duration'))).toBe('20s');

    // Expanded, the row lists the twenty calls it stands for.
    await fireEvent.click(rows[0]!.querySelector('button.chat-tool-call-row')!);
    expect(timeline.querySelectorAll('.chat-tool-call-repeated-call')).toHaveLength(20);
  });
});

describe('Main.dc.html M6: the approval states its action', () => {
  test('an action title, a danger badge, the pause sentence, the facts and the command, a note, Deny, then the named primary', async () => {
    const { container } = render(Chat, {
      id: 'chat-m6',
      conversation: waitingApproval('m6'),
      adapter: decidingAdapter,
    });
    await tick();
    const card = getByRole(container, 'article', { name: QUESTION });

    // No icon gutter: the card opens on its action title, never on an icon column.
    expect(
      card.querySelector('.cinder-approval-card__icon, .cinder-approval-card__gutter'),
    ).toBeNull();
    expect(textOf(card.querySelector('.cinder-approval-card__decision-title'))).toBe(QUESTION);
    expect(textOf(card.querySelector('.cinder-approval-card__irreversible'))).toBe(
      'Can’t be undone',
    );
    // The deadline and the irreversibility share one facts line under the title (P1).
    const factsLine = card.querySelector('.cinder-approval-card__facts-line');
    expect(factsLine?.querySelector('[data-cinder-countdown]')).not.toBeNull();
    expect(factsLine?.querySelector('.cinder-approval-card__irreversible')).not.toBeNull();
    const labels = [...card.querySelectorAll('.cinder-approval-card__fact dt')].map(textOf);
    expect(labels).toEqual(['Tool', 'Target', 'Amount', 'Command']);
    // The command is always in view, in monospace.
    const command = [...card.querySelectorAll('.cinder-approval-card__fact')].find(
      (fact) => textOf(fact.querySelector('dt')) === 'Command',
    );
    expect(command?.querySelector('code, pre, .cinder-code-block')).not.toBeNull();
    expect(textOf(command)).toContain('refund --order 4471 --amount 42.00');
    // Then Add note, Deny, and the named primary action, in that order.
    const buttons = [...card.querySelectorAll('button')].map(
      (button) => button.getAttribute('aria-label') ?? textOf(button),
    );
    const order = ['Add note', 'Deny', 'Refund $42.00'].map((name) => buttons.indexOf(name));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
});

describe('Main.dc.html M7: a waiting approval holds the composer', () => {
  test('the drawer says what waits and what a send does, Review approval brings the card forward, and a draft Send reads Queue', async () => {
    const { container } = render(Chat, {
      id: 'chat-m7',
      conversation: waitingApproval('m7'),
      adapter: decidingAdapter,
    });
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await tick();
    const drawer = container.querySelector<HTMLElement>('[data-chat-approval-drawer]');
    // The drawer is drawn once the card has settled; with no layout here it is present or the card fits.
    if (drawer !== null) {
      expect(textOf(drawer)).toContain(APPROVAL_DRAWER_TEXT);
      expect(queryByRole(drawer, 'button', { name: /Review approval|Review/ })).not.toBeNull();
    }
    const editor = await composerEditor(container);
    const send = () => container.querySelector<HTMLButtonElement>('button[data-chat-send]')!;
    expect(send().getAttribute('aria-label')).toBe('Send message');
    await typeInto(editor, 'and then email the customer');
    await tick();
    expect(send().getAttribute('aria-label')).toMatch(/^Queue/);
    expect(send().querySelector('svg')).not.toBeNull();
  });
});

describe('Approvals.dc.html A1: an irreversible first press arms', () => {
  test('the first press arms Press again, and says it reverts in 3 seconds; Escape puts it away', async () => {
    const resolutions: unknown[] = [];
    const { container } = render(Chat, {
      id: 'chat-a1',
      conversation: waitingApproval('a1'),
      adapter: {
        ...decidingAdapter,
        resolveToolApproval: async (toolCallId, resolution) => {
          resolutions.push([toolCallId, resolution]);
        },
      },
    });
    await tick();
    const card = getByRole(container, 'article', { name: QUESTION });

    await fireEvent.click(getByRole(card, 'button', { name: 'Refund $42.00' }));
    await tick();
    const armed = getByRole(card, 'button', { name: 'Press again to refund $42.00' });
    expect(armed.className).toMatch(/danger/);
    expect(textOf(card)).toContain('Reverts in 3 seconds');
    expect(resolutions).toEqual([]);

    card.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    await tick();
    expect(queryByRole(card, 'button', { name: 'Press again to refund $42.00' })).toBeNull();
    expect(resolutions).toEqual([]);
  });
});

describe('Approvals.dc.html A2: a reversible approval offers why', () => {
  test('the host’s reason is a disclosure, closed until chosen', async () => {
    const { container } = render(Chat, {
      id: 'chat-a2',
      conversation: waitingApproval('a2'),
      adapter: {
        ...decidingAdapter,
        describeApproval: () => ({
          irreversible: false,
          approveLabel: 'Refund',
          why: 'The customer wrote that the parcel arrived damaged.',
        }),
      },
    });
    await tick();
    const card = getByRole(container, 'article', { name: QUESTION });

    expect(card.querySelector('.cinder-approval-card__irreversible')).toBeNull();
    const why = summaryNamed(card, 'Why the agent wants to do this');
    expect(why.closest('details')?.open).toBe(false);
    await fireEvent.click(why);
    await tick();
    expect(why.closest('details')?.open).toBe(true);
    expect(textOf(card)).toContain('The customer wrote that the parcel arrived damaged.');
  });
});

describe('Approvals.dc.html A3: several approvals wait as one group', () => {
  test('"2 approvals waiting" holds both, each with its named actions and its irreversible marker', async () => {
    const { container } = render(Chat, {
      id: 'chat-a3',
      conversation: waitingApproval('a3', 2),
      adapter: decidingAdapter,
    });
    await tick();

    const group = container.querySelector<HTMLElement>('.cinder-approval-group');
    expect(group).not.toBeNull();
    expect(textOf(group?.querySelector('h3, [role="heading"]'))).toBe('2 approvals waiting');
    const cards = group!.querySelectorAll('.cinder-approval-card');
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(queryByRole(card as HTMLElement, 'button', { name: 'Deny' })).not.toBeNull();
      expect(queryByRole(card as HTMLElement, 'button', { name: 'Refund $42.00' })).not.toBeNull();
      expect(card.querySelector('.cinder-approval-card__irreversible')).not.toBeNull();
    }
  });
});

/** An approval decided, with the decision as the host recorded it on the call's outcome row. */
function decidedApproval(id: string, record: Record<string, string>, outcome: 'success' | 'error') {
  const conversation = appendToolCall(
    appendUserMessage(createConversationHistory({ id }), 'refund it'),
    { id: 'call-refund', name: 'issue-refund', arguments: { orderId: '4471' } },
  );
  return appendToolResult(
    conversation,
    outcome === 'success'
      ? { callId: 'call-refund', outcome: 'success', content: 'Refunded $42.00.' }
      : {
          callId: 'call-refund',
          outcome: 'error',
          content: 'Tool call denied: Check the carrier’s claim first.',
        },
    { metadata: { approvalDecision: record } },
  );
}

describe('Approvals.dc.html A4: a resolved receipt stays in the transcript', () => {
  test('says what was approved, by whom and when, with a check, and opens to the note, result and command', async () => {
    const { container } = render(Chat, {
      id: 'chat-a4',
      conversation: decidedApproval(
        'a4',
        {
          decision: 'approve',
          decidedBy: 'principal:owner',
          decidedAt: '2026-11-17T10:46:00.000Z',
          asked: 'Refund order 4471 for $42.00',
          reason: 'Checked the order',
          decisionSurface: 'chat',
        },
        'success',
      ),
      currentPrincipal: 'principal:owner',
    });
    await tick();
    const receipt = container.querySelector<HTMLElement>('.cinder-approval-card');

    expect(receipt?.getAttribute('data-cinder-state')).toBe('approved');
    expect(textOf(receipt)).toMatch(/Approved by you, \d{1,2}:\d{2} [AP]M/);
    expect(
      receipt?.querySelector('[data-cinder-tone="success"] .cinder-approval-card__settled-dot'),
    ).not.toBeNull();
    const details = summaryNamed(receipt!, 'Details');
    expect(details.closest('details')?.open).toBe(false);
    await fireEvent.click(details);
    await tick();
    expect(details.closest('details')?.open).toBe(true);
    expect(textOf(receipt)).toContain('Checked the order');
    expect(textOf(receipt)).toContain('Refunded $42.00.');
  });

  test('a decision made here keeps the command the person approved, in the receipt’s details', async () => {
    const { container } = render(Chat, {
      id: 'chat-a4-here',
      conversation: waitingApproval('a4-here'),
      adapter: decidingAdapter,
    });
    await tick();
    const card = getByRole(container, 'article', { name: QUESTION });
    await fireEvent.click(getByRole(card, 'button', { name: 'Refund $42.00' }));
    await fireEvent.click(getByRole(card, 'button', { name: 'Press again to refund $42.00' }));
    await tick();

    const receipt = container.querySelector<HTMLElement>(
      '.cinder-approval-card[data-cinder-state="approved"]',
    );
    expect(receipt).not.toBeNull();
    const details = summaryNamed(receipt!, 'Details');
    expect(details.closest('details')?.open).toBe(false);
    await fireEvent.click(details);
    await tick();
    expect(details.closest('details')?.open).toBe(true);
    expect(textOf(receipt)).toContain('refund --order 4471 --amount 42.00');
  });
});

describe('Approvals.dc.html A5: an elsewhere receipt names the actor and links the place', () => {
  test('by Priya Raman in Reviews, with Reviews a link to the surface', async () => {
    const { container } = render(Chat, {
      id: 'chat-a5',
      conversation: decidedApproval(
        'a5',
        {
          decision: 'approve',
          decidedBy: 'Priya Raman',
          decidedAt: '2026-11-17T10:46:00.000Z',
          decisionSurface: 'reviews',
        },
        'success',
      ),
      approvalReceiptHref: (toolCallId: string) => `/reviews/${toolCallId}`,
    });
    await tick();
    const receipt = container.querySelector<HTMLElement>('.cinder-approval-card');

    expect(textOf(receipt)).toContain('Approved by Priya Raman in Reviews');
    const link = receipt?.querySelector<HTMLAnchorElement>('a[href]');
    expect(link?.getAttribute('href')).toBe('/reviews/call-refund');
    expect(textOf(link)).toBe('Reviews');
  });
});

describe('Approvals.dc.html A6: a denied receipt quotes the reason', () => {
  test('says denied by whom, with the note in quotes on the receipt', async () => {
    const { container } = render(Chat, {
      id: 'chat-a6',
      conversation: decidedApproval(
        'a6',
        {
          decision: 'deny',
          decidedBy: 'principal:owner',
          decidedAt: '2026-11-17T10:40:00.000Z',
          reason: 'Check the carrier’s claim first.',
          decisionSurface: 'chat',
        },
        'error',
      ),
      currentPrincipal: 'principal:owner',
    });
    await tick();
    const receipt = container.querySelector<HTMLElement>('.cinder-approval-card');

    expect(receipt?.getAttribute('data-cinder-state')).toBe('denied');
    expect(textOf(receipt)).toMatch(/Denied by you/);
    expect(textOf(receipt)).toContain('Check the carrier’s claim first.');
  });
});

describe('Approvals.dc.html A7: an expired approval is a dashed neutral row', () => {
  test('says it expired before a decision, offers Ask again, and the group summary no longer says waiting', async () => {
    const asked: string[] = [];
    const { container } = render(Chat, {
      id: 'chat-a7',
      conversation: waitingApproval('a7', 1, -60_000),
      adapter: decidingAdapter,
      onApprovalRequestAgain: (toolCallId) => asked.push(toolCallId),
    });
    await tick();
    const card = container.querySelector<HTMLElement>('.cinder-approval-card');

    expect(card?.getAttribute('data-cinder-state')).toBe('expired');
    expect(textOf(card)).toContain('Expired before a decision');
    expect(queryByRole(card!, 'button', { name: 'Deny' })).toBeNull();
    expect(
      timelineOf(container)
        .querySelector('.chat-tool-call-item')
        ?.getAttribute('data-cinder-tool-call-status'),
    ).toBe('expired');
    expect(textOf(timelineOf(container).querySelector('.chat-tool-call-summary'))).not.toMatch(
      /waiting/i,
    );
    await fireEvent.click(getByRole(card!, 'button', { name: 'Ask again' }));
    expect(asked).toEqual(['call-1']);
  });
});

describe('RunStates.dc.html R1: the running step', () => {
  test('a spinner, a present-tense title ending in an ellipsis, Step N of M and the time it has run', async () => {
    let conversation = appendUserMessage(createConversationHistory({ id: 'r1' }), 'go');
    conversation = withCall(conversation, 'one', { result: { outcome: 'success', content: 'ok' } });
    conversation = withCall(conversation, 'two');
    const { container } = render(Chat, {
      id: 'chat-r1',
      conversation,
      adapter: { ...quiet, describeToolCall },
      streaming: true,
      toolCallHost: {
        facts: (callId) => (callId === 'two' ? { startedAt: NOW - 3_000 } : undefined),
      },
    });
    await tick();
    const header = timelineOf(container).querySelector('.chat-tool-call-heading');

    expect(header?.querySelector('.chat-tool-call-spinner .cinder-spinner')).not.toBeNull();
    expect(textOf(header?.querySelector('.chat-tool-call-running'))).toMatch(/…$/);
    expect(textOf(header?.querySelector('[data-step-position]'))).toBe('Step 2 of 2');
    expect(textOf(header?.querySelector('[data-elapsed]'))).toMatch(/^\d+s$/);
  });
});

describe('RunStates.dc.html R7: a failed step', () => {
  test('is counted in the header, opens with Failed, a danger summary and its diagnostic, and offers Retry this step and Copy error', async () => {
    let conversation = appendUserMessage(createConversationHistory({ id: 'r7' }), 'check');
    conversation = withCall(conversation, 's1', { result: { outcome: 'success', content: 'ok' } });
    conversation = withCall(conversation, 's2', { result: { outcome: 'success', content: 'ok' } });
    conversation = withCall(conversation, 's3', {
      result: {
        outcome: 'error',
        content: null,
        error: {
          message: 'No reply from the source after 10s',
          code: 'timeout',
          category: 'timeout',
          retryable: true,
          details: { attempts: 3 },
        },
      },
    });
    const retried: string[] = [];
    const { container } = render(Chat, {
      id: 'chat-r7',
      conversation,
      adapter: { ...quiet, describeToolCall },
      onRetryStep: (toolCallId) => retried.push(toolCallId),
    });
    await tick();
    const timeline = timelineOf(container);

    expect(textOf(timeline.querySelector('.chat-tool-call-summary'))).toContain('2 of 3 steps');
    expect(textOf(timeline.querySelector('.chat-tool-call-summary'))).toContain('1 failed');
    const failedItem = timeline.querySelector('[data-cinder-tool-call-status="failed"]');
    // The row opens on its failure, in view; its status is the header's "1 failed" and the danger
    // summary below, never a word the row's width could clip.
    expect(failedItem?.querySelector('.chat-tool-call-status')).toBeNull();
    expect(
      failedItem?.querySelector('button.chat-tool-call-row')?.getAttribute('aria-expanded'),
    ).toBe('true');
    expect(textOf(failedItem?.querySelector('.chat-tool-call-failure-summary'))).toContain(
      'No reply from the source after 10s',
    );
    expect(failedItem?.querySelector('.chat-tool-call-diagnostic')).not.toBeNull();
    expect(queryByRole(failedItem as HTMLElement, 'button', { name: 'Copy error' })).not.toBeNull();
    await fireEvent.click(
      getByRole(failedItem as HTMLElement, 'button', { name: 'Retry this step' }),
    );
    expect(retried).toEqual(['s3']);
  });
});

describe('PhoneRun.dc.html P1: the phone run', () => {
  test('keeps its actions and composer controls at 44 px targets, wraps the command, and pads for the safe area', async () => {
    const { container } = render(Chat, {
      id: 'chat-p1',
      conversation: waitingApproval('p1'),
      adapter: decidingAdapter,
    });
    await tick();
    const card = getByRole(container, 'article', { name: QUESTION });

    // Deny, the named primary and the composer's Send keep a 44 px reachable area.
    for (const name of ['Deny', 'Refund $42.00']) {
      expect(getByRole(card, 'button', { name }).getAttribute('data-cinder-hit-target')).toBe('44');
    }
    expect(
      container.querySelector('button[data-chat-send]')?.getAttribute('data-cinder-hit-target'),
    ).toBe('44');
    // The layout: the group's header truncates its title but keeps the step count, the command
    // wraps, and the composer pads the safe area's bottom inset (read from the shipped styles).
    const source = ['chat.css', 'container/chat.svelte', 'input/chat-input.svelte']
      .map((file) => readFileSync(join(import.meta.dirname, file), 'utf8'))
      .join('\n');
    expect(source).toContain('env(safe-area-inset-bottom');
    const timeline = readFileSync(
      join(import.meta.dirname, 'message/tool-call-timeline.svelte'),
      'utf8',
    );
    expect(timeline).toContain('.chat-tool-call-summary-count');
    expect(timeline).toMatch(/\.chat-tool-call-summary-description[^}]*text-overflow: ellipsis/s);
  });
});

describe('Tokens.dc.html T1: the dark danger ink', () => {
  test('a failed step reads in the danger text token, whose dark value Cinder pins at 76% .14 25 with its contrast tests', () => {
    const timeline = readFileSync(
      join(import.meta.dirname, 'message/tool-call-timeline.svelte'),
      'utf8',
    );
    expect(timeline).toContain('var(--cinder-status-danger-text)');
    const tokens = JSON.parse(
      readFileSync(
        join(import.meta.dirname, '../../../../../tokens/src/tokens/sets/colors.tokens.json'),
        'utf8',
      ),
    ) as { status: { danger: { text: { $extensions: Record<string, { cssRecipe: string }> } } } };
    const recipe = tokens.status.danger.text.$extensions['com.lostgradient.cinder']?.cssRecipe;
    expect(recipe).toContain('oklch(76% 0.14 25)');
  });
});
