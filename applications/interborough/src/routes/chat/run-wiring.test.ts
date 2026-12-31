/**
 * The wiring between the chat session controller and the Bureau's AG-UI mount: what each turn sends,
 * how an approval is carried, and what an attach restores. The mount is a stub `fetch` that
 * answers with the events a real one writes (`packages/bureau/src/http/ag-ui-mount.ts`).
 */
import type {
  ChatAttachment,
  ChatSessionRequest,
  ChatStreamEvent,
  ConversationHistory,
} from '@lostgradient/chat';
import {
  appendMessages,
  appendToolCall,
  appendToolResult,
  appendUserMessage,
  ChatMessageAssets,
  createConversationHistory,
  guardChatStreamEvents,
} from '@lostgradient/chat';
import { rejectionOf } from '@lostgradient/testing';
import { render } from '@testing-library/svelte';
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { RESUME_ROUND_CHANGED_MESSAGE } from '@lostgradient/bureau';
import { quietFor, waitUntil, yieldEventLoopTurn } from '@lostgradient/testing/wait-until';
import type { Fetcher } from '~/src/lib/bureau-client.ts';
import { assetsOf, messageAssetsOf } from './chat-assets.ts';
import { AG_UI_PATH, createChatRunWiring, openingTurn, THREAD_ADVANCED } from './run-wiring.ts';

const THREAD = 'thread-1';

/** An approval made in the chat, as its resume answers it, naming the chat (COR-2292). */
const CHAT_APPROVE = { decision: 'approve', decisionSurface: 'chat' } as const;

type Sent = { url: string; method: string; body: unknown };

type SentInput = {
  runId: string;
  messages: Array<{ id: string; content?: unknown }>;
  resume?: Array<{ interruptId: string; status: string; payload?: unknown; metadata?: unknown }>;
};

/** The `RunAgentInput` a request carried. */
function inputOf(entry: Sent | undefined): SentInput {
  if (entry === undefined || typeof entry.body !== 'object' || entry.body === null) {
    throw new Error('The request carried no run input.');
  }
  return entry.body as SentInput;
}

/** The events of one run, written as the mount writes them. */
function stream(events: readonly unknown[]): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

const started = (runId = 'run-1') => ({
  type: 'RUN_STARTED',
  threadId: THREAD,
  runId,
  metadata: { '@lostgradient/bureau': { runId: 'native-1', sessionId: THREAD, durable: false } },
});
const finished = (outcome: unknown = { type: 'success' }, runId = 'run-1') => ({
  type: 'RUN_FINISHED',
  threadId: THREAD,
  runId,
  outcome,
});
const text = (messageId: string, delta: string) => [
  { type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' },
  { type: 'TEXT_MESSAGE_CONTENT', messageId, delta },
  { type: 'TEXT_MESSAGE_END', messageId },
];

const INTERRUPT = {
  id: 'approval:native-1:call-refund',
  reason: 'tool-approval',
  toolCallId: 'call-refund',
  message: 'Refund order-1001?',
};

/** A fetch that records each request and answers with the next queued response. */
function mount(answers: Array<Response | ((init?: RequestInit) => Response)>) {
  const sent: Sent[] = [];
  const fetchStub: Fetcher = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    sent.push({
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    const answer = answers.shift();
    if (answer === undefined) return new Response('', { status: 404 });
    return typeof answer === 'function' ? answer(init) : answer;
  };
  return { sent, fetch: fetchStub };
}

/**
 * The answers to the two task reads an attach that restores a thread makes after it (the run it
 * attached to, and the thread's child runs), for a test that has nothing to say of them: a Bureau
 * that cannot be read leaves the thread as it is.
 */
const unreadTasks = (): Response[] => [
  new Response('', { status: 404 }),
  new Response('', { status: 404 }),
];

/** The requests that went to the AG-UI mount, without the Bureau reads beside them. */
const mountRequests = (sent: readonly Sent[]) =>
  sent.filter((entry) => entry.url.startsWith(AG_UI_PATH));

function request(conversation: ConversationHistory, signal?: AbortSignal): ChatSessionRequest {
  return {
    conversation,
    signal: signal ?? new AbortController().signal,
    turn: 1,
    attachments: [],
    submissionId: 'submission-1',
    historyToken: { conversationId: conversation.id, generation: 0, revision: 0 },
    isCurrent: () => true,
  };
}

async function frames(
  wiring: ReturnType<typeof createChatRunWiring>,
  conversation: ConversationHistory,
  signal?: AbortSignal,
): Promise<ChatStreamEvent[]> {
  return Array.fromAsync(
    (await wiring.transport(request(conversation, signal))) as AsyncIterable<ChatStreamEvent>,
  );
}

function wiringOver(
  answers: Array<Response | (() => Response)>,
  conversation: () => ConversationHistory,
) {
  const stubbed = mount(answers);
  return {
    sent: stubbed.sent,
    wiring: createChatRunWiring({
      agentName: () => 'assistant',
      fetch: stubbed.fetch,
      conversation,
    }),
  };
}

const empty = () => createConversationHistory({ id: THREAD });

describe('a start', () => {
  test('of a message sent again names the failed run, in the words of the Bureau’s vocabulary', async () => {
    const vocabulary = readFileSync(
      join(import.meta.dir, '../../../../../packages/bureau/src/http/ag-ui-vocabulary.ts'),
      'utf8',
    );
    const name = /export const AFTER_RUN_FORWARDED_PROP = '([^']+)'/.exec(vocabulary)?.[1] ?? '';
    const conversation = appendUserMessage(empty(), 'Hello');
    const { sent, fetch } = mount([stream([started(), finished()])]);
    const wiring = createChatRunWiring({
      agentName: () => 'assistant',
      fetch,
      conversation: () => conversation,
      sentAgainAfter: (messageId) => (messageId === conversation.ids[0] ? 'run-0' : undefined),
    });
    await frames(wiring, conversation);
    expect(inputOf(sent[0])).toMatchObject({ forwardedProps: { [name]: 'run-0' } });
    expect(vocabulary).toContain(`'${THREAD_ADVANCED}'`);
  });

  test('posts the thread to the agent’s run route as a RunAgentInput, and maps the reply', async () => {
    const conversation = appendUserMessage(empty(), 'Hello');
    const { wiring, sent } = wiringOver(
      [stream([started(), ...text('reply-1', 'Hi there.'), finished()])],
      () => conversation,
    );

    const result = await frames(wiring, conversation);

    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(`${AG_UI_PATH}/agents/assistant/run`);
    expect(sent[0]?.method).toBe('POST');
    expect(sent[0]?.body).toMatchObject({
      threadId: THREAD,
      tools: [],
      messages: [{ id: conversation.ids[0], role: 'user', content: 'Hello' }],
    });
    expect(result.at(-1)).toMatchObject({ type: 'run.completed', content: 'Hi there.' });
  });

  test('sends a fresh run identifier each time, and names the agent as the session’s agent', async () => {
    const conversation = appendUserMessage(empty(), 'Hello');
    const { wiring, sent } = wiringOver(
      [stream([started(), finished()]), stream([started(), finished()])],
      () => conversation,
    );

    await frames(wiring, conversation);
    await frames(wiring, conversation);

    const [first, second] = sent.map((entry) => inputOf(entry).runId);
    expect(first).not.toBe(second);
  });

  test('leaves a hidden row out of what it sends', async () => {
    const conversation = appendMessages(appendUserMessage(empty(), 'Hello'), {
      role: 'user',
      content: '',
      hidden: true,
    });
    const { wiring, sent } = wiringOver([stream([started(), finished()])], () => conversation);

    await frames(wiring, conversation);

    expect(inputOf(sent[0]).messages).toHaveLength(1);
  });

  test('a stream that is refused at the door fails the turn with the mount’s code', async () => {
    const conversation = appendUserMessage(empty(), 'Hello');
    const { wiring } = wiringOver(
      [stream([{ type: 'RUN_ERROR', message: 'busy', code: 'THREAD_BUSY' }])],
      () => conversation,
    );

    const result = await frames(wiring, conversation);

    expect(result.at(-1)).toMatchObject({
      type: 'run.error',
      error: { message: 'busy', backendCode: 'THREAD_BUSY' },
    });
  });
});

describe('a run that stops on a tool approval', () => {
  const withCall = () => {
    let conversation = appendUserMessage(empty(), 'Refund it');
    conversation = appendToolCall(conversation, {
      id: 'call-refund',
      name: 'issue-refund',
      arguments: { cents: 4200 },
    });
    return conversation;
  };
  const toolEvents = [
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
  ];

  test('parks the call on its approval in the history the run ends with', async () => {
    const conversation = appendUserMessage(empty(), 'Refund it');
    const { wiring } = wiringOver(
      [
        stream([
          started(),
          ...toolEvents,
          finished({ type: 'interrupt', interrupts: [INTERRUPT] }),
        ]),
      ],
      () => conversation,
    );

    const result = await frames(wiring, conversation);

    const terminal = result.at(-1);
    if (terminal?.type !== 'run.completed') throw new Error('Expected a completed run.');
    const parked = Object.values(terminal.conversation.messages).find(
      (message) => message.toolResult?.callId === 'call-refund',
    );
    expect(parked?.toolResult).toMatchObject({
      outcome: 'action_required',
      action: { type: 'approval', idempotencyKey: INTERRUPT.id, message: INTERRUPT.message },
    });
  });

  test('reconstructs approval disclosures from only the Bureau metadata on the interrupted run', async () => {
    const conversation = appendUserMessage(empty(), 'Refund it');
    const disclosure = {
      irreversible: true,
      consequence: 'The refund cannot be reversed after settlement.',
      why: 'The order arrived damaged.',
    };
    const { wiring } = wiringOver(
      [
        stream([
          started(),
          ...toolEvents,
          finished({
            type: 'interrupt',
            interrupts: [
              {
                ...INTERRUPT,
                irreversible: false,
                consequence: 'Untrusted top-level consequence.',
                why: 'Untrusted top-level reason.',
                metadata: { '@lostgradient/bureau': disclosure },
              },
            ],
          }),
        ]),
      ],
      () => conversation,
    );

    const result = await frames(wiring, conversation);

    const terminal = result.at(-1);
    if (terminal?.type !== 'run.completed') throw new Error('Expected a completed run.');
    const approval = Object.values(terminal.conversation.messages).find(
      (message) => message.toolResult?.callId === 'call-refund',
    )?.toolResult?.action;
    expect(approval).toMatchObject(disclosure);
    expect(approval).not.toMatchObject({
      irreversible: false,
      consequence: 'Untrusted top-level consequence.',
      why: 'Untrusted top-level reason.',
    });
  });

  test('sends the user’s decision as a resume that carries the opening turn, never a follow-up', async () => {
    const opener = appendUserMessage(empty(), 'Refund it');
    const withFollowUp = appendMessages(opener, {
      role: 'user',
      content: 'And another thing',
      metadata: { _followUp: true },
    });
    const { wiring, sent } = wiringOver(
      [
        stream([
          started(),
          ...toolEvents,
          finished({ type: 'interrupt', interrupts: [INTERRUPT] }),
        ]),
        stream([started('run-2'), ...text('reply-2', 'Refunded.'), finished(undefined, 'run-2')]),
      ],
      () => withFollowUp,
    );
    await frames(wiring, opener);

    const result = await wiring.resolveToolApproval('call-refund', {
      decision: 'approve',
      remember: false,
    });
    await frames(wiring, withFollowUp);

    expect(result).toMatchObject({ callId: 'call-refund', outcome: 'success' });
    const continuation = inputOf(sent[1]);
    expect(continuation.messages.map((message) => message.id)).toEqual([opener.ids[0]!]);
    expect(continuation.resume).toEqual([
      { interruptId: INTERRUPT.id, status: 'resolved', payload: CHAT_APPROVE },
    ]);
  });

  test('a denial is a deny with the reason, and the call’s result is an error', async () => {
    const conversation = appendUserMessage(empty(), 'Refund it');
    const { wiring, sent } = wiringOver(
      [
        stream([
          started(),
          ...toolEvents,
          finished({ type: 'interrupt', interrupts: [INTERRUPT] }),
        ]),
        stream([started('run-2'), finished(undefined, 'run-2')]),
      ],
      () => conversation,
    );
    await frames(wiring, conversation);

    const result = await wiring.resolveToolApproval('call-refund', {
      decision: 'deny',
      reason: 'Too much',
      remember: false,
    });
    await frames(wiring, conversation);

    expect(result).toMatchObject({ outcome: 'error', error: { message: 'Too much' } });
    expect(inputOf(sent[1]).resume).toEqual([
      {
        interruptId: INTERRUPT.id,
        status: 'resolved',
        payload: { decision: 'deny', reason: 'Too much', decisionSurface: 'chat' },
      },
    ]);
  });

  test('approving with edits sends the edited arguments', async () => {
    const conversation = appendUserMessage(empty(), 'Refund it');
    const { wiring, sent } = wiringOver(
      [
        stream([
          started(),
          ...toolEvents,
          finished({ type: 'interrupt', interrupts: [INTERRUPT] }),
        ]),
        stream([started('run-2'), finished(undefined, 'run-2')]),
      ],
      () => conversation,
    );
    await frames(wiring, conversation);

    await wiring.resolveToolApproval('call-refund', {
      decision: 'approve_with_edits',
      editedArgs: { cents: 100 },
      remember: false,
    });
    await frames(wiring, conversation);

    expect(inputOf(sent[1]).resume?.[0]?.payload).toEqual({
      decision: 'approve',
      arguments: { cents: 100 },
      decisionSurface: 'chat',
    });
  });

  test('refuses a decision for a call no approval is waiting on', async () => {
    const { wiring } = wiringOver([], empty);

    const failure = await wiring
      .resolveToolApproval('call-unknown', { decision: 'approve', remember: false })
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    expect(String(failure)).toContain('No approval is waiting');
  });

  test('does not show a call the conversation already holds a second time', async () => {
    const held = withCall();
    const { wiring } = wiringOver(
      [
        stream([
          started('run-2'),
          ...toolEvents,
          ...text('reply-2', 'Refunded.'),
          finished(undefined, 'run-2'),
        ]),
      ],
      () => held,
    );

    const result = await frames(wiring, held);

    expect(result.filter((frame) => frame.type === 'tool_call')).toEqual([]);
    expect(result.at(-1)).toMatchObject({ type: 'run.completed', content: 'Refunded.' });
  });

  test('a result the conversation holds for the call is not rewritten by the run that follows', async () => {
    const held = appendToolResult(withCall(), {
      callId: 'call-refund',
      outcome: 'success',
      content: { decision: 'approved' },
    });
    const { wiring } = wiringOver(
      [stream([started('run-2'), ...toolEvents, finished(undefined, 'run-2')])],
      () => held,
    );

    const result = await frames(wiring, held);

    expect(result.filter((frame) => frame.type === 'tool_result')).toEqual([]);
  });
});

