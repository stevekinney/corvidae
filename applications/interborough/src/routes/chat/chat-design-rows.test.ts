/**
 * The Chat design rows COR-2723 shares with Interborough, each as one named interaction test on the
 * real `/chats/:chat` route: the tool timeline and the approval cards are Chat's own, and the page
 * supplies the host's facts (the review round's commands, the plugin panel's callbacks and the
 * links). The same rows run on the shared component in
 * `components/chat/src/lib/components/chat/chat-design-rows.test.ts`.
 *
 * Tokens T1 (the dark danger ink) is a Cinder token with its own contrast tests, and is the same
 * on the route as anywhere: it has no route interaction to run.
 */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, jest, test } from 'bun:test';

import { replaceTextIn } from '@lostgradient/testing/content-editable';
import { findDisclosure, isDisclosureOpen } from '~/src/lib/disclosure.test-support.ts';
import { settle, until } from '~/src/lib/fake-timers.test-support.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import { bureau, CONTEXT, landAt, loadedComposer } from '~/src/lib/route-component.test-support.ts';
import ChatConversation from './chat-conversation.svelte';

let restore: (() => void) | undefined;
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  restore?.();
  restore = undefined;
});

const sse = (events: readonly unknown[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });

/** The frames of one call: its start, its arguments and its end. */
const callFrames = (id: string, name: string, args: Record<string, unknown>) => [
  { type: 'TOOL_CALL_START', toolCallId: id, toolCallName: name },
  { type: 'TOOL_CALL_ARGS', toolCallId: id, delta: JSON.stringify(args) },
  { type: 'TOOL_CALL_END', toolCallId: id },
];

/** The frame of a call's answer. */
const answerFrame = (id: string, content: unknown, metadata?: Record<string, unknown>) => ({
  type: 'TOOL_CALL_RESULT',
  messageId: `result-${id}`,
  toolCallId: id,
  content: typeof content === 'string' ? content : JSON.stringify(content),
  role: 'tool',
  ...(metadata === undefined ? {} : { metadata }),
});

/** A run that streams `frames` under the run's own start and a successful end, unless it parks. */
function runOf(frames: readonly unknown[], outcome?: unknown) {
  return (url: string, init?: RequestInit): Response | undefined => {
    if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages: [] });
    if (url.includes('/threads/')) {
      return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
    }
    if (!url.includes('/agents/')) return undefined;
    const input: { runId: string } = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
    return sse([
      { type: 'RUN_STARTED', threadId: 'session-1', runId: input.runId },
      ...frames,
      {
        type: 'RUN_FINISHED',
        threadId: 'session-1',
        runId: input.runId,
        ...(outcome === undefined ? {} : { outcome }),
      },
    ]);
  };
}

const mount = () =>
  render(QueryPage, {
    props: {
      page: ChatConversation,
      pageProps: { sessionId: 'session-1', title: 'Plan the week', agentName: 'assistant' },
    },
  } as never);

async function send(container: HTMLElement, text: string): Promise<void> {
  const box = await loadedComposer(container);
  await replaceTextIn(box, text);
  await fireEvent.keyDown(box, { key: 'Enter' });
}

const textOf = (element: Element | null | undefined): string =>
  element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

/**
 * The frames of a refund that waits on its person: what it was given, and what it may do, which
 * the Bureau says on the interrupt (whether it can be undone, why the agent asks, its deadline).
 */
function refundApproval(
  callId: string,
  options: {
    irreversible?: boolean;
    why?: string;
    expiresAt?: string;
    arguments?: Record<string, unknown>;
  } = {},
) {
  const approvalId = `approval:native-1:${callId}`;
  const message = `Refund order ${callId}?`;
  return {
    frames: [
      ...callFrames(callId, 'issue-refund', options.arguments ?? { cents: 4200, orderId: callId }),
      answerFrame(callId, 'requires approval'),
    ],
    interrupt: {
      id: approvalId,
      reason: 'tool-approval',
      toolCallId: callId,
      message,
      ...(options.expiresAt === undefined ? {} : { expiresAt: options.expiresAt }),
      metadata: {
        '@lostgradient/bureau': {
          kind: 'tool-approval',
          round: 2,
          // What the Bureau sends for a tool whose policy declares no risk of its own.
          risk: 'high',
          ...(options.irreversible === undefined ? {} : { irreversible: options.irreversible }),
          ...(options.why === undefined ? {} : { why: options.why }),
        },
      },
    },
  };
}

