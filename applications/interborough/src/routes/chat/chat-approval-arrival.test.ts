/**
 * Opening a chat that is waiting on an approval (COR-2016, design row 16m): the approval's row
 * scrolls into view and takes focus, and nothing is answered. An approval that arrives while the
 * person is in the conversation never takes their focus.
 */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import { quietFor } from '@lostgradient/testing/wait-until';

import { toolApprovalFixture } from '~/src/lib/bureau-fixtures.test-support.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import { bureau, CONTEXT, landAt, loadedComposer } from '~/src/lib/route-component.test-support.ts';
import ChatConversation from './chat-conversation.svelte';
import ChatPage from './chat-page.test-harness.svelte';

let restore: (() => void) | undefined;
afterEach(() => {
  cleanup();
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
  message: 'Refund order-1001?',
  metadata: { '@lostgradient/bureau': { kind: 'tool-approval', round: 2 } },
};

/**
 * What the Bureau streams to a page that attaches to a run parked on an approval: the thread as a
 * snapshot, then the call that asked and the stop on it.
 */
const PARKED = [
  { type: 'RUN_STARTED', threadId: 'session-1', runId: 'native-1' },
  {
    type: 'MESSAGES_SNAPSHOT',
    messages: [{ id: 'user-1', role: 'user', content: 'Please refund order 1001.' }],
  },
  { type: 'TOOL_CALL_START', toolCallId: 'call-refund', toolCallName: 'issue-refund' },
  { type: 'TOOL_CALL_ARGS', toolCallId: 'call-refund', delta: '{"cents":4200}' },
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

function serve(attach: () => Response | Promise<Response>, answers: Array<unknown> = []) {
  const served = bureau(
    {
      'bureau.contexts.get': () => CONTEXT,
      'bureau.reviews.list': () => ({
        reviews: [
          toolApprovalFixture({
            sessionId: 'session-1',
            approval: { ...toolApprovalFixture().approval, callId: 'call-refund' },
          }),
        ],
      }),
      'bureau.reviews.resolve': (params) => {
        answers.push(params);
        return {};
      },
    },
    (url) => {
      if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages: [] });
      if (url.includes('/threads/')) return attach();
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

describe('a chat that opens on an approval', () => {
  test('keeps focus on an explicit topbar control when the joined approval arrives late', async () => {
    let releaseAttach: (response: Response) => void = () => {
      throw new Error('The chat did not begin attaching.');
    };
    serve(
      () =>
        new Promise<Response>((resolve) => {
          releaseAttach = resolve;
        }),
    );
    landAt('/chats/session-1');
    const { container, findByRole } = render(ChatPage, {
      props: { sessionId: 'session-1', title: 'Refund', agentName: 'assistant' },
    });

    const search = await findByRole('button', { name: /^Search everything/ });
    search.focus();
    expect(document.activeElement).toBe(search);
    releaseAttach(sse(PARKED));

    await waitFor(() =>
      expect(container.querySelector('[data-chat-approval-open]')).not.toBeNull(),
    );
    expect(document.activeElement).toBe(search);
  });

  test('moves focus from the matching chat opener to its joined approval', async () => {
    let releaseAttach: (response: Response) => void = () => {
      throw new Error('The chat did not begin attaching.');
    };
    serve(
      () =>
        new Promise<Response>((resolve) => {
          releaseAttach = resolve;
        }),
    );
    landAt('/chats/session-1');
    const { container } = mount();
    const opener = document.createElement('a');
    opener.href = '/chats/session-1';
    opener.dataset['chat'] = 'session-1';
    document.body.append(opener);
    try {
      opener.focus();
      expect(document.activeElement).toBe(opener);
      releaseAttach(sse(PARKED));

      const approval = await waitFor(() => {
        const found = container.querySelector<HTMLElement>('[data-chat-approval-open]');
        if (found === null) throw new Error('The approval did not render.');
        if (document.activeElement !== found) throw new Error('The approval has not taken focus.');
        return found;
      });
      expect(document.activeElement).toBe(approval);
    } finally {
      opener.remove();
    }
  });

  test('scrolls the approval into view and focuses it, without answering it', async () => {
    const scrolled: Element[] = [];
    const scroll = spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (
      this: Element,
    ) {
      scrolled.push(this);
    });
    const answers: unknown[] = [];
    serve(() => sse(PARKED), answers);
    landAt('/chats/session-1');
    const { container } = mount();

    // The row is drawn again when the joined run's state arrives, so the focus is read on the row
    // that is on the page once it settles, not on the first one drawn.
    const row = await waitFor(() => {
      const found = container.querySelector<HTMLElement>('[data-chat-approval-open]');
      if (found === null) throw new Error('The approval did not render.');
      if (document.activeElement !== found) throw new Error('The approval has not taken focus.');
      return found;
    });
    expect(scrolled.includes(row)).toBe(true);
    // Cinder's approval row is an article named by the question it asks.
    expect(row.tagName).toBe('ARTICLE');
    const titleId = row.getAttribute('aria-labelledby');
    expect(titleId === null ? null : document.getElementById(titleId)?.textContent).toContain(
      'Refund order-1001?',
    );
    expect(row.getAttribute('tabindex')).toBe('-1');
    // The row is the focus, not a choice in it: Enter answers nothing.
    expect(row.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(row);
    expect(answers).toEqual([]);
    scroll.mockRestore();
  });

  test('takes focus back from the transcript, where Chat parks it when the focused row is drawn again', async () => {
    serve(() => sse(PARKED));
    landAt('/chats/session-1');
    const { container } = mount();

    await waitFor(() => {
      const found = container.querySelector<HTMLElement>('[data-chat-approval-open]');
      if (found === null || document.activeElement !== found) throw new Error('Not focused yet.');
    });
    // Chat parks focus on its transcript when the row that held it is removed.
    const transcript = container.querySelector<HTMLElement>('.chat-timeline')!;
    transcript.focus();
    expect(document.activeElement).toBe(transcript);

    await waitFor(() => {
      const found = container.querySelector<HTMLElement>('[data-chat-approval-open]');
      if (found === null || document.activeElement !== found) {
        throw new Error('The approval has not taken focus back from the transcript.');
      }
    });
  });

  test('leaves focus where the person put it, outside the rows', async () => {
    serve(() => sse(PARKED));
    landAt('/chats/session-1');
    const { container } = mount();

    await waitFor(() => {
      const found = container.querySelector<HTMLElement>('[data-chat-approval-open]');
      if (found === null || document.activeElement !== found) throw new Error('Not focused yet.');
    });
    const box = container.querySelector<HTMLTextAreaElement>('textarea')!;
    box.focus();
    await quietFor(250);
    expect(document.activeElement).toBe(box);
  });

  test('keeps the row out of the Tab order, so only the opening brings focus to it', async () => {
    serve(() => sse(PARKED));
    landAt('/chats/session-1');
    const { container } = mount();

    const row = await waitFor(() => {
      const found = container.querySelector<HTMLElement>('[data-chat-approval-open]');
      if (found === null) throw new Error('The approval did not render.');
      return found;
    });
    expect(row.tabIndex).toBe(-1);
    // Its buttons still take Tab, and the Deny and Approve in it are the person's to press.
    await fireEvent.keyDown(row, { key: 'Tab' });
    expect(row.querySelectorAll('button:not([disabled])').length).toBeGreaterThan(0);
  });

  test('leaves focus alone when the chat opens with nothing waiting', async () => {
    serve(() => sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]));
    landAt('/chats/session-1');
    const { container, findByRole } = mount();

    await findByRole('heading', { level: 1 });
    await waitFor(() => expect(container.querySelector('textarea')).not.toBeNull());
    expect(container.querySelector('[data-chat-approval-open]')).toBeNull();
    expect(document.activeElement?.hasAttribute('data-chat-approval-open')).toBe(false);
  });

  test('never takes focus for an approval that arrives while the person is in the conversation', async () => {
    const started = sse([
      { type: 'RUN_STARTED', threadId: 'session-1', runId: 'native-1' },
      { type: 'TOOL_CALL_START', toolCallId: 'call-refund', toolCallName: 'issue-refund' },
      { type: 'TOOL_CALL_ARGS', toolCallId: 'call-refund', delta: '{"cents":4200}' },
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
    ]);
    restore = bureau(
      {
        'bureau.contexts.get': () => CONTEXT,
        'bureau.reviews.list': () => ({ reviews: [] }),
      },
      (url) => {
        if (url.endsWith('/messages')) {
          return Response.json({ threadId: 'session-1', messages: [] });
        }
        if (url.includes('/threads/')) {
          return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
        }
        return url.includes('/agents/') ? started : undefined;
      },
    ).restore;
    landAt('/chats/session-1');
    const { container } = mount();

    const box = await loadedComposer(container);
    await fireEvent.input(box, { target: { value: 'Refund it' } });
    await fireEvent.keyDown(box, { key: 'Enter' });
    const row = await waitFor(() => {
      const found = container.querySelector<HTMLElement>('[data-chat-approval-open]');
      if (found === null) throw new Error('The approval did not render.');
      return found;
    });

    await quietFor(250);
    expect(document.activeElement === row).toBe(false);
  });

  test('brings the person to the approval that waits, not to an expired one above it (COR-3110)', async () => {
    // The thread as a reload reads it: an earlier call whose approval expired, then the run parked
    // on a new one. Both cards stay open (`data-chat-approval-open`); only the new one waits.
    const history = [
      { id: 'input-1', role: 'user', content: 'Approve it' },
      {
        id: 'run-0:step:0',
        role: 'assistant',
        toolCalls: [
          {
            id: 'call-old',
            type: 'function',
            function: { name: 'issue-refund', arguments: '{"cents":1}' },
          },
        ],
      },
      {
        id: 'run-0:step:0:result:call-old',
        role: 'tool',
        toolCallId: 'call-old',
        content: 'requires approval',
        metadata: {
          'conversationalist:toolResult': {
            outcome: 'action_required',
            action: {
              type: 'approval',
              message: 'Old refund?',
              risk: 'high',
              expiresAt: '2000-01-01T00:00:00.000Z',
              operation: { argsPreview: { cents: 1 }, kind: 'other' },
              policyVersion: 'policy:1',
              idempotencyKey: 'approval:old',
            },
            content: 'requires approval',
          },
          '@lostgradient/bureau': { round: 1 },
        },
      },
    ];
    const [started, , ...parked] = PARKED;
    restore = bureau(
      {
        'bureau.contexts.get': () => CONTEXT,
        'bureau.reviews.list': () => ({
          reviews: [
            toolApprovalFixture({
              sessionId: 'session-1',
              approval: { ...toolApprovalFixture().approval, callId: 'call-refund' },
            }),
          ],
        }),
      },
      (url) => {
        if (url.endsWith('/messages'))
          return Response.json({ threadId: 'session-1', messages: history });
        if (url.includes('/threads/'))
          return sse([started, { type: 'MESSAGES_SNAPSHOT', messages: history }, ...parked]);
        return undefined;
      },
    ).restore;
    // A laid-out page: every box is measured (Happy DOM measures none), so the placements place.
    const boxes = spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      bottom: 600,
      left: 0,
      right: 390,
      x: 0,
      y: 0,
      width: 390,
      height: 600,
      toJSON: () => ({}),
    });
    try {
      landAt('/chats/session-1');
      const { container } = mount();

      const cardOf = (callId: string): HTMLElement | null =>
        container.querySelector<HTMLElement>(
          `[data-chat-approval-open][data-cinder-tool-approval-call-id$="${callId}"]`,
        );
      await waitFor(() => {
        expect(cardOf('call-old')?.getAttribute('data-cinder-state')).toBe('expired');
        expect(cardOf('call-refund')?.getAttribute('data-cinder-state')).toBe('pending');
      });
      await quietFor(400);
      expect(document.activeElement).toBe(cardOf('call-refund'));
      // The transcript says the arrival is over, which is what the end-to-end spec waits for
      // before it clicks.
      expect(
        cardOf('call-refund')?.closest('.chat-timeline')?.getAttribute('data-chat-arrival'),
      ).toBe('settled');
    } finally {
      boxes.mockRestore();
    }
  });
});