describe('the turn that opened a run', () => {
  test('is the last user row that is not a follow-up', () => {
    let conversation = appendUserMessage(empty(), 'First');
    conversation = appendUserMessage(conversation, 'Second');
    conversation = appendMessages(conversation, {
      role: 'user',
      content: 'Late',
      metadata: { _followUp: true },
    });

    expect(openingTurn(conversation)?.content).toBe('Second');
  });

  test('is nothing in a conversation with no user row', () => {
    expect(openingTurn(empty())).toBeUndefined();
  });
});

describe('an attach', () => {
  const snapshot = {
    type: 'MESSAGES_SNAPSHOT',
    messages: [{ id: 'user-1', role: 'user', content: 'Start the work' }],
  };

  test('opens the thread’s run stream and hands back the snapshot it opens with', async () => {
    const { wiring, sent } = wiringOver(
      [stream([started(), snapshot, ...text('reply-1', 'Done.'), finished()])],
      empty,
    );

    const restored = await wiring.attach(THREAD);

    expect(sent[0]).toMatchObject({ url: `${AG_UI_PATH}/threads/${THREAD}/run`, method: 'GET' });
    expect(restored?.ids.map((id) => restored.messages[id]?.content)).toEqual(['Start the work']);
  });

  test('does not attach a terminal run that only replays an expired approval receipt', async () => {
    const expiredMessages = [
      { id: 'user-1', role: 'user', content: 'Approve the mutation' },
      {
        id: 'assistant-1',
        role: 'assistant',
        content: '',
        toolCalls: [
          {
            id: 'expiring-approval-1',
            type: 'function',
            function: { name: 'expiring-approval-mutation', arguments: '{"value":"proof"}' },
          },
        ],
      },
      {
        id: 'result-1',
        role: 'tool',
        toolCallId: 'expiring-approval-1',
        content: 'Approve the mutation',
      },
    ];
    const { wiring, sent } = wiringOver(
      [
        stream([started(), { type: 'MESSAGES_SNAPSHOT', messages: expiredMessages }]),
        Response.json({
          jsonrpc: '2.0',
          id: 'bureau.tasks.get',
          result: {
            id: 'native-1',
            contextId: THREAD,
            agentName: 'assistant',
            owner: 'owner',
            actor: null,
            kind: 'chat',
            status: 'completed',
            finishReason: 'review-expired',
            statusMessage: null,
            createdAt: '2026-11-11T00:00:00.000Z',
            updatedAt: '2026-11-11T00:00:20.000Z',
            cleanup: null,
            openWaits: [],
          },
        }),
      ],
      empty,
    );

    expect(await wiring.attach(THREAD)).toBeUndefined();
    expect(mountRequests(sent)).toHaveLength(1);
  });

  test('is read by the next turn, which ends with the thread and the reply', async () => {
    const { wiring, sent } = wiringOver(
      [stream([started(), snapshot, ...text('reply-1', 'Done.'), finished()])],
      empty,
    );
    await wiring.attach(THREAD);

    const result = await frames(wiring, empty());

    expect(mountRequests(sent)).toHaveLength(1);
    const terminal = result.at(-1);
    if (terminal?.type !== 'run.completed') throw new Error('Expected a completed run.');
    expect(terminal.conversation.ids).toHaveLength(2);
    expect(terminal.content).toBe('Done.');
  });

  test('fails the turn with the Bureau’s words when the stream hit its deadline or overflowed', async () => {
    for (const code of ['STREAM_DEADLINE', 'STREAM_OVERFLOW']) {
      const conversation = appendUserMessage(empty(), 'Hello');
      const { wiring } = wiringOver(
        [stream([started(), { type: 'RUN_ERROR', message: `the stream ended: ${code}`, code }])],
        () => conversation,
      );

      const failure = await rejectionOf(frames(wiring, conversation));

      expect(failure).toEqual(new Error(`the stream ended: ${code}`));
    }
  });

  test('opens nothing for a thread with no run to attach to', async () => {
    const { wiring } = wiringOver(
      [stream([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }])],
      empty,
    );

    expect(await wiring.attach(THREAD)).toBeUndefined();
  });

  test('can be dropped unread, and the next turn starts a run of its own', async () => {
    const conversation = appendUserMessage(empty(), 'Hello');
    const { wiring, sent } = wiringOver(
      [
        stream([started(), snapshot, finished()]),
        ...unreadTasks(),
        stream([started(), finished()]),
      ],
      () => conversation,
    );
    await wiring.attach(THREAD);

    await wiring.discardAttach();
    await frames(wiring, conversation);

    expect(mountRequests(sent)[1]?.method).toBe('POST');
  });
});