/** The catalog's word on the refund tool, which is what says how risky its call is. */
const refundCatalog = (tier: 'mutating' | 'dangerous') => ({
  models: [],
  tools: [
    {
      name: 'issue-refund',
      description: 'Issue refund',
      shortDescription: null,
      title: 'Issue refund',
      inputSchema: null,
      tier,
      defaultApproval: 'ask',
      source: 'host',
      plugin: null,
      skill: null,
      users: [],
    },
  ],
});

function servedApproval(
  options: Parameters<typeof refundApproval>[1] = {},
  resumes: unknown[] = [],
  calls = ['call-refund'],
  tier?: 'mutating' | 'dangerous',
) {
  const approvals = calls.map((callId) => refundApproval(callId, options));
  restore = bureau(
    {
      'bureau.contexts.get': () => CONTEXT,
      'bureau.reviews.list': () => ({ reviews: [] }),
      ...(tier === undefined ? {} : { 'bureau.agents.catalog': () => refundCatalog(tier) }),
    },
    (url, init) => {
      const body: { resume?: unknown } = JSON.parse(
        typeof init?.body === 'string' ? init.body : '{}',
      );
      if (url.includes('/agents/') && body.resume !== undefined) {
        resumes.push(body.resume);
        return runOf([])(url, init);
      }
      return runOf(
        approvals.flatMap((approval) => approval.frames),
        { type: 'interrupt', interrupts: approvals.map((approval) => approval.interrupt) },
      )(url, init);
    },
  ).restore;
  return resumes;
}

describe('Main.dc.html M2: contiguous steps share one group', () => {
  test('the route draws three calls as one group with the count, the time and a chevron, each step an icon, a sentence, the tool and a time', async () => {
    restore = bureau(
      { 'bureau.contexts.get': () => CONTEXT },
      runOf([
        ...callFrames('c1', 'lookup-order', { orderId: '4471' }),
        answerFrame('c1', { total: '$42.00' }),
        ...callFrames('c2', 'lookup-order', { orderId: '4472' }),
        answerFrame('c2', { total: '$7.50' }),
        ...callFrames('c3', 'lookup-order', { orderId: '4473' }),
        answerFrame('c3', { total: '$9.00' }),
      ]),
    ).restore;
    landAt('/chats/session-1');
    const { container } = mount();
    await send(container, 'Look them up');

    await waitFor(() =>
      expect(textOf(container.querySelector('.chat-tool-call-heading'))).toContain('3 steps'),
    );
    expect(container.querySelectorAll('.chat-tool-call-item')).toHaveLength(3);
    expect(container.querySelectorAll('.chat-tool-call-timeline')).toHaveLength(1);
    const timeline = container.querySelector('.chat-tool-call-timeline')!;
    expect(timeline.querySelector('.chat-tool-call-toggle svg')).not.toBeNull();
    const first = timeline.querySelector('.chat-tool-call-item')!;
    expect(first.querySelector('.chat-tool-call-status-icon svg')).not.toBeNull();
    // The sentence is the tool's name for a person with its key input, in the past tense.
    expect(textOf(first.querySelector('.chat-tool-call-label'))).toBe('Used Lookup order 4471');
    // The sentence names the tool: its connector slug is in the row but not drawn beside it.
    expect(textOf(first.querySelector('code.chat-tool-call-name.cinder-sr-only'))).toBe(
      'lookup-order',
    );
  });
});

