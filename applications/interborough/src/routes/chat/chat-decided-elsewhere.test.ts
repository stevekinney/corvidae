/**
 * An approval decided on another page while its chat is open (COR-2016, design rows 18i, 18j and,
 * for the denied note, 18f and 18g): the open chat updates in place. The approval's row collapses to
 * who decided, where and when, with no Deny or Approve left; the rail row says the same in its own
 * words; and a polite live region announces it once. A decision made in this chat is not "elsewhere".
 */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, jest, test } from 'bun:test';

import { taskFixture, toolApprovalFixture } from '~/src/lib/bureau-fixtures.test-support.ts';
import { settle, until } from '~/src/lib/fake-timers.test-support.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import { bureau, CONTEXT, landAt } from '~/src/lib/route-component.test-support.ts';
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

const APPROVAL = {
  id: 'approval:native-1:call-refund',
  reason: 'tool-approval',
  toolCallId: 'call-refund',
  message: 'Refund order 4471 for $42.00?',
  metadata: { '@lostgradient/bureau': { kind: 'tool-approval', round: 0 } },
};

/** What the Bureau streams to a page that attaches to a run parked on the refund's approval. */
const PARKED = [
  { type: 'RUN_STARTED', threadId: 'session-1', runId: 'native-1' },
  {
    type: 'MESSAGES_SNAPSHOT',
    messages: [{ id: 'user-1', role: 'user', content: 'Please refund order 4471.' }],
  },
  { type: 'TOOL_CALL_START', toolCallId: 'call-refund', toolCallName: 'issue-refund' },
  { type: 'TOOL_CALL_ARGS', toolCallId: 'call-refund', delta: '{"orderId":4471,"cents":4200}' },
  { type: 'TOOL_CALL_END', toolCallId: 'call-refund' },
  {
    type: 'TOOL_CALL_RESULT',
    messageId: 'result-1',
    toolCallId: 'call-refund',
    content: 'requires approval',
    role: 'tool',
  },
  {
    type: 'RUN_FINISHED',
    threadId: 'session-1',
    runId: 'native-1',
    outcome: { type: 'interrupt', interrupts: [APPROVAL] },
  },
];

/** The thread once the refund is decided: the Bureau replaced the waiting row with the outcome. */
function decidedThread(decision: Record<string, unknown>, content: unknown) {
  return [
    { id: 'user-1', role: 'user', content: 'Please refund order 4471.' },
    {
      id: 'assistant-1',
      role: 'assistant',
      toolCalls: [
        {
          id: 'call-refund',
          type: 'function',
          function: { name: 'issue-refund', arguments: '{"orderId":4471,"cents":4200}' },
        },
      ],
    },
    {
      // Durable Bureau histories name a tool result with its run, step and provider call. The
      // receipt derives its Reviews identity from that persisted row on a later route mount.
      id: 'native-1:step:0:result:call-refund',
      role: 'tool',
      toolCallId: 'call-refund',
      content: JSON.stringify(content),
      metadata: { approvalDecision: decision },
    },
  ];
}

const APPROVED = {
  decision: 'approve',
  decidedBy: 'anonymous:local',
  decidedAt: '2026-11-02T16:46:00.000Z',
  asked: 'Refund order 4471 for $42.00',
};