/** A response whose stream carries the start of a run and then waits, and fails when the request is aborted. */
function waiting(init?: RequestInit): Response {
  const open = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(started())}\n\n`));
      init?.signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
    },
  });
  return new Response(open, { headers: { 'content-type': 'text/event-stream' } });
}

describe('a stop', () => {
  test.each(['aborted', 'completed'] as const)(
    'keeps the recorded Codex child outcome after stopping the parent (%s)',
    async (status) => {
      const conversation = appendUserMessage(empty(), 'Review the notes');
      const current = appendMessages(conversation, {
        id: 'reply',
        role: 'assistant',
        content: 'I’ll delegate the review.',
        metadata: {
          'cinder:notes': [
            {
              kind: 'child-run',
              id: 'child:codex-1',
              childRunId: 'codex-1',
              agentName: 'Codex',
              status: 'running',
              href: '/runs/native-1',
              activity: [
                { id: 'command', kind: 'command', text: 'Running printf notes…', running: true },
              ],
            },
            {
              kind: 'child-run',
              id: 'child:codex-2',
              childRunId: 'codex-2',
              agentName: 'Codex',
              status: 'running',
              href: '/runs/another-parent',
            },
          ],
        },
      });
      const { fetch, sent } = mount([
        stream([started(), finished({ type: 'interrupt', interrupts: [INTERRUPT] })]),
        Response.json({ runId: 'native-1', status: 'aborting' }),
        stream([{ type: 'RUN_ERROR', code: 'RUN_NOT_FOUND', message: 'The live run is gone.' }]),
        Response.json({ events: [] }),
        Response.json({
          events: [
            {
              type: 'CUSTOM',
              name: 'bureau.child-run-settled',
              timestamp: Date.parse('2026-11-01T00:00:01.000Z'),
              value: { childRunId: 'codex-1', status },
            },
          ],
        }),
      ]);
      let snapshot = current;
      const wiring = createChatRunWiring({
        agentName: () => 'assistant',
        fetch,
        conversation: () => snapshot,
        onSnapshot: (next) => {
          snapshot = next;
        },
      });
      await frames(wiring, current);
      expect(await wiring.cancelDroppedRun()).toBe(true);
      expect(sent[1]?.url).toBe(`${AG_UI_PATH}/runs/native-1/cancel`);
      expect(sent.slice(3).map(({ url }) => url)).toEqual([
        `${AG_UI_PATH}/runs/native-1/child-settlements`,
        `${AG_UI_PATH}/runs/native-1/child-settlements`,
      ]);

      expect(snapshot.messages['reply']?.metadata?.['cinder:notes']).toMatchObject([
        status === 'aborted'
          ? {
              status: 'aborted',
              endedAt: Date.parse('2026-11-01T00:00:01.000Z'),
              activity: [{ text: 'Stopped printf notes', running: false }],
            }
          : { status: 'completed' },
        { childRunId: 'codex-2', status: 'running' },
      ]);
    },
  );

  test('keeps a parked approval’s native run available for its exact cancellation', async () => {
    const conversation = appendUserMessage(empty(), 'Refund it');
    const { wiring, sent } = wiringOver(
      [
        stream([started(), finished({ type: 'interrupt', interrupts: [INTERRUPT] })]),
        new Response('{"runId":"native-1","status":"aborting"}'),
        stream([{ type: 'RUN_ERROR', message: 'over', code: 'RUN_NOT_FOUND' }]),
      ],
      () => conversation,
    );

    await frames(wiring, conversation);

    const accepted = await wiring.cancelDroppedRun();
    expect(accepted).toBe(true);
    expect(sent.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      `POST ${AG_UI_PATH}/agents/assistant/run`,
      `POST ${AG_UI_PATH}/runs/native-1/cancel`,
      `GET ${AG_UI_PATH}/runs/native-1`,
    ]);
  });

  test('cancels the Bureau’s run by its own identifier and waits for the run to end', async () => {
    const conversation = appendUserMessage(empty(), 'Hello');
    const controller = new AbortController();
    const { wiring, sent } = wiringOver(
      [
        waiting,
        new Response('{"runId":"native-1","status":"aborting"}'),
        stream([{ type: 'RUN_ERROR', message: 'over', code: 'RUN_NOT_FOUND' }]),
      ],
      () => conversation,
    );
    const turn = frames(wiring, conversation, controller.signal).then(
      () => undefined,
      (error: unknown) => error,
    );
    // The turn is reading the run once its request is out and its first event has arrived.
    await expectEventually(() => sent.length === 1);
    // The turn is reading within a few turns of this process, however busy the host is.
    for (let turn = 0; turn < 3; turn += 1) await yieldEventLoopTurn();

    controller.abort();
    await turn;

    expect(sent.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      `POST ${AG_UI_PATH}/agents/assistant/run`,
      `POST ${AG_UI_PATH}/runs/native-1/cancel`,
      `GET ${AG_UI_PATH}/runs/native-1`,
    ]);
  });

  test('cancels a run the page joined at once, though the run says nothing more (COR-3265)', async () => {
    const controller = new AbortController();
    const joined = (init?: RequestInit) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(stream) {
            init?.signal?.addEventListener('abort', () => stream.error(new Error('aborted')));
            for (const event of [started(), { type: 'MESSAGES_SNAPSHOT', messages: [] }])
              stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    const { wiring, sent } = wiringOver(
      [
        joined,
        new Response('', { status: 404 }),
        new Response('{"runId":"native-1","status":"aborting"}'),
        stream([{ type: 'RUN_ERROR', message: 'over', code: 'RUN_NOT_FOUND' }]),
      ],
      empty,
    );
    await wiring.attach(THREAD);
    const before = sent.length;
    const turn = frames(wiring, empty(), controller.signal).catch(() => undefined);
    // Both of the run's events are read, and nothing more comes.
    await quietFor(10);

    controller.abort();
    await turn;

    expect(sent.slice(before).map((entry) => `${entry.method} ${entry.url}`)).toContain(
      `POST ${AG_UI_PATH}/runs/native-1/cancel`,
    );
  });

  test('still waits for the run to end when the cancel request cannot be made', async () => {
    const conversation = appendUserMessage(empty(), 'Hello');
    const controller = new AbortController();
    const { wiring, sent } = wiringOver(
      [
        waiting,
        () => {
          throw new TypeError('network down');
        },
        stream([{ type: 'RUN_ERROR', message: 'over', code: 'RUN_NOT_FOUND' }]),
      ],
      () => conversation,
    );
    const turn = frames(wiring, conversation, controller.signal).then(
      () => undefined,
      (error: unknown) => error,
    );
    await expectEventually(() => sent.length === 1);
    // A Stop before the first event is held until the event names the run, so no wait is needed.
    controller.abort();
    await turn;

    expect(sent.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      `POST ${AG_UI_PATH}/agents/assistant/run`,
      `POST ${AG_UI_PATH}/runs/native-1/cancel`,
      `GET ${AG_UI_PATH}/runs/native-1`,
    ]);
  });

  test('leaves the Bureau’s run going when the page detaches, as it does when its chat is left', async () => {
    const conversation = appendUserMessage(empty(), 'Hello');
    const controller = new AbortController();
    const { wiring, sent } = wiringOver([waiting], () => conversation);
    const turn = frames(wiring, conversation, controller.signal).then(
      () => undefined,
      (error: unknown) => error,
    );
    await expectEventually(() => sent.length === 1);
    // The turn is reading within a few turns of this process, however busy the host is.
    for (let turn = 0; turn < 3; turn += 1) await yieldEventLoopTurn();

    wiring.detach();
    controller.abort();
    await turn;

    expect(sent.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      `POST ${AG_UI_PATH}/agents/assistant/run`,
    ]);
  });
});

async function expectEventually(condition: () => boolean): Promise<void> {
  await waitUntil(condition, { message: 'expectEventually' });
}

describe('the thread’s history', () => {
  const messages = [
    { id: 'u1', role: 'user', content: 'Hello' },
    { id: 'a1', role: 'assistant', content: 'Hi there.' },
  ];
  const json = (body: unknown, status = 200) => Response.json(body, { status });

  test('is the conversation the mount returns, in order, under the thread’s id', async () => {
    const { wiring, sent } = wiringOver([json({ threadId: THREAD, messages })], empty);

    const history = await wiring.history(THREAD);

    expect(sent[0]).toMatchObject({
      url: `${AG_UI_PATH}/threads/${THREAD}/messages`,
      method: 'GET',
    });
    expect(history?.id).toBe(THREAD);
    expect(history?.ids.map((id) => history.messages[id]?.content)).toEqual(['Hello', 'Hi there.']);
  });

  test('replays a sent image/png attachment as an image, not a download', async () => {
    // S63: the part as the Bureau's snapshot replays it, carrying the asset's detected type.
    const attached = [
      {
        id: 'u1',
        role: 'user',
        content: [
          { type: 'text', text: 'Here is the screenshot.' },
          {
            type: 'image',
            source: { type: 'file', value: 'asset-1', provider: 'bureau', mimeType: 'image/png' },
          },
        ],
      },
    ];
    const { wiring } = wiringOver([json({ threadId: THREAD, messages: attached })], empty);

    const history = await wiring.history(THREAD);

    const assets = assetsOf(history!.messages['u1']!);
    expect(assets).toEqual([{ assetId: 'asset-1', mediaType: 'image/png' }]);
    const { container } = render(ChatMessageAssets, {
      assets: messageAssetsOf(assets),
      role: 'user',
    });
    expect(container.querySelector('.chat-message-asset')?.getAttribute('data-kind')).toBe('image');
    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      '/bureau/assets/asset-1/content',
    );
    expect(container.querySelector('a[download]')).toBeNull();
  });

  test('is nothing for a thread the mount does not know or will not show', async () => {
    const { wiring } = wiringOver([json({ code: 'NotFound' }, 404)], empty);

    expect(await wiring.history(THREAD)).toBeUndefined();
  });

  test('is an error for any other answer', async () => {
    const { wiring } = wiringOver([json({}, 500)], empty);

    const failure = await wiring.history(THREAD).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toMatchObject({ status: 500 });
  });

  test('is an error for messages this page cannot read', async () => {
    const { wiring } = wiringOver(
      [json({ threadId: THREAD, messages: [{ role: 'nobody' }] })],
      empty,
    );

    const failure = await wiring.history(THREAD).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(String(failure)).toContain('cannot read');
  });
});

describe('a run’s beginning', () => {
  test('is told to the page when a run it started begins', async () => {
    const conversation = appendUserMessage(empty(), 'Hello');
    let begun = 0;
    const stubbed = mount([stream([started(), finished()])]);
    const wiring = createChatRunWiring({
      agentName: () => 'assistant',
      fetch: stubbed.fetch,
      conversation: () => conversation,
      onRunStarted: () => {
        begun += 1;
      },
    });

    await frames(wiring, conversation);

    expect(begun).toBe(1);
  });

  test('is not told for a run the page attached to, which began elsewhere', async () => {
    let begun = 0;
    const stubbed = mount([
      stream([started(), { type: 'MESSAGES_SNAPSHOT', messages: [] }, finished()]),
    ]);
    const wiring = createChatRunWiring({
      agentName: () => 'assistant',
      fetch: stubbed.fetch,
      conversation: empty,
      onRunStarted: () => {
        begun += 1;
      },
    });
    await wiring.attach(THREAD);

    await frames(wiring, empty());

    expect(begun).toBe(0);
  });
});

describe('several approvals', () => {
  const SECOND = {
    id: 'approval:native-1:call-void',
    reason: 'tool-approval',
    toolCallId: 'call-void',
    message: 'Void invoice-7?',
  };
  const calls = ['call-refund', 'call-void'].flatMap((toolCallId) => [
    { type: 'TOOL_CALL_START', toolCallId, toolCallName: 'issue-refund' },
    { type: 'TOOL_CALL_ARGS', toolCallId, delta: '{}' },
    { type: 'TOOL_CALL_END', toolCallId },
  ]);

  test('are all answered by the one resume the run continues with', async () => {
    const conversation = appendUserMessage(empty(), 'Refund it and void the invoice');
    const { wiring, sent } = wiringOver(
      [
        stream([
          started(),
          ...calls,
          finished({ type: 'interrupt', interrupts: [INTERRUPT, SECOND] }),
        ]),
        stream([started('run-2'), finished(undefined, 'run-2')]),
      ],
      () => conversation,
    );
    await frames(wiring, conversation);

    await wiring.resolveToolApproval('call-refund', { decision: 'approve', remember: false });
    await wiring.resolveToolApproval('call-void', {
      decision: 'deny',
      reason: 'Not this one',
      remember: false,
    });
    await frames(wiring, conversation);

    expect(inputOf(sent[1]).resume).toEqual([
      { interruptId: INTERRUPT.id, status: 'resolved', payload: CHAT_APPROVE },
      {
        interruptId: SECOND.id,
        status: 'resolved',
        payload: { decision: 'deny', reason: 'Not this one', decisionSurface: 'chat' },
      },
    ]);
  });

  test('a second decision on the same approval replaces the first', async () => {
    const conversation = appendUserMessage(empty(), 'Refund it');
    const { wiring, sent } = wiringOver(
      [
        stream([started(), ...calls, finished({ type: 'interrupt', interrupts: [INTERRUPT] })]),
        stream([started('run-2'), finished(undefined, 'run-2')]),
      ],
      () => conversation,
    );
    await frames(wiring, conversation);

    await wiring.resolveToolApproval('call-refund', { decision: 'deny', remember: false });
    await wiring.resolveToolApproval('call-refund', { decision: 'approve', remember: false });
    await frames(wiring, conversation);

    expect(inputOf(sent[1]).resume).toEqual([
      { interruptId: INTERRUPT.id, status: 'resolved', payload: CHAT_APPROVE },
    ]);
  });
});

describe('the deadlines of the approvals a run ends on (COR-2280)', () => {
  test('tells the page each approval’s deadline, and none once the run goes on', async () => {
    const deadlines: unknown[] = [];
    const conversation = appendUserMessage(empty(), 'Refund it');
    const stubbed = mount([
      stream([
        started(),
        finished({
          type: 'interrupt',
          interrupts: [
            { ...INTERRUPT, expiresAt: '2030-01-01T00:00:00.000Z' },
            { ...INTERRUPT, id: 'approval:native-1:call-void', toolCallId: 'call-void' },
          ],
        }),
      ]),
      stream([started('run-2'), finished(undefined, 'run-2')]),
    ]);
    const wiring = createChatRunWiring({
      agentName: () => 'tool-runner',
      fetch: stubbed.fetch,
      conversation: () => conversation,
      onApprovalDeadlines: (next) => deadlines.push(next),
    });

    await frames(wiring, conversation);
    expect(deadlines.at(-1)).toEqual([
      { toolCallId: 'call-refund', expiresAt: '2030-01-01T00:00:00.000Z' },
    ]);

    await wiring.resolveToolApproval('call-refund', { decision: 'approve', remember: false });
    await wiring.resolveToolApproval('call-void', { decision: 'approve', remember: false });
    await frames(wiring, conversation);
    expect(deadlines.at(-1)).toEqual([]);
  });
});

describe('a request the mount has not acknowledged', () => {
  const unreachable = (): Response => {
    throw new TypeError('Failed to fetch');
  };
  const interruptedRun = () =>
    stream([started(), finished({ type: 'interrupt', interrupts: [INTERRUPT] })]);

  /** A wiring whose first run stopped on an approval the user has approved. */
  async function approved(answers: Array<Response | ((init?: RequestInit) => Response)>) {
    const conversation = appendUserMessage(empty(), 'Refund it');
    const over = wiringOver([interruptedRun(), ...answers], () => conversation);
    await frames(over.wiring, conversation);
    await over.wiring.resolveToolApproval('call-refund', { decision: 'approve', remember: false });
    return { ...over, conversation };
  }

  test('keeps the user’s decision, so a retry still answers the approval', async () => {
    const { wiring, sent, conversation } = await approved([
      unreachable,
      stream([started('run-2'), finished(undefined, 'run-2')]),
    ]);

    await frames(wiring, conversation).catch(() => undefined);
    await frames(wiring, conversation);

    expect(inputOf(sent[1]).resume).toHaveLength(1);
    expect(inputOf(sent[2]).resume).toEqual(inputOf(sent[1]).resume);
  });

  test('is sent once the mount has answered it, and the decision is not sent again', async () => {
    const { wiring, sent, conversation } = await approved([
      stream([started('run-2'), finished(undefined, 'run-2')]),
      stream([started('run-3'), finished(undefined, 'run-3')]),
    ]);

    await frames(wiring, conversation);
    await frames(wiring, conversation);

    expect(inputOf(sent[1]).resume).toHaveLength(1);
    expect(inputOf(sent[2]).resume).toBeUndefined();
  });

  test('keeps its run identifier, so a start the mount did admit is joined and not refused as busy', async () => {
    const conversation = appendUserMessage(empty(), 'Hello');
    const { wiring, sent } = wiringOver(
      [unreachable, stream([started(), finished()])],
      () => conversation,
    );

    await frames(wiring, conversation).catch(() => undefined);
    await frames(wiring, conversation);

    expect(inputOf(sent[1]).runId).toBe(inputOf(sent[0]).runId);
  });

  test('gets a new run identifier when the retry asks for something else', async () => {
    const first = appendUserMessage(empty(), 'Hello');
    const second = appendUserMessage(first, 'Hello again');
    let conversation = first;
    const { wiring, sent } = wiringOver(
      [unreachable, stream([started(), finished()])],
      () => conversation,
    );

    await frames(wiring, first).catch(() => undefined);
    conversation = second;
    await frames(wiring, second);

    expect(inputOf(sent[1]).runId).not.toBe(inputOf(sent[0]).runId);
  });

  test('is acknowledged by a refusal too, so the next request is a new run', async () => {
    const conversation = appendUserMessage(empty(), 'Hello');
    const { wiring, sent } = wiringOver(
      [
        stream([{ type: 'RUN_ERROR', message: 'busy', code: 'THREAD_BUSY' }]),
        stream([started(), finished()]),
      ],
      () => conversation,
    );

    await frames(wiring, conversation);
    await frames(wiring, conversation);

    expect(inputOf(sent[1]).runId).not.toBe(inputOf(sent[0]).runId);
  });
});

describe('a run that waits on a person’s answer', () => {
  const WAIT = {
    id: 'human-wait:native-1:environment:0',
    reason: 'human-wait',
    message: 'Which environment should the release go to?',
  };
  const waitingRun = () => stream([started(), finished({ type: 'interrupt', interrupts: [WAIT] })]);

  function over(answers: Array<Response | ((init?: RequestInit) => Response)>) {
    const requests: Array<ReadonlyArray<{ interruptId: string; message: string }>> = [];
    const stubbed = mount(answers);
    let conversation = appendUserMessage(empty(), 'Ship it');
    const wiring = createChatRunWiring({
      agentName: () => 'request-human-input',
      fetch: stubbed.fetch,
      conversation: () => conversation,
      onHumanRequests: (waits) => requests.push(waits),
    });
    return {
      wiring,
      sent: stubbed.sent,
      requests,
      conversation: () => conversation,
      type(textOfAnswer: string) {
        conversation = appendUserMessage(conversation, textOfAnswer);
        return conversation;
      },
    };
  }

  test('tells the page the question, and that it is gone once the run goes on', async () => {
    const run = over([waitingRun(), stream([started('run-2'), finished(undefined, 'run-2')])]);

    await frames(run.wiring, run.conversation());
    expect(run.requests.at(-1)).toEqual([{ interruptId: WAIT.id, message: WAIT.message }]);

    await frames(run.wiring, run.type('staging'));
    expect(run.requests.at(-1)).toEqual([]);
  });

  test('sends the next message as the answer to it, a resume and not a new run', async () => {
    const run = over([waitingRun(), stream([started('run-2'), finished(undefined, 'run-2')])]);
    await frames(run.wiring, run.conversation());

    await frames(run.wiring, run.type('staging'));

    expect(run.sent).toHaveLength(2);
    expect(run.sent[1]?.url).toBe(`${AG_UI_PATH}/agents/request-human-input/run`);
    expect(inputOf(run.sent[1]).messages).toEqual([]);
    expect(inputOf(run.sent[1]).resume).toEqual([
      {
        interruptId: WAIT.id,
        status: 'resolved',
        payload: { decision: 'approve', answer: 'staging' },
      },
    ]);
  });

  test('answers it again with the same text when the request failed before the mount answered', async () => {
    const run = over([
      waitingRun(),
      () => {
        throw new TypeError('Failed to fetch');
      },
      stream([started('run-2'), finished(undefined, 'run-2')]),
    ]);
    await frames(run.wiring, run.conversation());
    const typed = run.type('staging');

    await frames(run.wiring, typed).catch(() => undefined);
    await frames(run.wiring, typed);

    expect(inputOf(run.sent[2]).resume).toEqual(inputOf(run.sent[1]).resume);
    expect(inputOf(run.sent[2]).runId).toBe(inputOf(run.sent[1]).runId);
  });

  test('leaves the answer out of the history the run ends with, which holds it as the run rows it', async () => {
    const answerRow = {
      id: 'native-1:signal:environment:0',
      role: 'user',
      content: '[signal:environment] "staging"',
    };
    const run: ReturnType<typeof over> = over([
      waitingRun(),
      () =>
        stream([
          started('run-2'),
          {
            type: 'MESSAGES_SNAPSHOT',
            messages: [
              { id: run.conversation().ids[0]!, role: 'user', content: 'Ship it' },
              answerRow,
            ],
          },
          ...text('reply-2', 'Thanks.'),
          finished(undefined, 'run-2'),
        ]),
    ]);
    await frames(run.wiring, run.conversation());
    const typed = run.type('staging');

    const result = await frames(run.wiring, typed);

    const terminal = result.at(-1);
    if (terminal?.type !== 'run.completed') throw new Error('Expected a completed run.');
    const texts = terminal.conversation.ids.map(
      (id) => terminal.conversation.messages[id]?.content,
    );
    // The typed text is not a second row beside the one the run appended for the answer.
    expect(texts).not.toContain('staging');
    expect(texts).toContain(answerRow.content);
  });

  test('is a plain start again once the run has gone on, so a later message is not an answer', async () => {
    const run = over([
      waitingRun(),
      stream([started('run-2'), finished(undefined, 'run-2')]),
      stream([started('run-3'), finished(undefined, 'run-3')]),
    ]);
    await frames(run.wiring, run.conversation());
    await frames(run.wiring, run.type('staging'));

    await frames(run.wiring, run.type('Thanks'));

    expect(inputOf(run.sent[2]).resume).toBeUndefined();
    expect(inputOf(run.sent[2]).messages.length).toBeGreaterThan(0);
  });

  test('does not offer a tool approval as a question', async () => {
    const run = over([
      stream([started(), finished({ type: 'interrupt', interrupts: [INTERRUPT] })]),
    ]);

    await frames(run.wiring, run.conversation());

    expect(run.requests.at(-1)).toEqual([]);
  });
});

describe('a message that carries attachments', () => {
  const attachment = (
    id: string,
    type: string,
    overrides: Partial<ChatAttachment> = {},
  ): ChatAttachment => ({
    id: `attachment-${id}`,
    file: new File(['x'], `${id}.bin`, { type }),
    previewUrl: `blob:${id}`,
    kind: 'document',
    status: 'ready',
    reference: { id, mimeType: type },
    ...overrides,
  });

  function withoutReference(source: ChatAttachment): ChatAttachment {
    const { reference: _reference, ...rest } = source;
    return rest;
  }

  function requestWith(conversation: ConversationHistory, attachments: ChatAttachment[]) {
    return { ...request(conversation), attachments };
  }

  async function startWith(attachments: ChatAttachment[], content = 'What is this?') {
    const conversation = appendUserMessage(empty(), content);
    const { wiring, sent } = wiringOver(
      [stream([started(), ...text('reply-1', 'A cat.'), finished()])],
      () => conversation,
    );
    await Array.fromAsync(
      (await wiring.transport(
        requestWith(conversation, attachments),
      )) as AsyncIterable<ChatStreamEvent>,
    );
    return { sent, conversation };
  }

  test('sends each ready attachment as a file part from the bureau provider on the user message', async () => {
    const { sent } = await startWith([
      attachment('asset-1', 'image/png'),
      attachment('asset-2', 'audio/mpeg'),
      attachment('asset-3', 'video/mp4'),
      attachment('asset-4', 'application/pdf'),
      attachment('asset-5', 'text/plain'),
    ]);

    expect(inputOf(sent[0]).messages[0]?.content).toEqual([
      { type: 'text', text: 'What is this?' },
      {
        type: 'image',
        source: { type: 'file', provider: 'bureau', value: 'asset-1', mimeType: 'image/png' },
      },
      {
        type: 'audio',
        source: { type: 'file', provider: 'bureau', value: 'asset-2', mimeType: 'audio/mpeg' },
      },
      {
        type: 'video',
        source: { type: 'file', provider: 'bureau', value: 'asset-3', mimeType: 'video/mp4' },
      },
      {
        type: 'document',
        source: { type: 'file', provider: 'bureau', value: 'asset-4', mimeType: 'application/pdf' },
      },
      {
        type: 'document',
        source: { type: 'file', provider: 'bureau', value: 'asset-5', mimeType: 'text/plain' },
      },
    ]);
  });

  test('has no text part for a message with no text, and keeps a plain message a plain string', async () => {
    const attached = await startWith([attachment('asset-1', 'image/png')], '');
    const plain = await startWith([]);

    expect(inputOf(attached.sent[0]).messages[0]?.content).toEqual([
      {
        type: 'image',
        source: { type: 'file', provider: 'bureau', value: 'asset-1', mimeType: 'image/png' },
      },
    ]);
    expect(inputOf(plain.sent[0]).messages[0]?.content).toBe('What is this?');
  });

  test('sends only an attachment that is ready and holds a reference', async () => {
    const { sent } = await startWith([
      attachment('asset-1', 'image/png'),
      attachment('asset-2', 'image/png', { status: 'uploading' }),
      attachment('asset-3', 'image/png', { status: 'error' }),
      withoutReference(attachment('asset-4', 'image/png')),
    ]);

    expect(inputOf(sent[0]).messages[0]?.content).toEqual([
      { type: 'text', text: 'What is this?' },
      {
        type: 'image',
        source: { type: 'file', provider: 'bureau', value: 'asset-1', mimeType: 'image/png' },
      },
    ]);
  });

  test('names the file’s own type when the upload did not report one, and none when neither did', async () => {
    const { sent } = await startWith([
      attachment('asset-1', 'image/png', { reference: { id: 'asset-1' } }),
      attachment('asset-2', '', { reference: { id: 'asset-2' } }),
    ]);

    expect(inputOf(sent[0]).messages[0]?.content).toEqual([
      { type: 'text', text: 'What is this?' },
      {
        type: 'image',
        source: { type: 'file', provider: 'bureau', value: 'asset-1', mimeType: 'image/png' },
      },
      { type: 'document', source: { type: 'file', provider: 'bureau', value: 'asset-2' } },
    ]);
  });

  test('does not send a file twice when the row already names its asset', async () => {
    const conversation = appendMessages(empty(), {
      role: 'user',
      content: [
        { type: 'text', text: 'What is this?' },
        {
          type: 'image',
          mimeType: 'image/png',
          source: { kind: 'provider-file', provider: 'bureau', providerFileId: 'asset-1' },
        },
      ],
    });
    const { wiring, sent } = wiringOver(
      [stream([started(), ...text('reply-1', 'A cat.'), finished()])],
      () => conversation,
    );

    await Array.fromAsync(
      (await wiring.transport(
        requestWith(conversation, [
          attachment('asset-1', 'image/png'),
          attachment('asset-2', 'image/png'),
        ]),
      )) as AsyncIterable<ChatStreamEvent>,
    );

    expect(inputOf(sent[0]).messages[0]?.content).toEqual([
      { type: 'text', text: 'What is this?' },
      {
        type: 'image',
        source: { type: 'file', provider: 'bureau', value: 'asset-1', mimeType: 'image/png' },
      },
      {
        type: 'image',
        source: { type: 'file', provider: 'bureau', value: 'asset-2', mimeType: 'image/png' },
      },
    ]);
  });

  test('puts them on the opening turn when a decision resumes the run, and not on a follow-up', async () => {
    const opener = appendUserMessage(empty(), 'Refund it');
    const withFollowUp = appendMessages(opener, {
      role: 'user',
      content: 'And another thing',
      metadata: { _followUp: true },
    });
    const { wiring, sent } = wiringOver(
      [
        stream([
          started(),
          { type: 'TOOL_CALL_START', toolCallId: 'call-refund', toolCallName: 'issue-refund' },
          { type: 'TOOL_CALL_ARGS', toolCallId: 'call-refund', delta: '{}' },
          { type: 'TOOL_CALL_END', toolCallId: 'call-refund' },
          finished({
            type: 'interrupt',
            interrupts: [
              {
                id: 'approval:native-1:call-refund',
                reason: 'tool-approval',
                toolCallId: 'call-refund',
              },
            ],
          }),
        ]),
        stream([started('run-2'), ...text('reply-2', 'Done.'), finished(undefined, 'run-2')]),
      ],
      () => withFollowUp,
    );
    const attached = [attachment('asset-1', 'image/png')];
    await Array.fromAsync(
      (await wiring.transport(requestWith(opener, attached))) as AsyncIterable<ChatStreamEvent>,
    );
    await wiring.resolveToolApproval('call-refund', { decision: 'approve', remember: false });

    await Array.fromAsync(
      (await wiring.transport(
        requestWith(withFollowUp, attached),
      )) as AsyncIterable<ChatStreamEvent>,
    );

    const resumed = inputOf(sent[1]);
    expect(resumed.messages).toHaveLength(1);
    expect(resumed.messages[0]?.content).toEqual([
      { type: 'text', text: 'Refund it' },
      {
        type: 'image',
        source: { type: 'file', provider: 'bureau', value: 'asset-1', mimeType: 'image/png' },
      },
    ]);
  });
});

describe('the assets a run announces', () => {
  const asset = (messageId: string, index: number, assetId: string, mediaType: string) => ({
    type: 'CUSTOM',
    name: 'bureau.asset-part',
    value: { messageId, index, assetId, mediaType },
  });

  async function completed(events: readonly unknown[]) {
    const conversation = appendUserMessage(empty(), 'Draw it');
    const { wiring } = wiringOver([stream(events)], () => conversation);
    const result = await frames(wiring, conversation);
    const terminal = result.at(-1);
    if (terminal?.type !== 'run.completed') throw new Error('Expected a completed run.');
    return terminal.conversation;
  }

  test('are stamped on the assistant row they were announced in, as bureau:assetParts, in index order', async () => {
    const conversation = await completed([
      started(),
      { type: 'TEXT_MESSAGE_START', messageId: 'reply-1', role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'reply-1', delta: 'Here.' },
      asset('reply-1', 1, 'asset-a', 'image/png'),
      asset('reply-1', 1, 'asset-a', 'image/png'),
      asset('reply-1', 2, 'asset-b', 'audio/wav'),
      { type: 'TEXT_MESSAGE_END', messageId: 'reply-1' },
      finished(),
    ]);

    const row = conversation.messages['reply-1'];
    expect(row?.metadata?.['bureau:assetParts']).toEqual([
      { index: 1, assetId: 'asset-a', mediaType: 'image/png' },
      { index: 2, assetId: 'asset-b', mediaType: 'audio/wav' },
    ]);
  });

  test('leave a row with none untouched, and an announcement for a row the run did not make is dropped', async () => {
    const conversation = await completed([
      started(),
      ...text('reply-1', 'Plain.'),
      asset('somewhere-else', 0, 'asset-a', 'image/png'),
      finished(),
    ]);

    expect(conversation.messages['reply-1']?.metadata?.['bureau:assetParts']).toBeUndefined();
    expect(JSON.stringify(conversation)).not.toContain('asset-a');
  });

  test('ignore an announcement that names no asset, or a media type that is not text', async () => {
    const malformed = (value: Record<string, unknown>) => ({
      type: 'CUSTOM',
      name: 'bureau.asset-part',
      value,
    });
    const conversation = await completed([
      started(),
      ...text('reply-1', 'Plain.'),
      malformed({ messageId: 'reply-1', index: 0, mediaType: 'image/png' }),
      malformed({ messageId: 'reply-1', index: 1, assetId: 'asset-a', mediaType: 7 }),
      finished(),
    ]);

    expect(conversation.messages['reply-1']?.metadata?.['bureau:assetParts']).toBeUndefined();
  });

  test('are not carried into the next run’s turn', async () => {
    const first = await completed([
      started(),
      ...text('reply-1', 'One.'),
      asset('reply-1', 0, 'asset-a', 'image/png'),
      finished(),
    ]);
    expect(first.messages['reply-1']).toBeDefined();
    const { wiring } = wiringOver(
      [
        stream([started(), ...text('reply-1', 'One.'), finished()]),
        stream([started('run-2'), ...text('reply-2', 'Two.'), finished(undefined, 'run-2')]),
      ],
      () => appendUserMessage(empty(), 'Draw it'),
    );
    const conversation = appendUserMessage(empty(), 'Draw it');
    await frames(wiring, conversation);
    const second = await frames(wiring, conversation);
    const terminal = second.at(-1);
    if (terminal?.type !== 'run.completed') throw new Error('Expected a completed run.');

    expect(JSON.stringify(terminal.conversation)).not.toContain('asset-a');
  });
});

describe('the assets of a turn that ends without a terminal history', () => {
  const announced = {
    type: 'CUSTOM',
    name: 'bureau.asset-part',
    value: { messageId: 'reply-1', index: 1, assetId: 'asset-a', mediaType: 'image/png' },
  };

  async function turn(ending: unknown) {
    const conversation = appendUserMessage(empty(), 'Draw it');
    const { wiring } = wiringOver(
      [stream([started(), ...text('reply-1', 'Here.'), announced, ending])],
      () => conversation,
    );
    await frames(wiring, conversation).catch(() => undefined);
    return wiring;
  }

  test('are handed over once when the run was stopped, for the caller to put on the rows', async () => {
    const wiring = await turn(finished({ type: 'cancelled' }));

    expect(wiring.drainAssets()).toEqual([
      { messageId: 'reply-1', index: 1, assetId: 'asset-a', mediaType: 'image/png' },
    ]);
    expect(wiring.drainAssets()).toEqual([]);
  });

  test('are handed over when the run ended in an error', async () => {
    const wiring = await turn({ type: 'RUN_ERROR', message: 'No.', code: 'UNKNOWN' });

    expect(wiring.drainAssets()).toHaveLength(1);
  });

  test('are not handed over again once a completed run has stamped them on its rows', async () => {
    const wiring = await turn(finished());

    expect(wiring.drainAssets()).toEqual([]);
  });
});

describe('a run that waits on several things at once', () => {
  const FIRST = {
    id: 'human-wait:native-1:environment:0',
    reason: 'human-wait',
    message: 'Which environment?',
  };
  const SECOND = {
    id: 'human-wait:native-1:region:0',
    reason: 'human-wait',
    message: 'Which region?',
  };
  const answerRows = {
    first: { id: 'native-1:signal:environment:0', content: '[signal:environment] "staging"' },
    second: { id: 'native-1:signal:region:0', content: '[signal:region] "eu"' },
  };
  const toolEvents = [
    { type: 'TOOL_CALL_START', toolCallId: 'call-refund', toolCallName: 'issue-refund' },
    { type: 'TOOL_CALL_ARGS', toolCallId: 'call-refund', delta: '{}' },
    { type: 'TOOL_CALL_END', toolCallId: 'call-refund' },
  ];

  function over(
    interruptsOfRun: readonly unknown[],
    answers: Array<Response | ((init?: RequestInit) => Response)>,
  ) {
    const requests: Array<ReadonlyArray<{ interruptId: string; message: string }>> = [];
    const stubbed = mount([
      stream([
        started(),
        ...toolEvents,
        finished({ type: 'interrupt', interrupts: interruptsOfRun }),
      ]),
      ...answers,
    ]);
    let conversation = appendToolCall(appendUserMessage(empty(), 'Ship it'), {
      id: 'call-refund',
      name: 'issue-refund',
      arguments: {},
    });
    const wiring = createChatRunWiring({
      agentName: () => 'two-questions',
      fetch: stubbed.fetch,
      conversation: () => conversation,
      onHumanRequests: (waits) => requests.push(waits),
    });
    return {
      wiring,
      sent: stubbed.sent,
      requests,
      conversation: () => conversation,
      /** The row the controller appends when the person sends a message. */
      type(textOfAnswer: string) {
        conversation = appendUserMessage(conversation, textOfAnswer);
        return conversation;
      },
    };
  }

  test('holds each answer, in the order the questions came, and sends nothing until the last', async () => {
    const run = over([FIRST, SECOND], []);
    await frames(run.wiring, run.conversation());
    expect(run.requests.at(-1)?.map((request) => request.interruptId)).toEqual([
      FIRST.id,
      SECOND.id,
    ]);

    expect(run.wiring.holdAnswer('staging', 'row-staging')).toBe(true);

    expect(run.requests.at(-1)?.map((request) => request.interruptId)).toEqual([SECOND.id]);
    expect(run.sent).toHaveLength(1);
  });

  test('answers every question in one resume, and the last answer typed is the last entry', async () => {
    const run = over([FIRST, SECOND], [stream([started('run-2'), finished(undefined, 'run-2')])]);
    await frames(run.wiring, run.conversation());
    run.type('staging');
    run.wiring.holdAnswer('staging', run.conversation().ids.at(-1)!);

    await frames(run.wiring, run.type('eu'));

    expect(run.sent).toHaveLength(2);
    expect(inputOf(run.sent[1]).messages).toEqual([]);
    expect(inputOf(run.sent[1]).resume).toEqual([
      {
        interruptId: FIRST.id,
        status: 'resolved',
        payload: { decision: 'approve', answer: 'staging' },
      },
      {
        interruptId: SECOND.id,
        status: 'resolved',
        payload: { decision: 'approve', answer: 'eu' },
      },
    ]);
  });

  test('leaves every typed answer out of the history the run ends with, which holds the run’s own rows', async () => {
    const run: ReturnType<typeof over> = over(
      [FIRST, SECOND],
      [
        () =>
          stream([
            started('run-2'),
            {
              type: 'MESSAGES_SNAPSHOT',
              messages: [
                { id: run.conversation().ids[0]!, role: 'user', content: 'Ship it' },
                { ...answerRows.first, role: 'user' },
                { ...answerRows.second, role: 'user' },
              ],
            },
            finished(undefined, 'run-2'),
          ]),
      ],
    );
    await frames(run.wiring, run.conversation());
    run.type('staging');
    run.wiring.holdAnswer('staging', run.conversation().ids.at(-1)!);

    const result = await frames(run.wiring, run.type('eu'));

    const terminal = result.at(-1);
    if (terminal?.type !== 'run.completed') throw new Error('Expected a completed run.');
    const texts = terminal.conversation.ids.map(
      (id) => terminal.conversation.messages[id]?.content,
    );
    expect(texts).not.toContain('staging');
    expect(texts).not.toContain('eu');
    expect(texts.filter((content) => content === answerRows.first.content)).toHaveLength(1);
    expect(texts.filter((content) => content === answerRows.second.content)).toHaveLength(1);
  });

  test('holds a decision on an approval until the question beside it is answered, then sends both at once', async () => {
    const run = over(
      [FIRST, INTERRUPT],
      [stream([started('run-2'), finished(undefined, 'run-2')])],
    );
    await frames(run.wiring, run.conversation());

    await run.wiring.resolveToolApproval('call-refund', { decision: 'approve', remember: false });
    // The controller starts a turn for the decision at once, and it has nothing to send yet.
    const held = await frames(run.wiring, run.conversation());
    expect(held.map((frame) => frame.type)).toEqual(['run.started', 'run.completed']);
    expect(run.sent).toHaveLength(1);

    await frames(run.wiring, run.type('staging'));

    expect(run.sent).toHaveLength(2);
    expect(inputOf(run.sent[1]).resume).toEqual([
      {
        interruptId: FIRST.id,
        status: 'resolved',
        payload: { decision: 'approve', answer: 'staging' },
      },
      { interruptId: INTERRUPT.id, status: 'resolved', payload: CHAT_APPROVE },
    ]);
    // The question's answer is the run's to add as a row, and the opening turn is what the
    // approval continues.
    expect(inputOf(run.sent[1]).messages.map((message) => message.content)).toEqual(['Ship it']);
  });

  test('holds an answer until the approval beside it is decided, then sends both at once', async () => {
    const run = over(
      [FIRST, INTERRUPT],
      [stream([started('run-2'), finished(undefined, 'run-2')])],
    );
    await frames(run.wiring, run.conversation());
    run.type('staging');
    run.wiring.holdAnswer('staging', run.conversation().ids.at(-1)!);
    expect(run.requests.at(-1)).toEqual([]);

    await run.wiring.resolveToolApproval('call-refund', { decision: 'deny', remember: false });
    await frames(run.wiring, run.conversation());

    expect(run.sent).toHaveLength(2);
    expect(inputOf(run.sent[1]).resume?.map((entry) => entry.interruptId)).toEqual([
      FIRST.id,
      INTERRUPT.id,
    ]);
    expect(inputOf(run.sent[1]).messages.map((message) => message.content)).toEqual(['Ship it']);
  });
});

describe('a resume the mount refused', () => {
  const WAIT = {
    id: 'human-wait:native-1:environment:0',
    reason: 'human-wait',
    message: 'Which environment?',
  };
  const NEW_WAIT = {
    id: 'human-wait:native-1:region:0',
    reason: 'human-wait',
    message: 'Which region?',
  };
  const snapshot = { type: 'MESSAGES_SNAPSHOT', messages: [] };
  const refusal = (code: string, message = 'No.') => stream([{ type: 'RUN_ERROR', message, code }]);
  const parkedOn = (...interrupts: unknown[]) =>
    stream([started(), snapshot, finished({ type: 'interrupt', interrupts })]);
  const nothingToAttach = () => refusal('RUN_NOT_FOUND', 'Nothing to attach to.');

  /** A run that stopped on an approval the person has approved, over the answers the mount gives next. */
  async function approved(answers: Array<Response | ((init?: RequestInit) => Response)>) {
    const conversation = appendUserMessage(empty(), 'Refund it');
    const requests: Array<ReadonlyArray<{ interruptId: string; message: string }>> = [];
    const stubbed = mount([
      stream([started(), finished({ type: 'interrupt', interrupts: [INTERRUPT] })]),
      ...answers,
    ]);
    const wiring = createChatRunWiring({
      agentName: () => 'tool-runner',
      fetch: stubbed.fetch,
      conversation: () => conversation,
      onHumanRequests: (waits) => requests.push(waits),
    });
    await frames(wiring, conversation);
    await wiring.resolveToolApproval('call-refund', { decision: 'approve', remember: false });
    return { wiring, sent: stubbed.sent, conversation, requests };
  }

  test('keeps the decisions the thread still has pending, so the next send applies them', async () => {
    const { wiring, sent, conversation } = await approved([
      refusal('THREAD_BUSY', 'Thread has a run in progress'),
      parkedOn(INTERRUPT),
      ...unreadTasks(),
      stream([started('run-2'), finished(undefined, 'run-2')]),
    ]);

    await frames(wiring, conversation);
    expect(wiring.takeRefusal()).toEqual({
      code: 'THREAD_BUSY',
      message: 'Thread has a run in progress',
      resume: true,
      busy: true,
    });
    // The page reads again what the thread is waiting on, through the attach it makes on load.
    await wiring.attach(THREAD);
    await frames(wiring, conversation);
    await frames(wiring, conversation);

    const requests = mountRequests(sent);
    expect(requests.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      `POST ${AG_UI_PATH}/agents/tool-runner/run`,
      `POST ${AG_UI_PATH}/agents/tool-runner/run`,
      `GET ${AG_UI_PATH}/threads/${THREAD}/run`,
      `POST ${AG_UI_PATH}/agents/tool-runner/run`,
    ]);
    expect(inputOf(requests[3]).resume).toEqual(inputOf(requests[1]).resume);
    expect(inputOf(requests[3]).resume).toEqual([
      { interruptId: INTERRUPT.id, status: 'resolved', payload: CHAT_APPROVE },
    ]);
  });

  describe('on a round the approval has moved past (COR-1714)', () => {
    const atRound = (round: number) => ({
      ...INTERRUPT,
      metadata: { '@lostgradient/bureau': { kind: 'tool-approval', round } },
    });
    const onRound = (round: number) => ({
      interruptId: INTERRUPT.id,
      status: 'resolved',
      payload: CHAT_APPROVE,
      metadata: { '@lostgradient/bureau': { round } },
    });

    test('sends the round the approval was shown at, and decides the next round afresh', async () => {
      const conversation = appendUserMessage(empty(), 'Refund it');
      const stubbed = mount([
        stream([started(), finished({ type: 'interrupt', interrupts: [atRound(0)] })]),
        refusal('REVIEW_ROUND_CHANGED', RESUME_ROUND_CHANGED_MESSAGE),
        parkedOn(atRound(1)),
        ...unreadTasks(),
        stream([started('run-2'), finished(undefined, 'run-2')]),
      ]);
      const wiring = createChatRunWiring({
        agentName: () => 'tool-runner',
        fetch: stubbed.fetch,
        conversation: () => conversation,
      });
      await frames(wiring, conversation);
      await wiring.resolveToolApproval('call-refund', { decision: 'approve', remember: false });

      await frames(wiring, conversation);
      expect(wiring.takeRefusal()).toEqual({
        code: 'REVIEW_ROUND_CHANGED',
        message: RESUME_ROUND_CHANGED_MESSAGE,
        resume: true,
        busy: false,
      });
      // The thread is read again: the approval is at round 1, so the decision on round 0 is gone
      // and nothing is owed until the person decides the request they have not seen.
      await wiring.attach(THREAD);
      expect(wiring.owesResume()).toBe(true);
      await frames(wiring, conversation);
      expect(wiring.owesResume()).toBe(false);
      await wiring.resolveToolApproval('call-refund', { decision: 'approve', remember: false });
      await frames(wiring, conversation);

      const requests = mountRequests(stubbed.sent);
      expect(inputOf(requests[1]).resume).toEqual([onRound(0)]);
      expect(inputOf(requests[3]).resume).toEqual([onRound(1)]);
    });

    test('sends no round for an approval whose interrupt shows none', async () => {
      const { wiring, sent, conversation } = await approved([
        stream([started('run-2'), finished(undefined, 'run-2')]),
      ]);

      await frames(wiring, conversation);

      expect(inputOf(sent[1]).resume).toEqual([
        { interruptId: INTERRUPT.id, status: 'resolved', payload: CHAT_APPROVE },
      ]);
    });
  });

  describe('when the person asks to remember the approval (COR-1990)', () => {
    const settled = (fields: Record<string, unknown> = {}) => ({
      type: 'CUSTOM',
      name: 'bureau.tool-grant-settled',
      value: {
        interruptId: INTERRUPT.id,
        toolCallId: 'call-refund',
        toolName: 'issue-refund',
        runId: 'native-1',
        remembered: true,
        loosened: true,
        ...fields,
      },
    });

    async function allowed(
      interrupt: unknown,
      continuation: unknown[],
      onGrantNotLoosened: (notice: unknown) => void = () => undefined,
    ) {
      const conversation = appendUserMessage(empty(), 'Refund it');
      const stubbed = mount([
        stream([started(), finished({ type: 'interrupt', interrupts: [interrupt] })]),
        stream([started('run-2'), ...continuation, finished(undefined, 'run-2')]),
      ]);
      const wiring = createChatRunWiring({
        agentName: () => 'tool-runner',
        fetch: stubbed.fetch,
        conversation: () => conversation,
        onGrantNotLoosened,
      });
      await frames(wiring, conversation);
      await wiring.resolveToolApproval('call-refund', { decision: 'approve', remember: true });
      await frames(wiring, conversation);
      return { sent: stubbed.sent };
    }

    test('sends remember with the approve, on the round the approval was shown at', async () => {
      const { sent } = await allowed(
        { ...INTERRUPT, metadata: { '@lostgradient/bureau': { kind: 'tool-approval', round: 2 } } },
        [],
      );

      expect(inputOf(sent[1]).resume).toEqual([
        {
          interruptId: INTERRUPT.id,
          status: 'resolved',
          payload: { decision: 'approve', remember: true, decisionSurface: 'chat' },
          metadata: { '@lostgradient/bureau': { round: 2 } },
        },
      ]);
    });

    test('sends the note typed on an approval, and none when it is blank', async () => {
      for (const [reason, expected] of [
        [
          'Check the carrier first.',
          { decision: 'approve', reason: 'Check the carrier first.', decisionSurface: 'chat' },
        ],
        ['   ', CHAT_APPROVE],
      ] as const) {
        const conversation = appendUserMessage(empty(), 'Refund it');
        const stubbed = mount([
          stream([started(), finished({ type: 'interrupt', interrupts: [INTERRUPT] })]),
          stream([started('run-2'), finished(undefined, 'run-2')]),
        ]);
        const wiring = createChatRunWiring({
          agentName: () => 'tool-runner',
          fetch: stubbed.fetch,
          conversation: () => conversation,
        });
        await frames(wiring, conversation);
        await wiring.resolveToolApproval('call-refund', {
          decision: 'approve',
          reason,
          remember: false,
        });
        await frames(wiring, conversation);

        expect(inputOf(stubbed.sent[1]).resume?.[0]?.payload).toEqual(expected);
      }
    });

    test('sends no remember when the person did not ask for it', async () => {
      const { wiring, sent, conversation } = await approved([
        stream([started('run-2'), finished(undefined, 'run-2')]),
      ]);

      await frames(wiring, conversation);

      expect(inputOf(sent[1]).resume?.[0]?.payload).toEqual(CHAT_APPROVE);
    });

    test('names the grant that did not loosen the tool, once, however often the event repeats', async () => {
      const notices: unknown[] = [];
      await allowed(INTERRUPT, [settled({ loosened: false }), settled({ loosened: false })], (n) =>
        notices.push(n),
      );

      expect(notices).toEqual([
        { interruptId: INTERRUPT.id, toolName: 'issue-refund', remembered: true },
      ]);
    });

    test('says the grant was not stored when the event reports remembered false', async () => {
      const notices: unknown[] = [];
      await allowed(INTERRUPT, [settled({ remembered: false, loosened: false })], (n) =>
        notices.push(n),
      );

      expect(notices).toEqual([
        { interruptId: INTERRUPT.id, toolName: 'issue-refund', remembered: false },
      ]);
    });

    test('says nothing when the grant loosened the tool', async () => {
      const notices: unknown[] = [];
      await allowed(INTERRUPT, [settled()], (n) => notices.push(n));

      expect(notices).toEqual([]);
    });
  });

  describe('over an answer that does not fit its question (COR-1804)', () => {
    const REGION = { ...WAIT, id: 'human-wait:native-1:replicas:0', message: 'How many?' };

    async function asked() {
      let conversation = appendUserMessage(empty(), 'Scale it');
      const requests: Array<ReadonlyArray<{ interruptId: string; message: string }>> = [];
      const stubbed = mount([
        parkedOn(REGION),
        refusal('INVALID_INPUT', 'The answer to interrupt "x" does not fit its question: nope'),
        stream([started('run-2'), finished(undefined, 'run-2')]),
      ]);
      const wiring = createChatRunWiring({
        agentName: () => 'request-human-input',
        fetch: stubbed.fetch,
        conversation: () => conversation,
        onHumanRequests: (waits) => requests.push(waits),
      });
      await frames(wiring, conversation);
      return {
        wiring,
        sent: stubbed.sent,
        requests,
        type(text: string) {
          conversation = appendUserMessage(conversation, text);
          return conversation;
        },
      };
    }

    test('drops the answer, so the next message answers the question afresh and is not refused again', async () => {
      const run = await asked();
      const typedRow = run.type('three');

      await frames(run.wiring, typedRow);
      expect(run.wiring.takeRefusal()).toMatchObject({ code: 'INVALID_INPUT', resume: true });
      // Nothing is owed: repeating "three" would be refused for ever.
      expect(run.wiring.owesResume()).toBe(false);
      expect(run.wiring.takeSettledAnswerRows()).toHaveLength(1);
      // The question is asked again.
      expect(run.requests.at(-1)).toEqual([{ interruptId: REGION.id, message: REGION.message }]);

      await frames(run.wiring, run.type('3'));

      expect(inputOf(run.sent[1]).resume).toEqual([
        {
          interruptId: REGION.id,
          status: 'resolved',
          payload: { decision: 'approve', answer: 'three' },
        },
      ]);
      expect(inputOf(run.sent[2]).resume).toEqual([
        {
          interruptId: REGION.id,
          status: 'resolved',
          payload: { decision: 'approve', answer: '3' },
        },
      ]);
    });
  });

  test('keeps the decision when the request is refused as a refusal and nothing re-reads it', async () => {
    const { wiring, sent, conversation } = await approved([
      refusal('THREAD_BUSY'),
      stream([started('run-2'), finished(undefined, 'run-2')]),
    ]);

    await frames(wiring, conversation);
    await frames(wiring, conversation);

    expect(inputOf(sent[2]).resume).toEqual(inputOf(sent[1]).resume);
  });

  test('keeps none of the decisions when the approvals were applied, and the next send is a plain message', async () => {
    const { wiring, sent, conversation } = await approved([
      refusal('RUN_FAILED', 'The approval was applied, but its outcome was not written'),
      nothingToAttach(),
      stream([started('run-2'), finished(undefined, 'run-2')]),
    ]);

    await frames(wiring, conversation);
    expect(wiring.takeRefusal()).toMatchObject({ code: 'RUN_FAILED' });
    expect(await wiring.attach(THREAD)).toBeUndefined();
    await frames(wiring, appendUserMessage(conversation, 'Try again'));

    expect(inputOf(sent[3]).resume).toBeUndefined();
    expect(inputOf(sent[3]).messages.length).toBeGreaterThan(0);
  });

  test('surfaces the interrupt the client lacked, and the answer it held stays held', async () => {
    const requests: Array<ReadonlyArray<{ interruptId: string; message: string }>> = [];
    let conversation = appendUserMessage(empty(), 'Ship it');
    const stubbed = mount([
      parkedOn(WAIT),
      refusal('INTERRUPTS_UNADDRESSED', `The resume leaves interrupts unanswered: ${NEW_WAIT.id}`),
      parkedOn(WAIT, NEW_WAIT),
      ...unreadTasks(),
      stream([started('run-2'), finished(undefined, 'run-2')]),
    ]);
    const wiring = createChatRunWiring({
      agentName: () => 'asks',
      fetch: stubbed.fetch,
      conversation: () => conversation,
      onHumanRequests: (waits) => requests.push(waits),
    });
    await frames(wiring, conversation);
    conversation = appendUserMessage(conversation, 'staging');
    await frames(wiring, conversation);
    expect(wiring.takeRefusal()).toMatchObject({ code: 'INTERRUPTS_UNADDRESSED' });
    // The answer is still held, so nothing is asked again yet.
    expect(requests.at(-1)).toEqual([]);

    await wiring.attach(THREAD);
    await frames(wiring, conversation);

    // The page learns of the second question, and the first is still answered.
    expect(requests.at(-1)).toEqual([{ interruptId: NEW_WAIT.id, message: NEW_WAIT.message }]);
    conversation = appendUserMessage(conversation, 'eu');
    await frames(wiring, conversation);
    expect(inputOf(stubbed.sent.at(-1)).resume?.map((entry) => entry.interruptId)).toEqual([
      WAIT.id,
      NEW_WAIT.id,
    ]);
  });

  test('drops an answer whose question is gone from the thread, so it is not sent again', async () => {
    let conversation = appendUserMessage(empty(), 'Ship it');
    const stubbed = mount([
      parkedOn(WAIT),
      refusal('RUN_FAILED', 'The answers could not be applied'),
      nothingToAttach(),
      stream([started('run-3'), finished(undefined, 'run-3')]),
    ]);
    const wiring = createChatRunWiring({
      agentName: () => 'asks',
      fetch: stubbed.fetch,
      conversation: () => conversation,
    });
    await frames(wiring, conversation);
    conversation = appendUserMessage(conversation, 'staging');
    await frames(wiring, conversation);
    await wiring.attach(THREAD);

    await frames(wiring, appendUserMessage(conversation, 'Thanks'));

    expect(inputOf(stubbed.sent.at(-1)).resume).toBeUndefined();
  });

  test('is told apart from the refusal of a start that carried no answers', async () => {
    const conversation = appendUserMessage(empty(), 'Hello');
    const { wiring } = wiringOver([refusal('THREAD_BUSY')], () => conversation);

    await frames(wiring, conversation);

    expect(wiring.takeRefusal()).toMatchObject({ code: 'THREAD_BUSY', resume: false });
  });

  test('is not a refusal when it is a run that ended in an error', async () => {
    const conversation = appendUserMessage(empty(), 'Hello');
    const { wiring } = wiringOver(
      [
        stream([
          started(),
          {
            type: 'RUN_ERROR',
            message: 'The model failed.',
            code: 'RUN_FAILED',
            metadata: { '@lostgradient/bureau': { runId: 'native-1' } },
          },
        ]),
      ],
      () => conversation,
    );

    await frames(wiring, conversation).catch(() => undefined);

    expect(wiring.takeRefusal()).toBeUndefined();
  });
});

describe('a stop before the run’s first event', () => {
  /**
   * A mount that has admitted the request and not yet answered it: the response's body waits until
   * the test releases it, and fails when the request is aborted, as a real one would.
   */
  function heldMount(firstEvents: readonly unknown[]) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requestSignals: Array<AbortSignal | null | undefined> = [];
    const open = (init?: RequestInit): Response => {
      requestSignals.push(init?.signal);
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          init?.signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
          await held;
          for (const event of firstEvents) {
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
          }
          // A response with events is a run that goes on, until the cancel ends it. One with none
          // is over.
          if (firstEvents.length === 0) controller.close();
        },
      });
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    };
    return { open, release, requestSignals };
  }

  test('does not abort the request, and cancels the run the first event names', async () => {
    const conversation = appendUserMessage(empty(), 'Hello');
    const mounted = heldMount([started()]);
    const { wiring, sent } = wiringOver(
      [
        mounted.open,
        new Response('{"runId":"native-1","status":"aborting"}'),
        stream([{ type: 'RUN_ERROR', message: 'over', code: 'RUN_NOT_FOUND' }]),
      ],
      () => conversation,
    );
    const controller = new AbortController();
    const turn = frames(wiring, conversation, controller.signal).then(
      () => undefined,
      (error: unknown) => error,
    );
    await expectEventually(() => sent.length === 1);

    controller.abort();
    // The turn is still reading: nothing is cancelled, because nothing has named the run.
    await quietFor(10);
    expect(sent).toHaveLength(1);
    expect(mounted.requestSignals[0]?.aborted).toBe(false);
    mounted.release();
    await turn;

    expect(sent.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      `POST ${AG_UI_PATH}/agents/assistant/run`,
      `POST ${AG_UI_PATH}/runs/native-1/cancel`,
      `GET ${AG_UI_PATH}/runs/native-1`,
    ]);
  });

  test('cancels nothing when the first event is a refusal', async () => {
    const conversation = appendUserMessage(empty(), 'Hello');
    const mounted = heldMount([{ type: 'RUN_ERROR', message: 'busy', code: 'THREAD_BUSY' }]);
    const { wiring, sent } = wiringOver([mounted.open], () => conversation);
    const controller = new AbortController();
    const turn = frames(wiring, conversation, controller.signal).then(
      () => undefined,
      (error: unknown) => error,
    );
    await expectEventually(() => sent.length === 1);

    controller.abort();
    mounted.release();
    await turn;

    expect(sent).toHaveLength(1);
    expect(wiring.takeRefusal()).toMatchObject({ code: 'THREAD_BUSY' });
  });

  test('cancels nothing when the response fails with no event, and the next turn is sent', async () => {
    const conversation = appendUserMessage(empty(), 'Hello');
    const { wiring, sent } = wiringOver(
      [
        () => {
          throw new TypeError('Failed to fetch');
        },
        stream([started(), finished()]),
      ],
      () => conversation,
    );
    const controller = new AbortController();
    controller.abort();

    const failed = await frames(wiring, conversation, controller.signal).then(
      () => undefined,
      (error: unknown) => error,
    );
    await frames(wiring, conversation);

    expect(failed).toBeInstanceOf(Error);
    expect(sent.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      `POST ${AG_UI_PATH}/agents/assistant/run`,
      `POST ${AG_UI_PATH}/agents/assistant/run`,
    ]);
  });

  test('cancels nothing when the response ends with no event', async () => {
    const conversation = appendUserMessage(empty(), 'Hello');
    const mounted = heldMount([]);
    const { wiring, sent } = wiringOver([mounted.open], () => conversation);
    const controller = new AbortController();
    const turn = frames(wiring, conversation, controller.signal).then(
      () => undefined,
      (error: unknown) => error,
    );
    await expectEventually(() => sent.length === 1);

    controller.abort();
    mounted.release();
    const ended = await turn;

    // The turn ends on a response that said nothing, as a stop does, and cancels nothing.
    expect(ended).toBeInstanceOf(Error);
    expect(sent).toHaveLength(1);
  });

  test('is not waited for when the person leaves the page, which cancels nothing', async () => {
    const conversation = appendUserMessage(empty(), 'Hello');
    const mounted = heldMount([started()]);
    const { wiring, sent } = wiringOver([mounted.open], () => conversation);
    const controller = new AbortController();
    const turn = frames(wiring, conversation, controller.signal).then(
      () => undefined,
      (error: unknown) => error,
    );
    await expectEventually(() => sent.length === 1);

    wiring.detach();
    controller.abort();
    await turn;

    expect(mounted.requestSignals[0]?.aborted).toBe(true);
    expect(sent).toHaveLength(1);
  });
});

test('a late obsolete transport cannot overwrite the current native run’s recoverable asset', async () => {
  const conversation = appendUserMessage(empty(), 'Draw it');
  const native = (nativeId: string, wireId: string) => ({
    ...started(wireId),
    metadata: { '@lostgradient/bureau': { runId: nativeId } },
  });
  const asset = (assetId: string) => ({
    type: 'CUSTOM',
    name: 'bureau.asset-part',
    value: { messageId: 'reply', index: 0, assetId, mediaType: 'image/png' },
  });
  const encode = (event: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
  let oldController: ReadableStreamDefaultController<Uint8Array> | undefined;
  const { wiring } = wiringOver(
    [
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            oldController = controller;
            controller.enqueue(encode(native('old-native', 'old-wire')));
          },
        }),
      ),
      stream([
        native('current-native', 'current-wire'),
        { type: 'TEXT_MESSAGE_START', role: 'assistant', messageId: 'reply' },
        { type: 'TEXT_MESSAGE_CONTENT', messageId: 'reply', delta: 'Here.' },
        asset('current-asset'),
      ]),
      stream([
        native('current-native', 'resumed-wire'),
        { type: 'STATE_SNAPSHOT', snapshot: {} },
        { type: 'TEXT_MESSAGE_END', messageId: 'reply' },
        finished(undefined, 'resumed-wire'),
      ]),
    ],
    () => conversation,
  );
  const old = ((await wiring.transport(request(conversation))) as AsyncIterable<ChatStreamEvent>)[
    Symbol.asyncIterator
  ]();
  const opening = await old.next();
  expect(opening.value).toMatchObject({ type: 'run.started' });
  const pending = old.next();
  const oldFailure = rejectionOf(pending);
  expect(await rejectionOf(frames(wiring, conversation))).toBeInstanceOf(Error);
  expect(wiring.drainAssets()).toHaveLength(1);
  oldController!.enqueue(encode(asset('obsolete-asset')));
  oldController!.enqueue(encode(finished(undefined, 'old-wire')));
  oldController!.close();
  expect(await oldFailure).toBeInstanceOf(Error);
  await wiring.attach(THREAD);
  const recovered = await Array.fromAsync(
    guardChatStreamEvents(
      (await wiring.transport(request(conversation))) as AsyncIterable<ChatStreamEvent>,
    ),
  );
  const terminal = recovered.at(-1);
  if (terminal?.type !== 'run.completed') throw new Error('Missing completion');
  expect(terminal.conversation.messages['reply']?.metadata?.['bureau:assetParts']).toEqual([
    { index: 0, assetId: 'current-asset', mediaType: 'image/png' },
  ]);
  expect(wiring.drainAssets()).toEqual([]);
});

describe('the lines a run leaves under its messages', () => {
  const announce = (name: string, value: unknown) => ({ type: 'CUSTOM', name, value });
  const memoryWritten = announce('bureau.memory-written', {
    messageId: 'reply-1',
    recordId: 'rec-1',
    collection: 'preferences',
    class: 'episodic',
    runId: 'native-1',
    sessionId: THREAD,
  });
  const wakeup = announce('bureau.wakeup-scheduled', {
    runId: 'native-1',
    duration: '6h',
    note: 'check the deploy',
    wakeAt: 1_900_000_000_000,
  });
  const childStarted = announce('bureau.child-run-started', {
    parentRunId: 'native-1',
    childRunId: 'child-1',
    childAgentName: 'researcher',
    durable: false,
  });
  const childSettled = announce('bureau.child-run-settled', {
    childRunId: 'child-1',
    status: 'completed',
  });

  const notesOf = (conversation: ConversationHistory, id: string): unknown =>
    conversation.messages[id]?.metadata?.['cinder:notes'];

  async function completed(events: readonly unknown[]) {
    const conversation = appendUserMessage(empty(), 'Remember it');
    const { wiring } = wiringOver([stream([started(), ...events, finished()])], () => conversation);
    const result = await frames(wiring, conversation);
    const terminal = result.at(-1);
    if (terminal?.type !== 'run.completed') throw new Error('Expected a completed run.');
    return { wiring, conversation: terminal.conversation };
  }

  test.each(['completed', 'failed', 'aborted'] as const)(
    'places a child card live and settles it before the parent ends (%s)',
    async (status) => {
      const conversation = appendUserMessage(empty(), 'Remember it');
      let current = conversation;
      const snapshots: ConversationHistory[] = [];
      const stubbed = mount([
        stream([
          started(),
          childStarted,
          {
            type: 'CUSTOM',
            name: 'bureau.child-run-settled',
            value: { childRunId: 'child-1', status },
          },
          finished(),
        ]),
      ]);
      const wiring = createChatRunWiring({
        agentName: () => 'assistant',
        fetch: stubbed.fetch,
        conversation: () => current,
        onSnapshot: (next) => {
          current = next;
          snapshots.push(next);
        },
      });

      const result = await frames(wiring, conversation);
      const terminal = result.at(-1);
      if (terminal?.type !== 'run.completed') throw new Error('Expected a completed run.');
      expect(notesOf(snapshots[0]!, conversation.ids[0]!)).toMatchObject([
        { kind: 'child-run', childRunId: 'child-1', status: 'running' },
      ]);
      expect(notesOf(snapshots.at(-1)!, conversation.ids[0]!)).toMatchObject([
        { kind: 'child-run', childRunId: 'child-1', status, href: '/runs/child-1' },
      ]);
    },
  );

  test('are on the rows they belong to when the run completes, through the mapper', async () => {
    const { conversation, wiring } = await completed([
      ...text('reply-1', 'Noted.'),
      memoryWritten,
      wakeup,
      childStarted,
      childSettled,
    ]);

    expect(notesOf(conversation, 'reply-1')).toMatchObject([
      { kind: 'memory', recordId: 'rec-1', collection: 'preferences', memoryClass: 'episodic' },
      { kind: 'wakeup', wakeAt: 1_900_000_000_000, note: 'check the deploy' },
      { kind: 'child-run', childRunId: 'child-1', agentName: 'researcher', status: 'completed' },
    ]);
    // Stamped, so nothing is left for the end of the turn to stamp a second time, but a child run's
    // end: the terminal's copy of a row the page held is thrown away by the merge, so the end is
    // said again to the page's own row.
    expect(wiring.drainAssets()).toEqual([
      { kind: 'child-settled', childRunId: 'child-1', status: 'completed' },
    ]);
  });

  test('are handed over, once, when the run ended without a history to stamp them on', async () => {
    const conversation = appendUserMessage(empty(), 'Remember it');
    const { wiring } = wiringOver(
      [
        stream([
          started(),
          ...text('reply-1', 'Noted.'),
          memoryWritten,
          { type: 'RUN_ERROR', message: 'Budget exceeded: max calls 1', code: 'BUDGET_EXCEEDED' },
        ]),
      ],
      () => conversation,
    );
    await frames(wiring, conversation).catch(() => undefined);

    expect(wiring.drainAssets()).toMatchObject([{ kind: 'note', note: { kind: 'memory' } }]);
    expect(wiring.drainAssets()).toEqual([]);
  });

  test('an announcement the Bureau repeats on a second attachment to the run is one line', async () => {
    const conversation = appendUserMessage(empty(), 'Remember it');
    const { wiring } = wiringOver(
      [
        stream([started(), ...text('reply-1', 'Noted.'), memoryWritten, wakeup]),
        stream([started(), memoryWritten, wakeup, finished()]),
      ],
      () => conversation,
    );
    await frames(wiring, conversation).catch(() => undefined);
    const second = await frames(wiring, conversation);
    const terminal = second.at(-1);
    if (terminal?.type !== 'run.completed') throw new Error('Expected a completed run.');

    expect(notesOf(terminal.conversation, 'reply-1')).toHaveLength(2);
  });

  test('a reasoning block is part of the reply it came before, live', async () => {
    const { conversation } = await completed([
      { type: 'REASONING_START', messageId: 'think-1' },
      { type: 'REASONING_MESSAGE_START', messageId: 'think-1:0', role: 'reasoning' },
      {
        type: 'REASONING_MESSAGE_CONTENT',
        messageId: 'think-1:0',
        delta: 'Check the order first.',
      },
      { type: 'REASONING_MESSAGE_END', messageId: 'think-1:0' },
      { type: 'REASONING_END', messageId: 'think-1' },
      ...text('reply-1', 'Looked.'),
    ]);

    expect(conversation.messages['reply-1']?.content).toContainEqual(
      expect.objectContaining({ type: 'thinking', thinking: 'Check the order first.' }),
    );
  });
});

describe('a snapshot in the middle of a run', () => {
  test('drops the assets it holds and keeps the lines it says nothing of', async () => {
    const conversation = appendUserMessage(empty(), 'Remember it');
    const { wiring } = wiringOver(
      [
        stream([
          started(),
          {
            type: 'CUSTOM',
            name: 'bureau.asset-part',
            value: { messageId: 'reply-1', index: 1, assetId: 'asset-a', mediaType: 'image/png' },
          },
          {
            type: 'CUSTOM',
            name: 'bureau.wakeup-scheduled',
            value: { runId: 'native-1', duration: '6h', wakeAt: 1_900_000_000_000 },
          },
          { type: 'MESSAGES_SNAPSHOT', messages: [] },
          { type: 'RUN_ERROR', message: 'No.', code: 'UNKNOWN' },
        ]),
      ],
      () => conversation,
    );
    await frames(wiring, conversation).catch(() => undefined);

    expect(wiring.drainAssets()).toMatchObject([{ kind: 'note', note: { kind: 'wakeup' } }]);
  });
});

describe('what a reloaded thread says of its last run', () => {
  const taskList = (tasks: unknown[]) =>
    Response.json({
      jsonrpc: '2.0',
      id: 'bureau.tasks.list',
      result: { tasks, nextPageToken: null },
    });
  const task = (overrides: Record<string, unknown>) => ({
    id: 'task-1',
    contextId: THREAD,
    agentName: 'assistant',
    owner: 'owner',
    actor: null,
    kind: 'chat',
    origin: { kind: 'chat' },
    status: 'failed',
    finishReason: 'budget-exceeded',
    statusMessage: 'Budget exceeded: max calls 1',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:01.000Z',
    cleanup: null,
    openWaits: [],
    ...overrides,
  });
  const messages = [
    { id: 'u1', role: 'user', content: 'Look it up' },
    { id: 'a1', role: 'assistant', content: 'Looking.' },
  ];

  test('says why the last run stopped under the last message, as the live chat did', async () => {
    const { wiring, sent } = wiringOver(
      [Response.json({ threadId: THREAD, messages }), taskList([task({})])],
      empty,
    );

    const history = await wiring.history(THREAD);

    expect(sent[1]).toMatchObject({ url: '/jsonrpc', method: 'POST' });
    expect(sent[1]?.body).toMatchObject({
      method: 'bureau.tasks.list',
      params: { contextId: THREAD },
    });
    expect(history?.messages['a1']?.metadata?.['cinder:notes']).toEqual([
      {
        kind: 'stopped',
        id: 'stopped:task-1',
        reason: 'Budget exceeded: max calls 1',
        failed: true,
      },
    ]);
  });

  test('passes over the child runs of the last run to find the chat’s own', async () => {
    const { wiring } = wiringOver(
      [
        Response.json({ threadId: THREAD, messages }),
        taskList([
          task({
            id: 'child',
            origin: { kind: 'agent' },
            status: 'failed',
            statusMessage: 'child failed',
          }),
          task({ status: 'completed', finishReason: 'stop-condition', statusMessage: null }),
        ]),
      ],
      empty,
    );

    const history = await wiring.history(THREAD);

    expect(history?.messages['a1']?.metadata?.['cinder:notes']).toBeUndefined();
  });

  test('shows nothing for a run that ended its normal way, or while one is going', async () => {
    for (const status of ['completed', 'working'] as const) {
      const { wiring } = wiringOver(
        [
          Response.json({ threadId: THREAD, messages }),
          taskList([task({ status, finishReason: null, statusMessage: null })]),
        ],
        empty,
      );

      const history = await wiring.history(THREAD);

      expect(history?.messages['a1']?.metadata?.['cinder:notes']).toBeUndefined();
    }
  });

  test('is still the thread when the run’s record cannot be read', async () => {
    const { wiring } = wiringOver(
      [Response.json({ threadId: THREAD, messages }), new Response('nope', { status: 500 })],
      empty,
    );

    const history = await wiring.history(THREAD);

    expect(history?.ids).toEqual(['u1', 'a1']);
    expect(history?.messages['a1']?.metadata?.['cinder:notes']).toBeUndefined();
  });

  test('shows the memory it wrote under the reply that wrote it', async () => {
    const stored = [
      { id: 'u1', role: 'user', content: 'Remember it' },
      {
        id: 'a1',
        role: 'assistant',
        content: 'Saving.',
        toolCalls: [
          { id: 'call-1', type: 'function', function: { name: 'memory_store', arguments: '{}' } },
        ],
      },
      {
        id: 'tool-1',
        role: 'tool',
        toolCallId: 'call-1',
        content: JSON.stringify({
          stored: true,
          id: 'rec-1',
          collection: 'prefs',
          memoryClass: 'semantic',
        }),
      },
      { id: 'a2', role: 'assistant', content: 'Saved.' },
    ];
    const { wiring } = wiringOver(
      [Response.json({ threadId: THREAD, messages: stored }), taskList([])],
      empty,
    );

    const history = await wiring.history(THREAD);

    expect(history?.messages['a1']?.metadata?.['cinder:notes']).toMatchObject([
      { kind: 'memory', recordId: 'rec-1', collection: 'prefs', memoryClass: 'semantic' },
    ]);
  });

  describe('of its wakeup and its child runs (COR-1987)', () => {
    const WAKE_AT = '2099-01-01T00:00:00.000Z';
    const thread = [
      { id: 'u1', role: 'user', content: 'Dig in' },
      {
        id: 'a1',
        role: 'assistant',
        content: 'Delegating.',
        toolCalls: [
          { id: 'call-1', type: 'function', function: { name: 'delegate', arguments: '{}' } },
        ],
      },
      { id: 'tool-1', role: 'tool', toolCallId: 'call-1', content: 'ok' },
      { id: 'a2', role: 'assistant', content: 'Back.' },
      { id: 'u2', role: 'user', content: 'Now wait' },
      { id: 'a3', role: 'assistant', content: 'Sleeping.' },
    ];
    const sleeping = task({
      status: 'working',
      finishReason: null,
      statusMessage: null,
      wakeAt: WAKE_AT,
    });
    const child = task({
      id: 'child-1',
      agentName: 'researcher',
      origin: { kind: 'agent', parentRunId: 'run-0', toolCallId: 'call-1' },
      status: 'completed',
      finishReason: null,
      statusMessage: null,
    });
    const notesOn = (history: ConversationHistory | undefined, id: string) =>
      history?.messages[id]?.metadata?.['cinder:notes'];

    test('shows the wakeup it is parked on, and each child run under the reply that started it', async () => {
      const { wiring, sent } = wiringOver(
        [
          Response.json({ threadId: THREAD, messages: thread }),
          taskList([sleeping]),
          taskList([child]),
        ],
        empty,
      );

      const history = await wiring.history(THREAD);

      expect(sent[2]?.body).toMatchObject({
        method: 'bureau.tasks.list',
        params: { parentContextId: THREAD, limit: 100 },
      });
      expect(notesOn(history, 'a3')).toEqual([
        { kind: 'wakeup', id: `wakeup:task-1:${Date.parse(WAKE_AT)}`, wakeAt: Date.parse(WAKE_AT) },
      ]);
      expect(notesOn(history, 'a1')).toEqual([
        {
          kind: 'child-run',
          id: 'child:child-1',
          childRunId: 'child-1',
          agentName: 'researcher',
          status: 'completed',
          href: '/runs/child-1',
        },
      ]);
      expect(notesOn(history, 'a2')).toBeUndefined();
    });

    test('shows no wakeup for a run that has none pending', async () => {
      const { wiring } = wiringOver(
        [
          Response.json({ threadId: THREAD, messages: thread }),
          taskList([{ ...sleeping, wakeAt: null }]),
          taskList([]),
        ],
        empty,
      );

      const history = await wiring.history(THREAD);

      expect(notesOn(history, 'a3')).toBeUndefined();
    });

    test('reads every page of the child runs', async () => {
      const second = task({ ...child, id: 'child-2' });
      const { wiring, sent } = wiringOver(
        [
          Response.json({ threadId: THREAD, messages: thread }),
          taskList([sleeping]),
          Response.json({
            jsonrpc: '2.0',
            id: 'bureau.tasks.list',
            result: { tasks: [child], nextPageToken: 'page-2' },
          }),
          taskList([second]),
        ],
        empty,
      );

      const history = await wiring.history(THREAD);

      expect(sent[3]?.body).toMatchObject({ params: { pageToken: 'page-2' } });
      expect(notesOn(history, 'a1')).toMatchObject([
        { id: 'child:child-1' },
        { id: 'child:child-2' },
      ]);
    });

    test('is still the thread, with the wakeup, when the child runs cannot be read', async () => {
      const { wiring } = wiringOver(
        [
          Response.json({ threadId: THREAD, messages: thread }),
          taskList([sleeping]),
          new Response('nope', { status: 500 }),
        ],
        empty,
      );

      const history = await wiring.history(THREAD);

      expect(history?.messages['a3']).toBeDefined();
      expect(notesOn(history, 'a3')).toMatchObject([{ kind: 'wakeup' }]);
      expect(notesOn(history, 'a1')).toBeUndefined();
    });

    test('is stamped on an attach that restores the thread, from the run it attached to', async () => {
      const { wiring, sent } = wiringOver(
        [
          stream([
            started(),
            { type: 'MESSAGES_SNAPSHOT', messages: thread },
            ...text('reply-4', 'Still here.'),
          ]),
          Response.json({ jsonrpc: '2.0', id: 'bureau.tasks.get', result: sleeping }),
          taskList([child]),
        ],
        empty,
      );

      const restored = await wiring.attach(THREAD);

      expect(sent[1]?.body).toMatchObject({
        method: 'bureau.tasks.get',
        params: { taskId: 'native-1' },
      });
      expect(sent[2]?.body).toMatchObject({ params: { parentContextId: THREAD } });
      expect(notesOn(restored, 'a3')).toMatchObject([{ kind: 'wakeup' }]);
      expect(notesOn(restored, 'a1')).toMatchObject([{ kind: 'child-run', status: 'completed' }]);
    });

    test('restores nothing when the page stopped watching while its tasks were read', async () => {
      const controller = new AbortController();
      const { wiring } = wiringOver(
        [
          stream([started(), { type: 'MESSAGES_SNAPSHOT', messages: thread }]),
          () => {
            controller.abort();
            return new Response('', { status: 404 });
          },
          new Response('', { status: 404 }),
        ],
        empty,
      );

      expect(await wiring.attach(THREAD, controller.signal)).toBeUndefined();
    });

    test('is not stamped on an attach whose tasks cannot be read', async () => {
      const { wiring } = wiringOver(
        [
          stream([started(), { type: 'MESSAGES_SNAPSHOT', messages: thread }]),
          new Response('nope', { status: 500 }),
          new Response('nope', { status: 500 }),
        ],
        empty,
      );

      const restored = await wiring.attach(THREAD);

      expect(restored?.messages['a3']).toBeDefined();
      expect(notesOn(restored, 'a3')).toBeUndefined();
    });
  });
});

describe('the row a refused start was to open its turn with (COR-3678)', () => {
  const busy = () => stream([{ type: 'RUN_ERROR', code: 'INVALID_INPUT', message: 'No.' }]);

  /** Starts the same turn once for each answer, and reads what each was refused with. */
  async function startedTwice(answers: Response[]) {
    const conversation = appendUserMessage(empty(), 'Refund it');
    // Counted first: the mount takes each answer off the list as it gives it.
    const starts = answers.length;
    const stubbed = mount(answers);
    const wiring = createChatRunWiring({
      agentName: () => 'request-human-input',
      fetch: stubbed.fetch,
      conversation: () => conversation,
    });
    const openers: Array<string | undefined> = [];
    for (let start = 0; start < starts; start += 1) {
      await frames(wiring, conversation).catch(() => undefined);
      openers.push(wiring.takeRefusal()?.opener);
    }
    return { openers, row: conversation.ids.at(-1) };
  }

  test('is named when no start has been admitted with it', async () => {
    const { openers, row } = await startedTwice([busy()]);
    expect(openers).toEqual([row]);
  });

  test('is not named once a start has been admitted with it, so the refusal is shown', async () => {
    const { openers } = await startedTwice([stream([started(), finished()]), busy()]);
    expect(openers).toEqual([undefined, undefined]);
  });
});

describe('a Stop before the mount answers a start (COR-3678)', () => {
  const asked = () => appendUserMessage(empty(), 'Refund it');

  test('never issues a start that has not left', async () => {
    const conversation = asked();
    const { wiring, sent } = wiringOver([stream([started(), finished()])], () => conversation);
    const events = (await wiring.transport(
      request(conversation),
    )) as AsyncIterable<ChatStreamEvent>;

    const cut = wiring.cutStart();
    await Array.fromAsync(events).catch(() => undefined);

    expect(cut?.opener).toBe(conversation.ids.at(-1));
    expect(await cut?.went).toBe(false);
    expect(sent).toEqual([]);
  });

  test.each([
    ['taken', () => stream([started(), finished()]), true],
    ['refused', () => stream([{ type: 'RUN_ERROR', code: 'THREAD_BUSY', message: 'No.' }]), false],
    ['unanswered', () => new Response('', { status: 503 }), false],
  ] as const)('says whether the mount took one that had: %s', async (_name, answer, went) => {
    const conversation = asked();
    let cut: ReturnType<ReturnType<typeof createChatRunWiring>['cutStart']>;
    const { wiring } = wiringOver(
      [
        () => {
          cut = wiring.cutStart();
          return answer();
        },
      ],
      () => conversation,
    );

    await frames(wiring, conversation).catch(() => undefined);

    expect(await cut?.went).toBe(went);
  });

  test('has nothing to cut once the start is answered', async () => {
    const conversation = asked();
    const { wiring } = wiringOver([stream([started(), finished()])], () => conversation);

    await frames(wiring, conversation);

    expect(wiring.cutStart()).toBeUndefined();
  });
});