describe('Main.dc.html M3: identical calls collapse', () => {
  test('twenty identical consecutive calls are one row with the tool times twenty, which opens to the calls', async () => {
    const frames = Array.from({ length: 20 }, (_, index) => [
      ...callFrames(`c${index}`, 'lookup-order', { orderId: '4471' }),
      answerFrame(`c${index}`, { total: '$42.00' }),
    ]).flat();
    restore = bureau({ 'bureau.contexts.get': () => CONTEXT }, runOf(frames)).restore;
    landAt('/chats/session-1');
    const { container } = mount();
    await send(container, 'Compare them');

    await waitFor(() =>
      expect(container.querySelectorAll('[data-cinder-tool-call-repeat="20"]')).toHaveLength(1),
    );
    const row = container.querySelector('[data-cinder-tool-call-repeat="20"]')!;
    expect(textOf(row.querySelector('code.chat-tool-call-name'))).toBe('lookup-order ×20');
    expect(container.querySelectorAll('.chat-tool-call-item')).toHaveLength(1);
    await fireEvent.click(row.querySelector('button.chat-tool-call-row')!);
    expect(container.querySelectorAll('.chat-tool-call-repeated-call')).toHaveLength(20);
  });
});

describe('Main.dc.html M6: the approval states its action', () => {
  test('the route’s approval has the action as its title, its facts and the input in view, a note, Deny then the primary, and the irreversible badge Chat is told', async () => {
    servedApproval({ irreversible: true });
    landAt('/chats/session-1');
    const { container } = mount();
    await send(container, 'Refund it');

    await waitFor(() =>
      expect(container.querySelector('[data-chat-approval-open]')).not.toBeNull(),
    );
    const card = container.querySelector<HTMLElement>('[data-chat-approval-open]')!;
    expect(textOf(card.querySelector('.cinder-approval-card__decision-title'))).toBe(
      'Refund order call-refund?',
    );
    expect(textOf(card.querySelector('.cinder-approval-card__irreversible'))).toBe(
      'Can’t be undone',
    );
    expect(
      card.querySelector('.cinder-approval-card__facts-line [data-cinder-countdown]'),
    ).toBeNull();
    const buttons = [...card.querySelectorAll('button')].map((button) => textOf(button));
    expect(buttons.indexOf('Add note')).toBeGreaterThanOrEqual(0);
    expect(buttons.indexOf('Deny')).toBeGreaterThan(buttons.indexOf('Add note'));
    // The host knows the action, so the primary is named for it.
    expect(buttons.indexOf('Refund $42.00')).toBeGreaterThan(buttons.indexOf('Deny'));
    expect(buttons).not.toContain('Approve');
    // The facts a person weighs it by: the tool, its target and the amount.
    const labels = [...card.querySelectorAll('.cinder-approval-card__fact dt')].map(textOf);
    expect(labels).toEqual(expect.arrayContaining(['Tool', 'Target', 'Amount']));
    expect(textOf(card.querySelector('.cinder-approval-card__facts'))).toContain('$42.00');
  });

  test('a refund that can be undone is named on its primary too, with its facts (COR-2978)', async () => {
    servedApproval({ irreversible: false });
    landAt('/chats/session-1');
    const { container } = mount();
    await send(container, 'Refund it');

    await waitFor(() =>
      expect(container.querySelector('[data-chat-approval-open]')).not.toBeNull(),
    );
    const card = container.querySelector<HTMLElement>('[data-chat-approval-open]')!;
    const buttons = [...card.querySelectorAll('button')].map((button) => textOf(button));
    expect(buttons).toContain('Refund $42.00');
    expect(buttons).not.toContain('Approve');
    expect(card.querySelector('.cinder-approval-card__irreversible')).toBeNull();
    const labels = [...card.querySelectorAll('.cinder-approval-card__fact dt')].map(textOf);
    expect(labels).toEqual(expect.arrayContaining(['Tool', 'Target', 'Amount']));
  });

  test('a dangerous tool says Dangerous on its card and in the deck, never that it can’t be undone, and still takes two presses', async () => {
    const resumes = servedApproval({}, [], ['call-refund'], 'dangerous');
    landAt('/chats/session-1');
    const { container, findByRole } = mount();
    await send(container, 'Refund it');

    await waitFor(() =>
      expect(textOf(container.querySelector('[data-chat-approval-open]'))).toContain('Dangerous'),
    );
    const card = container.querySelector<HTMLElement>('[data-chat-approval-open]')!;
    expect(textOf(card)).not.toContain('Can’t be undone');

    await fireEvent.click(await findByRole('button', { name: 'Review in deck' }));
    const deck = await findByRole('dialog', { name: 'Review tool approval' });
    expect(textOf(deck)).toContain('Dangerous');
    expect(textOf(deck)).not.toContain('can’t be undone');
    await fireEvent.click(await findByRole('button', { name: 'Back to approval controls' }));

    await fireEvent.click(await findByRole('button', { name: 'Refund $42.00' }));
    expect(resumes).toHaveLength(0);
    await fireEvent.click(await findByRole('button', { name: /^Press again to/ }));
    await waitFor(() => expect(resumes).toHaveLength(1));
  });

  test('an ordinary tool that asks is not called dangerous for the risk every approval carries', async () => {
    const resumes = servedApproval({}, [], ['call-refund'], 'mutating');
    landAt('/chats/session-1');
    const { container, findByRole } = mount();
    await send(container, 'Refund it');

    const primary = await findByRole('button', { name: 'Refund $42.00' });
    await waitFor(() =>
      expect(textOf(container.querySelector('[data-chat-approval-open]'))).not.toContain(
        'Dangerous',
      ),
    );
    await fireEvent.click(primary);
    await waitFor(() => expect(resumes).toHaveLength(1));
  });

  test('an action the host cannot name keeps plain Approve as its primary', async () => {
    servedApproval({ irreversible: false, arguments: { orderId: 'call-refund' } });
    landAt('/chats/session-1');
    const { container } = mount();
    await send(container, 'Refund it');

    await waitFor(() =>
      expect(container.querySelector('[data-chat-approval-open]')).not.toBeNull(),
    );
    const buttons = [...container.querySelectorAll('[data-chat-approval-open] button')].map(
      (button) => textOf(button),
    );
    expect(buttons).toContain('Approve');
    expect(buttons.some((label) => label.startsWith('Refund'))).toBe(false);
  });
});