function serve(
  thread: () => readonly unknown[] | undefined,
  review: Partial<ReturnType<typeof toolApprovalFixture>> = {},
) {
  const served = bureau(
    {
      'bureau.contexts.get': () => CONTEXT,
      'bureau.reviews.list': () => ({
        reviews:
          thread() === undefined
            ? [
                toolApprovalFixture({
                  sessionId: 'session-1',
                  approval: { ...toolApprovalFixture().approval, callId: 'call-refund' },
                  ...review,
                }),
              ]
            : [],
      }),
    },
    (url) => {
      const decided = thread();
      if (url.endsWith('/messages')) {
        return Response.json({ threadId: 'session-1', messages: decided ?? [] });
      }
      if (url.includes('/threads/')) {
        return decided === undefined
          ? sse(PARKED)
          : sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      return undefined;
    },
  );
  restore = served.restore;
  return served;
}

const mount = () =>
  render(QueryPage, {
    props: {
      page: ChatConversation,
      pageProps: { sessionId: 'session-1', title: 'Refund', agentName: 'assistant' },
    },
  } as never);

/** Opens the chat on the waiting approval, then lets the poll that finds it decided run. */
async function decidedAway(thread: readonly unknown[]) {
  let decided: readonly unknown[] | undefined;
  serve(() => decided);
  landAt('/chats/session-1');
  jest.useFakeTimers();
  const view = mount();
  await until(() =>
    expect(view.container.querySelector('[data-chat-approval-open]')).not.toBeNull(),
  );
  decided = thread;
  jest.advanceTimersByTime(3_000);
  await settle(20);
  return view;
}

describe('an approval decided on another page', () => {
  test('collapses to who decided, where and when, with no Deny or Approve, and says so once', async () => {
    const { container, queryByRole, getByTestId } = await decidedAway(
      decidedThread(APPROVED, { refunded: 4200 }),
    );

    await until(() => expect(container.querySelector('[data-chat-approval-open]')).toBeNull());
    const row = container.querySelector('.cinder-approval-card--decision');
    // The receipt names the action that was approved, in the words its primary had (COR-2978).
    expect(row?.querySelector('h4')?.textContent).toContain('Refund $42.00, order 4471');
    expect(
      row?.querySelector('.cinder-approval-card__settled-note')?.textContent?.replace(/\s+/g, ' '),
    ).toMatch(/^\s*Approved by you in Reviews, 4:46 PM\s*$/);
    expect(queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(queryByRole('button', { name: 'Approve' })).toBeNull();
    // The timeline's step is the call the receipt is for, settled with it.
    expect(container.querySelector('.chat-tool-call-item')).not.toBeNull();
    const live = getByTestId('chat-decision-announcement');
    expect(live.getAttribute('role')).toBe('status');
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent?.trim()).toBe('Approved in Reviews. Refund order 4471 for $42.00.');
  });

  test('Approvals.dc.html A5: the receipt names where it was decided, and Reviews is a link to that review', async () => {
    const { container } = await decidedAway(
      decidedThread({ ...APPROVED, decisionSurface: 'reviews' }, { refunded: 4200 }),
    );

    await until(() => expect(container.querySelector('[data-chat-approval-open]')).toBeNull());
    const receipt = container.querySelector('.cinder-approval-card--decision')!;
    expect(
      receipt
        .querySelector('.cinder-approval-card__settled-note')
        ?.textContent?.replace(/\s+/g, ' '),
    ).toMatch(/Approved by you in Reviews, \d{1,2}:\d{2} [AP]M/);
    const link = receipt.querySelector<HTMLAnchorElement>('a[href]');
    expect(link?.textContent?.trim()).toBe('Reviews');
    expect(link?.getAttribute('href')).toContain('/reviews?tab=done&review=');
  });

  test('says a refusal the same way, with the note the agent was given as the reason', async () => {
    const { container, getByTestId } = await decidedAway(
      decidedThread(
        {
          ...APPROVED,
          decision: 'deny',
          reason: 'Check the carrier’s claim first.',
        },
        'Tool call denied: Check the carrier’s claim first.',
      ),
    );

    await until(() => expect(getByTestId('chat-decision-announcement').textContent).not.toBe(''));
    expect(getByTestId('chat-decision-announcement').textContent?.trim()).toBe(
      'Denied in Reviews. Refund order 4471 for $42.00.',
    );
    const row = container.querySelector('.cinder-approval-card--decision');
    expect(row?.textContent).toContain('Denied by you in Reviews');
    // The reason is quoted once, in the body, not behind Details.
    expect(row?.querySelector('.cinder-approval-card__decision-quote')?.textContent).toContain(
      'Check the carrier’s claim first.',
    );
    const result = row?.querySelector<HTMLElement>('.cinder-approval-card__result');
    expect(result?.textContent).toContain(
      'No refund issued because approval stopped this call before execution.',
    );
    expect(result?.closest('[hidden]')).toBeNull();
  });

  for (const [whose, caller, field, noteWithheld, denied] of [
    [
      'a remote agent’s task, whose agent isn’t given it',
      { task: true },
      'Saved with your decision. The agent continues either way and isn’t given your note.',
      { noteWithheld: true },
      'The agent wasn’t given this note.',
    ],
    [
      'the person’s own chat, whose agent reads it',
      undefined,
      'Saved with your decision. If you deny, the agent reads it as the reason.',
      {},
      'Sent to the agent as the reason.',
    ],
  ] as const) {
    test(`says where the note goes on an approval of ${whose}`, async () => {
      let decided: readonly unknown[] | undefined;
      serve(() => decided, caller === undefined ? {} : { caller });
      landAt('/chats/session-1');
      jest.useFakeTimers();
      const { container, getByRole } = mount();
      await until(() =>
        expect(container.querySelector('[data-chat-approval-open]')).not.toBeNull(),
      );
      await fireEvent.click(getByRole('button', { name: 'Add note' }));
      const text = () =>
        container.querySelector('.cinder-approval-card')?.textContent?.replaceAll(/\s+/g, ' ');
      await until(() => expect(text()).toContain(field));

      decided = decidedThread(
        { ...APPROVED, decision: 'deny', reason: 'Wrong order.', ...noteWithheld },
        'Tool call denied.',
      );
      jest.advanceTimersByTime(3_000);
      await settle(20);
      await until(() => expect(container.querySelector('[data-chat-approval-open]')).toBeNull());
      expect(text()).toContain(denied);
    });
  }

  test('a chat opened after a refusal draws the denied step’s group closed (COR-2978 R9)', async () => {
    // The thread of the design capture `denied approval and note` (chat-page.spec.ts): the order
    // was looked up and its refund refused in one turn.
    const note = 'Check the carrier’s claim first.';
    const stamped = (time: string) => ({
      'conversationalist:createdAt': `2026-11-02T16:${time}.000Z`,
    });
    const call = (id: string, name: string, args: string) => ({
      id,
      type: 'function',
      function: { name, arguments: args },
    });
    serve(() => [
      { id: 'user-1', role: 'user', content: 'Refund order 4398.', metadata: stamped('38:00') },
      {
        id: 'assistant-1',
        role: 'assistant',
        content: '',
        metadata: stamped('39:59'),
        toolCalls: [
          call('call-lookup', 'lookup-order', '{"orderId":4398}'),
          call('call-refund', 'issue-refund', '{"orderId":4398,"amount":"$27.25"}'),
        ],
      },
      {
        id: 'result-lookup',
        role: 'tool',
        toolCallId: 'call-lookup',
        content: '{"amount":"$27.25"}',
        metadata: stamped('39:59'),
      },
      {
        id: 'result-refund',
        role: 'tool',
        toolCallId: 'call-refund',
        content: `Tool call denied: ${note}`,
        error: `Tool call denied: ${note}`,
        metadata: {
          ...stamped('40:00'),
          approvalDecision: { ...APPROVED, decision: 'deny', reason: note },
        },
      },
      { id: 'reply-1', role: 'assistant', content: 'You denied this refund.' },
    ]);
    landAt('/chats/session-1');
    const { container } = mount();
    const step = () => container.querySelector('[data-cinder-tool-call-status="denied"]');
    await waitFor(() => expect(step()).not.toBeNull());

    const toggle = step()
      ?.closest('.chat-tool-call-timeline')
      ?.querySelector('.chat-tool-call-toggle');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
  });

  test('is still one receipt, with Reviews a link, when the page mounts again on a phone (CI run 44323536625)', async () => {
    // A phone width stacks the chat list and the open chat, so the chat page mounts again and its
    // memory of what it watched is gone: the receipt is read from the decision the Bureau recorded,
    // with where it was made, as a Reviews decision always records it (COR-2292).
    const thread = decidedThread({ ...APPROVED, decisionSurface: 'reviews' }, { refunded: 4200 });
    const first = await decidedAway(thread);
    await until(() =>
      expect(first.container.querySelectorAll('.cinder-approval-card--decision')).toHaveLength(1),
    );
    first.unmount();

    const narrow = mount();
    await settle(20);
    await until(() =>
      expect(narrow.container.querySelectorAll('.cinder-approval-card--decision')).toHaveLength(1),
    );
    const card = narrow.container.querySelector('.cinder-approval-card--decision');
    expect(
      card
        ?.querySelector('.cinder-approval-card__settled-note')
        ?.textContent?.replace(/\s+/g, ' ')
        .trim(),
    ).toBe('Approved by you in Reviews, 4:46 PM');
    expect(card?.querySelector('a[href]')?.getAttribute('href')).toContain(
      `/reviews?tab=done&review=${encodeURIComponent('bureau:approval:native-1:call-refund')}`,
    );
    expect(narrow.container.querySelector('[data-chat-approval-open]')).toBeNull();
  });

  test('announces nothing when the thread carries no record that a person decided it', async () => {
    const { container, getByTestId } = await decidedAway(
      decidedThread({}, { refunded: 4200 }).map((row) =>
        row.role === 'tool' ? { ...row, metadata: {} } : row,
      ),
    );

    await until(() => expect(container.querySelector('[data-chat-approval-open]')).toBeNull());
    expect(getByTestId('chat-decision-announcement').textContent?.trim()).toBe('');
    expect(container.querySelector('.cinder-approval-card--decision')).toBeNull();
  });
});

describe('the run a decision on another page continues the chat with (design row 18j)', () => {
  test('is joined once it starts: Running, Stop in Send’s place, and a message sent now waits for the run', async () => {
    const thread = decidedThread(APPROVED, { refunded: 4200 });
    let decided = false;
    let continued = false;
    let continuation: ReadableStreamDefaultController<Uint8Array> | undefined;
    const served = bureau(
      {
        // The chat waits on the approval, and is running once the continuation has started.
        'bureau.contexts.get': () => ({
          ...CONTEXT,
          activity: continued ? 'running' : 'awaiting-input',
        }),
        'bureau.reviews.list': () => ({
          reviews: decided
            ? []
            : [
                toolApprovalFixture({
                  sessionId: 'session-1',
                  approval: { ...toolApprovalFixture().approval, callId: 'call-refund' },
                }),
              ],
        }),
        // The decided run, and the run Reviews started to continue the chat once it has.
        'bureau.tasks.list': () => ({
          tasks: continued ? [taskFixture({ id: 'run-2', status: 'working' })] : [],
          nextPageToken: null,
        }),
      },
      (url) => {
        if (url.endsWith('/messages')) {
          return Response.json({ threadId: 'session-1', messages: decided ? thread : [] });
        }
        if (!url.includes('/threads/')) return undefined;
        if (!decided) return sse(PARKED);
        if (!continued) return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
        // The continuation is going: its stream opens with the thread and stays open.
        return new Response(
          new ReadableStream({
            start(controller) {
              continuation = controller;
              for (const frame of [
                { type: 'RUN_STARTED', threadId: 'session-1', runId: 'run-2' },
                { type: 'MESSAGES_SNAPSHOT', messages: thread },
              ]) {
                controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`));
              }
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    );
    restore = served.restore;
    landAt('/chats/session-1');
    jest.useFakeTimers();
    const { container, getByTestId } = mount();
    await until(() => expect(container.querySelector('[data-chat-approval-open]')).not.toBeNull());

    // Reviews decides it, and the read the decision causes comes before the continuation starts.
    decided = true;
    jest.advanceTimersByTime(3_000);
    await settle(20);
    await until(() => expect(container.querySelector('[data-chat-approval-open]')).toBeNull());
    expect(container.querySelector('button[aria-label="Stop generating"]')).toBeNull();

    // The continuation starts: the next read of the chat's runs finds it, and the page joins it.
    continued = true;
    jest.advanceTimersByTime(3_000);
    await settle(20);

    await until(() =>
      expect(container.querySelector('button[aria-label="Stop generating"]')).not.toBeNull(),
    );
    expect(container.querySelector('button[aria-label="Send message"]')).toBeNull();
    // The chat is read again on joining, so its title reads Running, not what it read while it
    // waited on the approval.
    // The status beside the title is a Badge (COR-2438).
    const status = () =>
      container
        .querySelector('[data-testid="chat-header"] .cinder-page-header__status .cinder-badge')
        ?.textContent?.trim();
    await until(() => expect(status()).toBe('Running'));
    await until(() =>
      expect(container.querySelector('.chat-input-status')?.textContent?.trim()).toBe(
        'A message sent now waits until this run finishes.',
      ),
    );
    // The decision is still said once, and its row stays collapsed.
    expect(getByTestId('chat-decision-announcement').textContent?.trim()).toBe(
      'Approved in Reviews. Refund order 4471 for $42.00.',
    );
    expect(container.querySelector('.cinder-approval-card__settled-note')?.textContent).toContain(
      'Approved by you in Reviews',
    );
    // While the continuation goes, the step reads as approved and resuming: the run goes on.
    const railRow = () => container.querySelector('.chat-tool-call-item');
    expect(railRow()?.getAttribute('data-cinder-tool-call-status')).toBe('approved');
    expect(railRow()?.textContent).toContain('Approved, resuming');
    // It turns, on its row and on its group's header line, with how long it has run (COR-2978).
    await until(() =>
      expect(container.querySelector('.chat-tool-call-row-spinner') === null).toBe(false),
    );
    expect(
      container.querySelector('.chat-tool-call-summary .chat-tool-call-spinner'),
    ).not.toBeNull();
    expect(container.querySelector('.chat-tool-call-summary [data-elapsed]')).not.toBeNull();

    // The continuation stops. The decision is no longer running, even though the chat as last read
    // still says a run is going: "running…" belongs to the run the decision continued, not the page.
    continuation?.enqueue(
      new TextEncoder().encode(
        `data: ${JSON.stringify({ type: 'RUN_FINISHED', threadId: 'session-1', runId: 'run-2' })}\n\n`,
      ),
    );
    continuation?.close();
    await settle(20);
    await until(() =>
      expect(railRow()?.getAttribute('data-cinder-tool-call-status')).toBe('succeeded'),
    );
    expect(railRow()?.textContent).not.toContain('resuming');
  });
});

describe('a continuation that stops before the chat could join it (design row 18j)', () => {
  const REPLY = { id: 'assistant-2', role: 'assistant', content: 'Refund issued for order 4471.' };
  const SECOND_APPROVAL = {
    id: 'approval:run-2:call-second',
    reason: 'tool-approval',
    toolCallId: 'call-second',
    message: 'Email the customer about order 4471?',
    metadata: { '@lostgradient/bureau': { kind: 'tool-approval', round: 0 } },
  };
  /** The thread after the continuation: the agent's reply, then a second call that wants approval. */
  const SECOND_CALL = {
    id: 'assistant-3',
    role: 'assistant',
    toolCalls: [
      {
        id: 'call-second',
        type: 'function',
        function: { name: 'send-email', arguments: '{"orderId":4471}' },
      },
    ],
  };

  /**
   * The chat open on the refund's approval, which Reviews decides; the read the decision causes
   * comes before the continuation starts, and then the continuation runs to `ending` before the
   * next read of the chat's runs.
   */
  async function continuedAndStopped(ending: 'finished' | 'parked') {
    const thread = decidedThread(APPROVED, { refunded: 4200 });
    let decided = false;
    let ran = false;
    const served = bureau(
      {
        'bureau.contexts.get': () => ({
          ...CONTEXT,
          activity: ran && ending === 'parked' ? 'awaiting-input' : 'idle',
        }),
        'bureau.reviews.list': () => ({
          reviews: !decided
            ? [
                toolApprovalFixture({
                  sessionId: 'session-1',
                  approval: { ...toolApprovalFixture().approval, callId: 'call-refund' },
                }),
              ]
            : ran && ending === 'parked'
              ? [
                  toolApprovalFixture({
                    id: 'approval:run-2:call-second',
                    runId: 'run-2',
                    sessionId: 'session-1',
                    approval: { ...toolApprovalFixture().approval, callId: 'call-second' },
                  }),
                ]
              : [],
        }),
        // The decided run (run-1) is read as it ended; the continuation (run-2) is created after it
        // and is not going when the chat reads the chat's runs.
        'bureau.tasks.list': () => ({
          tasks: [
            ...(ran
              ? [
                  taskFixture({
                    id: 'run-2',
                    status: ending === 'parked' ? 'input-required' : 'completed',
                    createdAt: '2026-10-19T08:05:00.000Z',
                    updatedAt: '2026-10-19T08:06:00.000Z',
                  }),
                ]
              : []),
            ...(decided ? [taskFixture({ id: 'run-1', status: 'completed' })] : []),
          ],
          nextPageToken: null,
        }),
      },
      (url) => {
        if (url.endsWith('/messages')) {
          return Response.json({
            threadId: 'session-1',
            messages: !decided
              ? []
              : !ran
                ? thread
                : ending === 'finished'
                  ? [...thread, REPLY]
                  : [...thread, REPLY, SECOND_CALL],
          });
        }
        if (!url.includes('/threads/')) return undefined;
        if (!decided) return sse(PARKED);
        if (ran && ending === 'parked') {
          return sse([
            { type: 'RUN_STARTED', threadId: 'session-1', runId: 'run-2' },
            { type: 'MESSAGES_SNAPSHOT', messages: [...thread, REPLY] },
            { type: 'TOOL_CALL_START', toolCallId: 'call-second', toolCallName: 'send-email' },
            { type: 'TOOL_CALL_ARGS', toolCallId: 'call-second', delta: '{"orderId":4471}' },
            { type: 'TOOL_CALL_END', toolCallId: 'call-second' },
            {
              type: 'TOOL_CALL_RESULT',
              messageId: 'result-2',
              toolCallId: 'call-second',
              content: 'requires approval',
              role: 'tool',
            },
            {
              type: 'RUN_FINISHED',
              threadId: 'session-1',
              runId: 'run-2',
              outcome: { type: 'interrupt', interrupts: [SECOND_APPROVAL] },
            },
          ]);
        }
        return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      },
    );
    restore = served.restore;
    landAt('/chats/session-1');
    jest.useFakeTimers();
    const view = mount();
    await until(() =>
      expect(view.container.querySelector('[data-chat-approval-open]')).not.toBeNull(),
    );

    decided = true;
    jest.advanceTimersByTime(3_000);
    await settle(20);
    await until(() => expect(view.container.querySelector('[data-chat-approval-open]')).toBeNull());
    const railRow = () => view.container.querySelector('.chat-tool-call-item');
    expect(railRow()?.textContent).toContain('Approved, resuming');

    // The continuation ran and stopped between two reads of the chat's runs.
    ran = true;
    jest.advanceTimersByTime(3_000);
    await settle(20);
    return { ...view, railRow };
  }

  test('that finished is read into the chat: its reply shows and the call stops reading as running', async () => {
    const { container, railRow } = await continuedAndStopped('finished');

    await until(() => expect(container.textContent).toContain('Refund issued for order 4471.'));
    await until(() =>
      expect(railRow()?.getAttribute('data-cinder-tool-call-status')).toBe('succeeded'),
    );
    expect(railRow()?.textContent).not.toContain('resuming');
    // The chat never joined a run, so Send keeps its place.
    expect(container.querySelector('button[aria-label="Stop generating"]')).toBeNull();
  });

  test('that parked on another approval shows that approval and the earlier call is no longer running', async () => {
    const { container, railRow } = await continuedAndStopped('parked');

    await until(() => expect(container.textContent).toContain('Refund issued for order 4471.'));
    await until(() => expect(container.querySelector('[data-chat-approval-open]')).not.toBeNull());
    expect(container.textContent).toContain('Email the customer about order 4471?');
    expect(railRow()?.textContent).not.toContain('resuming');
  });
});