describe('Main.dc.html M6: Review in deck', () => {
  test('a labelled action at the inline end of the card opens the deck, and its confirmation decides through the card', async () => {
    const resumes = servedApproval({ irreversible: false });
    landAt('/chats/session-1');
    const { container, findByRole } = mount();
    await send(container, 'Refund it');

    const deck = await findByRole('button', { name: 'Review in deck' });
    expect(deck.textContent?.trim()).toBe('Review in deck');
    expect(deck.hasAttribute('data-cinder-icon-only')).toBe(false);
    await fireEvent.click(deck);
    await waitFor(() =>
      expect(document.querySelector('[data-decision-action="accept"]')).not.toBeNull(),
    );
    await fireEvent.click(
      document.querySelector<HTMLButtonElement>('[data-decision-action="accept"]')!,
    );
    await fireEvent.click(await findByRole('button', { name: 'Confirm approval' }));

    await waitFor(() => expect(resumes).toHaveLength(1));
    expect(resumes[0]).toMatchObject([{ payload: { decision: 'approve' } }]);
  });
});

describe('Main.dc.html M7: a waiting approval holds the composer', () => {
  test('a draft’s Send reads Queue with the queue icon while the approval waits', async () => {
    servedApproval();
    landAt('/chats/session-1');
    const { container } = mount();
    await send(container, 'Refund it');
    await waitFor(() =>
      expect(container.querySelector('[data-chat-approval-open]')).not.toBeNull(),
    );

    const box = await loadedComposer(container);
    const sendButton = () => container.querySelector<HTMLButtonElement>('button[data-chat-send]')!;
    await replaceTextIn(box, 'and then email the customer');
    await waitFor(() => expect(sendButton().getAttribute('aria-label')).toMatch(/^Queue/));
    expect(sendButton().querySelector('svg')).not.toBeNull();
  });
});

describe('a call that waits on the person (the visible actionable row)', () => {
  test('is drawn with its Waiting for approval status, in a group nobody opened', async () => {
    servedApproval();
    landAt('/chats/session-1');
    const { container } = mount();
    await send(container, 'Refund it');

    await waitFor(() =>
      expect(textOf(container.querySelector('.chat-tool-call-status'))).toBe(
        'Waiting for approval',
      ),
    );
    const status = container.querySelector('.chat-tool-call-status')!;
    expect(status.closest('[hidden]')).toBeNull();
    expect(container.querySelector('.chat-tool-call-row')?.closest('[hidden]') ?? null).toBeNull();
  });
});

describe('Approvals.dc.html A1: an irreversible first press arms', () => {
  test('the first press of Approve arms Press again, and Escape puts it away without deciding', async () => {
    const resumes = servedApproval({ irreversible: true });
    landAt('/chats/session-1');
    const { container, findByRole, queryByRole } = mount();
    await send(container, 'Refund it');

    await fireEvent.click(await findByRole('button', { name: 'Refund $42.00' }));
    const armed = await findByRole('button', { name: /^Press again to/ });
    expect(armed.className).toMatch(/danger/);
    expect(textOf(container.querySelector('[data-chat-approval-open]'))).toContain(
      'Reverts in 3 seconds',
    );
    container
      .querySelector('[data-chat-approval-open]')!
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    await waitFor(() =>
      expect(queryByRole('button', { name: /^Press again to/ })?.outerHTML ?? null).toBeNull(),
    );
    expect(resumes).toEqual([]);
  });
});

describe('Approvals.dc.html A2: a reversible approval offers why', () => {
  test('the reason the host recorded is a disclosure, closed until chosen', async () => {
    servedApproval(
      { irreversible: false, why: 'The customer wrote that the parcel was damaged.' },
      [],
      ['call-refund'],
      'mutating',
    );
    landAt('/chats/session-1');
    const { container, findByRole } = mount();
    await send(container, 'Refund it');

    const why = await findDisclosure(container, /Why the agent wants to do this/);
    await waitFor(() =>
      expect(
        textOf(
          container.querySelector('[data-chat-approval-open] .cinder-approval-card__decision-risk'),
        ),
      ).toBe('Changes things'),
    );
    expect(isDisclosureOpen(why)).toBe(false);
    await fireEvent.click(why);
    expect(isDisclosureOpen(why)).toBe(true);
    expect(textOf(container.querySelector('[data-chat-approval-open]'))).toContain(
      'The customer wrote that the parcel was damaged.',
    );
  });
});

describe('Approvals.dc.html A3: several approvals wait as one group', () => {
  test('two approvals of one run are one "2 approvals waiting" group, each with its actions', async () => {
    servedApproval({ irreversible: true }, [], ['call-1', 'call-2']);
    landAt('/chats/session-1');
    const { container } = mount();
    await send(container, 'Refund both');

    await waitFor(() => expect(container.querySelector('.cinder-approval-group')).not.toBeNull());
    const group = container.querySelector('.cinder-approval-group')!;
    expect(textOf(group.querySelector('h3, [role="heading"]'))).toBe('2 approvals waiting');
    const cards = group.querySelectorAll('.cinder-approval-card');
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      const labels = [...card.querySelectorAll('button')].map((button) => textOf(button));
      expect(labels).toContain('Deny');
      expect(labels).toContain('Refund $42.00');
      expect(card.querySelector('.cinder-approval-card__irreversible')).not.toBeNull();
    }
  });
});

describe('Approvals.dc.html A4 and A6: a decision stays as a receipt', () => {
  test('A4: approved here, the receipt says by whom and when and stays when the run resumes', async () => {
    servedApproval();
    landAt('/chats/session-1');
    const { container, findByRole } = mount();
    await send(container, 'Refund it');

    await fireEvent.click(await findByRole('button', { name: 'Refund $42.00' }));
    await waitFor(() =>
      expect(
        container.querySelector('.cinder-approval-card[data-cinder-state="approved"]'),
      ).not.toBeNull(),
    );
    const receipt = container.querySelector('.cinder-approval-card[data-cinder-state="approved"]')!;
    expect(textOf(receipt)).toMatch(/Approved by you, \d{1,2}:\d{2} [AP]M/);
    expect(receipt.querySelector('[data-cinder-tone="success"]')).not.toBeNull();
  });

  test('A6: denied here with a note, the receipt keeps the reason', async () => {
    servedApproval();
    landAt('/chats/session-1');
    const { container, findByRole, findByLabelText } = mount();
    await send(container, 'Refund it');

    await fireEvent.click(await findByRole('button', { name: 'Add note' }));
    await fireEvent.input(await findByLabelText(/^Note/), {
      target: { value: 'Check the carrier’s claim first.' },
    });
    await fireEvent.click(await findByRole('button', { name: 'Deny' }));
    await waitFor(() =>
      expect(
        container.querySelector('.cinder-approval-card[data-cinder-state="denied"]'),
      ).not.toBeNull(),
    );
    const receipt = container.querySelector('.cinder-approval-card[data-cinder-state="denied"]')!;
    expect(textOf(receipt)).toMatch(/Denied by you/);
    expect(textOf(receipt)).toContain('Check the carrier’s claim first.');
    // The receipt says the decision, so the denied step's group stays closed (COR-2978 R9).
    const step = container.querySelector('[data-cinder-tool-call-status="denied"]');
    expect(step).not.toBeNull();
    expect(
      step
        ?.closest('.chat-tool-call-timeline')
        ?.querySelector('.chat-tool-call-toggle')
        ?.getAttribute('aria-expanded'),
    ).toBe('false');
  });
});

describe('Approvals.dc.html A7: an expired approval is a dashed neutral row', () => {
  test('says it expired before a decision, offers Ask again and no Deny or Approve, and the step no longer says waiting', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-11T00:00:00.000Z'));
    servedApproval({ expiresAt: '2026-11-11T00:00:01.000Z' });
    landAt('/chats/session-1');
    const { container } = mount();
    await send(container, 'Refund it');
    await until(() => expect(container.querySelector('[data-chat-approval-open]')).not.toBeNull());

    jest.advanceTimersByTime(1_500);
    await settle();
    await until(() =>
      expect(
        container.querySelector('.cinder-approval-card')?.getAttribute('data-cinder-state'),
      ).toBe('expired'),
    );
    const card = container.querySelector('.cinder-approval-card')!;
    expect(textOf(card)).toContain('Expired before a decision');
    expect(textOf(card)).toContain('Ask again');
    const labels = [...card.querySelectorAll('button')].map((button) => textOf(button));
    expect(labels).not.toContain('Deny');
    expect(labels).not.toContain('Approve');
    expect(
      container.querySelector('.chat-tool-call-item')?.getAttribute('data-cinder-tool-call-status'),
    ).toBe('expired');
  });
});

describe('RunStates.dc.html R1: the running step', () => {
  test('is a spinner, a present-tense title ending in an ellipsis, Step N of M and the time it has run', async () => {
    restore = bureau({ 'bureau.contexts.get': () => CONTEXT }, (url, init) => {
      if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages: [] });
      if (url.includes('/threads/')) {
        return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      if (!url.includes('/agents/')) return undefined;
      const input: { runId: string } = JSON.parse(
        typeof init?.body === 'string' ? init.body : '{}',
      );
      const frames = [
        { type: 'RUN_STARTED', threadId: 'session-1', runId: input.runId },
        ...callFrames('c1', 'lookup-order', { orderId: '4471' }),
        answerFrame('c1', { total: '$42.00' }),
        ...callFrames('c2', 'lookup-order', { orderId: '4472' }),
      ];
      return new Response(
        new ReadableStream({
          start(controller) {
            for (const frame of frames) {
              controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`));
            }
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    }).restore;
    landAt('/chats/session-1');
    const { container } = mount();
    await send(container, 'Look them up');

    await waitFor(() =>
      expect(
        textOf(container.querySelector('.chat-tool-call-heading .chat-tool-call-running')),
      ).toBe('Using Lookup order 4472…'),
    );
    const header = container.querySelector('.chat-tool-call-heading')!;
    expect(header.querySelector('.chat-tool-call-spinner')).not.toBeNull();
    expect(textOf(header.querySelector('[data-step-position]'))).toBe('Step 2 of 2');
  });
});

describe('RunStates.dc.html R7: a failed step', () => {
  test('is counted in the header, opens on its danger summary and diagnostic, and offers Copy error', async () => {
    const call = (id: string, name: string, args: string) => ({
      id: `assistant-${id}`,
      role: 'assistant',
      toolCalls: [{ id, type: 'function', function: { name, arguments: args } }],
    });
    restore = bureau({ 'bureau.contexts.get': () => CONTEXT }, (url) => {
      if (url.endsWith('/messages')) {
        return Response.json({
          threadId: 'session-1',
          messages: [
            { id: 'user-1', role: 'user', content: 'Email them' },
            call('c1', 'lookup-order', '{"orderId":"4471"}'),
            { id: 'tool-c1', role: 'tool', toolCallId: 'c1', content: '{"total":"$42.00"}' },
            call('c2', 'send-email', '{"to":"maya@example.com"}'),
            {
              id: 'tool-c2',
              role: 'tool',
              toolCallId: 'c2',
              content: 'No reply from mail.example.com after 10s',
              error: 'No reply from mail.example.com after 10s',
              metadata: {
                'conversationalist:toolResult': {
                  outcome: 'error',
                  content: 'No reply from mail.example.com after 10s',
                  error: {
                    message: 'No reply from mail.example.com after 10s',
                    code: 'smtp-timeout',
                    category: 'timeout',
                    retryable: true,
                    details: { attempts: 3 },
                  },
                },
              },
            },
            { id: 'assistant-done', role: 'assistant', content: 'The email did not go out.' },
          ],
        });
      }
      if (url.includes('/threads/')) {
        return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      return undefined;
    }).restore;
    landAt('/chats/session-1');
    const { container } = mount();

    await waitFor(() => expect(container.querySelector('.chat-tool-call-failure')).not.toBeNull());
    const timeline = container.querySelector('.chat-tool-call-timeline')!;
    expect(textOf(timeline.querySelector('.chat-tool-call-summary'))).toContain('1 failed');
    expect(textOf(timeline.querySelector('.chat-tool-call-failure-summary'))).toContain(
      'No reply from mail.example.com after 10s',
    );
    // What the tool reported beyond its message is the wrapping diagnostic.
    expect(timeline.querySelector('.chat-tool-call-diagnostic')?.textContent).toContain('attempts');
    expect(
      [...timeline.querySelectorAll('.chat-tool-call-failure button')].map(
        (button) => button.getAttribute('aria-label') ?? textOf(button),
      ),
    ).toContain('Copy error');
  });
});

describe('a shared reader of a chat (host-only actions stay gated)', () => {
  test('sees the steps of the turn and no approval card, decided or waiting, and no Ask again', async () => {
    restore = bureau(
      { 'bureau.contexts.get': () => CONTEXT, 'bureau.reviews.list': () => ({ reviews: [] }) },
      (url) => {
        if (url.endsWith('/shared-messages')) {
          return Response.json({
            threadId: 'session-1',
            messages: [
              { id: 'user-1', role: 'user', content: 'Refund it' },
              {
                id: 'assistant-1',
                role: 'assistant',
                toolCalls: [
                  {
                    id: 'call-refund',
                    type: 'function',
                    function: { name: 'issue-refund', arguments: '{"cents":4200}' },
                  },
                ],
              },
              {
                id: 'tool-1',
                role: 'tool',
                toolCallId: 'call-refund',
                content: 'Refunded.',
                metadata: {
                  approvalDecision: {
                    decision: 'approve',
                    decidedBy: 'anonymous:local',
                    decidedAt: '2026-11-02T16:46:00.000Z',
                  },
                },
              },
              { id: 'assistant-2', role: 'assistant', content: 'Refunded the order.' },
            ],
          });
        }
        return undefined;
      },
    ).restore;
    landAt('/chats/session-1');
    const { container, findByText } = render(QueryPage, {
      props: {
        page: ChatConversation,
        pageProps: {
          sessionId: 'session-1',
          title: 'Plan the week',
          agentName: 'assistant',
          readOnly: true,
        },
      },
    } as never);

    expect(await findByText('Refunded the order.')).not.toBeNull();
    expect(container.querySelector('.chat-tool-call-item')).not.toBeNull();
    expect(container.querySelector('.cinder-approval-card')).toBeNull();
    expect(container.querySelector('button')?.textContent).not.toBe('Ask again');
  });
});

describe('a plugin’s result panel under its call', () => {
  test('keeps the group open on a call that links to its answer, so the link is in view', async () => {
    restore = bureau({ 'bureau.contexts.get': () => CONTEXT }, (url) => {
      if (url.endsWith('/messages')) {
        return Response.json({
          threadId: 'session-1',
          messages: [
            { id: 'user-1', role: 'user', content: 'Write a briefing' },
            {
              id: 'assistant-1',
              role: 'assistant',
              toolCalls: [
                {
                  id: 'c1',
                  type: 'function',
                  function: {
                    name: 'bureau__workflows-create',
                    arguments: '{"name":"Morning briefing"}',
                  },
                },
              ],
            },
            {
              id: 'tool-c1',
              role: 'tool',
              toolCallId: 'c1',
              content: '{"status":"ok","id":"morning-briefing"}',
              metadata: {
                'conversationalist:toolResult': {
                  outcome: 'success',
                  content: { status: 'ok', id: 'morning-briefing' },
                },
              },
            },
            { id: 'assistant-2', role: 'assistant', content: 'Written.' },
          ],
        });
      }
      if (url.includes('/threads/')) {
        return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      return undefined;
    }).restore;
    landAt('/chats/session-1');
    const { container } = mount();

    await waitFor(() =>
      expect(container.querySelector('a.chat-tool-call-result-link')).not.toBeNull(),
    );
    const link = container.querySelector('a.chat-tool-call-result-link')!;
    // The list the link is in is drawn: no ancestor of the link is hidden.
    expect(link.closest('[hidden]')).toBeNull();
    expect(link.getAttribute('href')).toBe('/workflows/morning-briefing');
  });
});

describe('PhoneRun.dc.html P1: the phone run', () => {
  test('keeps the approval’s actions and the composer’s Send at 44 px targets', async () => {
    servedApproval({ irreversible: true });
    landAt('/chats/session-1');
    const { container } = mount();
    await send(container, 'Refund it');

    await waitFor(() =>
      expect(container.querySelector('[data-chat-approval-open]')).not.toBeNull(),
    );
    const card = container.querySelector<HTMLElement>('[data-chat-approval-open]')!;
    for (const button of card.querySelectorAll<HTMLElement>('button[data-cinder-hit-target]')) {
      expect(button.getAttribute('data-cinder-hit-target')).toBe('44');
    }
    const targets = [...card.querySelectorAll('button')]
      .filter((button) => ['Deny', 'Refund $42.00'].includes(textOf(button)))
      .map((button) => button.getAttribute('data-cinder-hit-target'));
    expect(targets).toEqual(['44', '44']);
    expect(
      container.querySelector('button[data-chat-send]')?.getAttribute('data-cinder-hit-target'),
    ).toBe('44');
  });
});
