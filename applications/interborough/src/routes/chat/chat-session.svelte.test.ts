/**
 * One chat session's state over stubbed Bureau requests: what a follow-up sends, what an attach
 * restores, and which approvals the conversation is waiting on.
 */
import { resolveMessageNotes, type ToolAction } from '@lostgradient/chat';
import { rejectionOf } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';

import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import type { Fetcher } from '~/src/lib/bureau-client.ts';
import { installFetchImplementation } from '~/src/lib/live-source/fetch.test-support.ts';
import { ChatSessionState } from './chat-session.svelte.ts';
import { ApprovalNotWaitingError } from './run-wiring.ts';
import { approvalLapsed } from './tool-activity.ts';

/** The text of a request's JSON body. */
function bodyText(init: RequestInit | undefined): string {
  if (typeof init?.body !== 'string') throw new Error('The request had no JSON body.');
  return init.body;
}

const THREAD = 'thread-1';
const sse = (events: readonly unknown[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });

const started = { type: 'RUN_STARTED', threadId: THREAD, runId: 'run-1' };
const finished = {
  type: 'RUN_FINISHED',
  threadId: THREAD,
  runId: 'run-1',
  outcome: { type: 'success' },
};

let restore: (() => void) | undefined;
let sessions: ChatSessionState[] = [];
afterEach(() => {
  for (const session of sessions) session.dispose();
  sessions = [];
  restore?.();
  restore = undefined;
});

function open(fetchAgUi: Fetcher): ChatSessionState {
  const session = new ChatSessionState({
    sessionId: THREAD,
    agentName: () => 'assistant',
    fetch: fetchAgUi,
  });
  sessions.push(session);
  return session;
}

async function until(condition: () => boolean): Promise<void> {
  await waitUntil(condition, { message: 'until' });
}

describe('a message', () => {
  test('is answered by the agent, and the run’s end leaves the conversation not streaming', async () => {
    const session = open(async () =>
      sse([
        started,
        { type: 'TEXT_MESSAGE_START', messageId: 'reply', role: 'assistant' },
        { type: 'TEXT_MESSAGE_CONTENT', messageId: 'reply', delta: 'Hello.' },
        { type: 'TEXT_MESSAGE_END', messageId: 'reply' },
        finished,
      ]),
    );

    await session.controller.adapter.sendMessage({ role: 'user', content: 'Hi' }, []);

    const texts = session.conversation.ids.map((id) => session.conversation.messages[id]?.content);
    expect(texts).toEqual(['Hi', 'Hello.']);
    expect(session.streaming).toBe(false);
    expect(session.failure).toBeUndefined();
  });

  test('that fails leaves the reason for a person to read, and the row failed', async () => {
    const session = open(async () =>
      sse([{ type: 'RUN_ERROR', message: 'The run could not start.', code: 'RUN_FAILED' }]),
    );

    await session.controller.adapter
      .sendMessage({ role: 'user', content: 'Hi' }, [])
      .catch(() => undefined);

    expect(session.failure).toBe('The run could not start.');
  });

  test('that a busy thread refused says so on its row alone', async () => {
    const session = open(async () =>
      sse([{ type: 'RUN_ERROR', message: 'Thread session-1 is busy.', code: 'THREAD_BUSY' }]),
    );

    await session.controller.adapter
      .sendMessage({ role: 'user', content: 'Hi' }, [])
      .catch(() => undefined);

    expect(session.failure).toBeUndefined();
    const row = Object.values(session.conversation.messages).find((m) => m.content === 'Hi');
    expect(row?.metadata['_deliveryStatus']).toBe('failed');
  });

  test('keeps a live child settlement after the session applies the stream snapshot', async () => {
    let push!: (event: unknown) => void;
    let finish!: () => void;
    const open$ = new ReadableStream<Uint8Array>({
      start(controller) {
        const encode = (event: unknown) =>
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
        push = encode;
        finish = () => {
          encode(finished);
          controller.close();
        };
        encode(started);
      },
    });
    const session = open(
      async () => new Response(open$, { headers: { 'content-type': 'text/event-stream' } }),
    );
    const turn = session.adapter.sendMessage({ role: 'user', content: 'Start the work' }, []);
    await until(() => session.streaming);

    push({
      type: 'CUSTOM',
      name: 'bureau.child-run-started',
      value: { childRunId: 'child-1', childAgentName: 'researcher' },
    });
    push({
      type: 'CUSTOM',
      name: 'bureau.child-run-settled',
      value: { childRunId: 'child-1', status: 'failed' },
    });
    const liveNotes = () =>
      session.conversation.ids.flatMap((id) => {
        const message = session.conversation.messages[id];
        return message === undefined ? [] : (resolveMessageNotes(message) ?? []);
      });
    await until(() =>
      liveNotes().some((note) => note.kind === 'child-run' && note.status === 'failed'),
    );

    expect(liveNotes()).toMatchObject([
      { kind: 'child-run', childRunId: 'child-1', status: 'failed', href: '/runs/child-1' },
    ]);
    finish();
    await turn;
  });
});

describe('a follow-up', () => {
  test('goes to the Bureau under the id of its own row, as text, while the run is going', async () => {
    const calls: Array<{
      method: string;
      params: { contextId: string; input: { id: string; payload: string } };
    }> = [];
    restore = installFetchImplementation(async (_input, init) => {
      calls.push(JSON.parse(bodyText(init)));
      return Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: { outcome: 'admitted', receipt: { id: 'row', state: 'accepted' } },
      });
    });
    let finish: (() => void) | undefined;
    const open$ = new ReadableStream<Uint8Array>({
      start(controller) {
        const encode = (event: unknown) =>
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
        encode(started);
        finish = () => {
          encode(finished);
          controller.close();
        };
      },
    });
    const session = open(
      async () => new Response(open$, { headers: { 'content-type': 'text/event-stream' } }),
    );
    const turn = session.controller.adapter.sendMessage({ role: 'user', content: 'Start' }, []);
    await until(() => session.streaming);

    await session.controller.adapter.sendRunInput?.(THREAD, { role: 'user', content: 'More' }, []);

    const followUpId = session.conversation.ids.find(
      (id) => session.conversation.messages[id]?.content === 'More',
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe('bureau.contexts.input');
    expect(calls[0]?.params).toEqual({
      contextId: THREAD,
      input: { id: followUpId!, payload: 'More' },
    });
    finish?.();
    await turn;
  });

  test('stays queued once the Bureau has accepted it, until the run’s step takes it', async () => {
    restore = installFetchImplementation(async () =>
      Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: { outcome: 'admitted', receipt: { id: 'row', state: 'accepted' } },
      }),
    );
    let announce: ((inputIds: readonly string[]) => void) | undefined;
    let finish: (() => void) | undefined;
    const open$ = new ReadableStream<Uint8Array>({
      start(controller) {
        const encode = (event: unknown) =>
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
        encode(started);
        announce = (inputIds) =>
          encode({
            type: 'CUSTOM',
            name: 'bureau.inputs-delivered',
            value: { runId: 'run-1', inputIds },
          });
        finish = () => {
          encode(finished);
          controller.close();
        };
      },
    });
    const session = open(
      async () => new Response(open$, { headers: { 'content-type': 'text/event-stream' } }),
    );
    const turn = session.controller.adapter.sendMessage({ role: 'user', content: 'Start' }, []);
    await until(() => session.streaming);
    expect(session.queuedFollowUps).toBe(0);

    await session.controller.adapter.sendRunInput?.(THREAD, { role: 'user', content: 'More' }, []);
    expect(session.queuedFollowUps).toBe(1);
    const more = session.conversation.ids.at(-1)!;
    await session.controller.adapter.sendRunInput?.(THREAD, { role: 'user', content: 'Again' }, []);
    expect(session.queuedFollowUps).toBe(2);

    announce?.([more]);
    await until(() => session.queuedFollowUps === 1);
    expect(session.conversation.messages[more]?.metadata['_deliveryStatus']).toBeUndefined();

    announce?.([session.conversation.ids.at(-1)!]);
    await until(() => session.queuedFollowUps === 0);
    finish?.();
    await turn;
    expect(session.queuedFollowUps).toBe(0);
  });

  test('Remove takes a queued follow-up back through the Bureau and out of the transcript', async () => {
    const calls: { method: string; params: unknown }[] = [];
    restore = installFetchImplementation(async (_input, init) => {
      const body = JSON.parse(bodyText(init)) as { method: string; params: unknown };
      calls.push(body);
      return Response.json({
        jsonrpc: '2.0',
        id: 1,
        result:
          body.method === 'bureau.contexts.retract'
            ? { outcome: 'retracted', receipt: { id: 'row', state: 'canceled' } }
            : { outcome: 'admitted', receipt: { id: 'row', state: 'accepted' } },
      });
    });
    let finish: (() => void) | undefined;
    const open$ = new ReadableStream<Uint8Array>({
      start(controller) {
        const encode = (event: unknown) =>
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
        encode(started);
        finish = () => {
          encode(finished);
          controller.close();
        };
      },
    });
    const session = open(
      async () => new Response(open$, { headers: { 'content-type': 'text/event-stream' } }),
    );
    const turn = session.controller.adapter.sendMessage({ role: 'user', content: 'Start' }, []);
    await until(() => session.streaming);
    await session.controller.adapter.sendRunInput?.(
      THREAD,
      { role: 'user', content: 'Then look up order 4476.' },
      [],
    );
    const id = session.conversation.ids.at(-1)!;

    await session.adapter.removeRunInput?.(id);

    expect(calls.at(-1)).toMatchObject({
      method: 'bureau.contexts.retract',
      params: { contextId: THREAD, inputId: id },
    });
    expect(session.conversation.ids).not.toContain(id);
    expect(session.queuedFollowUps).toBe(0);
    finish?.();
    await turn;
  });

  test('sent during a run stays between the replies the Bureau saw it between, after the Bureau’s snapshot', async () => {
    restore = installFetchImplementation(async () =>
      Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: { outcome: 'admitted', receipt: { id: 'row', state: 'accepted' } },
      }),
    );
    let finish: ((followUpId: string) => void) | undefined;
    const encodeTo = (controller: ReadableStreamDefaultController<Uint8Array>, event: unknown) =>
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
    const open$ = new ReadableStream<Uint8Array>({
      start(controller) {
        encodeTo(controller, started);
        for (const event of [
          { type: 'TEXT_MESSAGE_START', messageId: 'reply-0', role: 'assistant' },
          { type: 'TEXT_MESSAGE_CONTENT', messageId: 'reply-0', delta: 'First.' },
          { type: 'TEXT_MESSAGE_END', messageId: 'reply-0' },
          { type: 'TEXT_MESSAGE_START', messageId: 'reply-1', role: 'assistant' },
          { type: 'TEXT_MESSAGE_CONTENT', messageId: 'reply-1', delta: 'Second.' },
          { type: 'TEXT_MESSAGE_END', messageId: 'reply-1' },
        ])
          encodeTo(controller, event);
        finish = (followUpId) => {
          // What the Bureau holds: the follow-up arrived during the first reply and was answered by
          // the second, and the snapshot comes before the run's end.
          encodeTo(controller, {
            type: 'MESSAGES_SNAPSHOT',
            messages: [
              { id: 'start', role: 'user', content: 'Start' },
              { id: 'reply-0', role: 'assistant', content: 'First.' },
              { id: followUpId, role: 'user', content: 'More' },
              { id: 'reply-1', role: 'assistant', content: 'Second.' },
            ],
          });
          encodeTo(controller, finished);
          controller.close();
        };
      },
    });
    const session = open(
      async () => new Response(open$, { headers: { 'content-type': 'text/event-stream' } }),
    );
    const turn = session.controller.adapter.sendMessage({ role: 'user', content: 'Start' }, []);
    await until(() => session.streaming);
    await session.controller.adapter.sendRunInput?.(THREAD, { role: 'user', content: 'More' }, []);
    const followUpId = session.conversation.ids.find(
      (id) => session.conversation.messages[id]?.content === 'More',
    );

    finish?.(followUpId!);
    await turn;

    expect(
      session.conversation.ids.map((id) => session.conversation.messages[id]?.content),
    ).toEqual(['Start', 'First.', 'More', 'Second.']);
  });

  test('sends the text of a message made of parts', async () => {
    const calls: Array<{ params: { input: { payload: string } } }> = [];
    restore = installFetchImplementation(async (_input, init) => {
      calls.push(JSON.parse(bodyText(init)));
      return Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: { outcome: 'admitted', receipt: { id: 'row', state: 'accepted' } },
      });
    });
    let finish: (() => void) | undefined;
    const open$ = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(started)}\n\n`));
        finish = () => {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(finished)}\n\n`));
          controller.close();
        };
      },
    });
    const session = open(
      async () => new Response(open$, { headers: { 'content-type': 'text/event-stream' } }),
    );
    const turn = session.controller.adapter.sendMessage({ role: 'user', content: 'Start' }, []);
    await until(() => session.streaming);

    await session.controller.adapter.sendRunInput?.(
      THREAD,
      {
        role: 'user',
        content: [
          { type: 'text', text: 'One' },
          { type: 'text', text: 'Two' },
        ],
      },
      [],
    );

    expect(calls[0]?.params.input.payload).toBe('One\nTwo');
    finish?.();
    await turn;
  });
});

describe('an attach', () => {
  const snapshot = {
    type: 'MESSAGES_SNAPSHOT',
    messages: [{ id: 'user-1', role: 'user', content: 'Start the work' }],
  };

  test('restores the thread and then carries the run to its end', async () => {
    const session = open(async () =>
      sse([
        started,
        snapshot,
        { type: 'TEXT_MESSAGE_START', messageId: 'reply', role: 'assistant' },
        { type: 'TEXT_MESSAGE_CONTENT', messageId: 'reply', delta: 'Done.' },
        { type: 'TEXT_MESSAGE_END', messageId: 'reply' },
        finished,
      ]),
    );

    await session.attach();
    await until(() => !session.streaming && session.conversation.ids.length === 2);

    const texts = session.conversation.ids.map((id) => session.conversation.messages[id]?.content);
    expect(texts).toEqual(['Start the work', 'Done.']);
    expect(session.attaching).toBe(false);
  });

  const messages = [
    { id: 'u1', role: 'user', content: 'An earlier question' },
    { id: 'a1', role: 'assistant', content: 'An earlier answer.' },
  ];

  /** The mount for a thread with no run going: nothing to attach to, and its messages to read. */
  const settledThread =
    (answer: () => Response): Fetcher =>
    async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return url.endsWith('/messages')
        ? answer()
        : sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
    };

  test('restores a finished session’s whole transcript when no run is going', async () => {
    const session = open(settledThread(() => Response.json({ threadId: THREAD, messages })));

    await session.attach();

    const texts = session.conversation.ids.map((id) => session.conversation.messages[id]?.content);
    expect(texts).toEqual(['An earlier question', 'An earlier answer.']);
    expect(session.streaming).toBe(false);
    expect(session.attaching).toBe(false);
  });

  test('leaves an empty conversation for a thread the Bureau has no record of', async () => {
    const session = open(settledThread(() => Response.json({}, { status: 404 })));

    await session.attach();

    expect(session.conversation.ids).toEqual([]);
  });

  test('replaces even a row typed while the authoritative transcript was being read', async () => {
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = open(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith('/messages')) {
        return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      await held;
      return Response.json({ threadId: THREAD, messages });
    });

    const attaching = slow.attach();
    // A row appears on screen while the Bureau is still being asked.
    slow.conversation = {
      ...slow.conversation,
      ids: ['typed'],
      messages: {
        typed: {
          id: 'typed',
          role: 'user',
          content: 'Typed meanwhile',
          position: 0,
          createdAt: '2026-10-19T00:00:00.000Z',
          metadata: {},
          hidden: false,
        },
      },
    };
    release?.();
    await attaching;

    const texts = slow.conversation.ids.map((id) => slow.conversation.messages[id]?.content);
    expect(texts).toEqual(['An earlier question', 'An earlier answer.']);
  });

  test('tells the page when a run it started begins', async () => {
    let begun = 0;
    const session = new ChatSessionState({
      sessionId: THREAD,
      agentName: () => 'assistant',
      fetch: async () => sse([started, finished]),
      onRunStarted: () => {
        begun += 1;
      },
    });
    sessions.push(session);

    await session.controller.adapter.sendMessage({ role: 'user', content: 'Hi' }, []);

    expect(begun).toBe(1);
  });
});

describe('the approvals the conversation waits on', () => {
  test('are none for a conversation with no parked tool call', () => {
    const session = open(async () => sse([]));

    expect(session.approvals).toEqual([]);
  });
});

/** A fetch whose run stream starts and then waits, recording every request it is asked for. */
function runThatWaits(): { fetch: Fetcher; requests: string[]; finish: () => void } {
  const requests: string[] = [];
  let close: (() => void) | undefined;
  const fetchStub: Fetcher = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    requests.push(`${init?.method ?? 'GET'} ${url}`);
    if (!url.includes('/agents/')) return sse([{ type: 'RUN_ERROR', message: 'gone', code: 'X' }]);
    const open = new ReadableStream<Uint8Array>({
      start(controller) {
        const encode = (event: unknown) =>
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
        encode({
          ...started,
          metadata: { '@lostgradient/bureau': { runId: 'native-1', sessionId: THREAD } },
        });
        close = () => {
          encode(finished);
          controller.close();
        };
        init?.signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
      },
    });
    return new Response(open, { headers: { 'content-type': 'text/event-stream' } });
  };
  return { fetch: fetchStub, requests, finish: () => close?.() };
}

/** A session over `run`, and a promise for the moment its run has begun and is being read. */
function openOver(run: { fetch: Fetcher }) {
  let begun: (() => void) | undefined;
  const running = new Promise<void>((resolve) => {
    begun = resolve;
  });
  const session = new ChatSessionState({
    sessionId: THREAD,
    agentName: () => 'assistant',
    fetch: run.fetch,
    onRunStarted: () => begun?.(),
  });
  sessions.push(session);
  return { session, running };
}

describe('leaving the session', () => {
  test('leaves the run going, and only a stop cancels it', async () => {
    const run = runThatWaits();
    const { session, running } = openOver(run);
    const turn = session.controller.adapter
      .sendMessage({ role: 'user', content: 'Start' }, [])
      .catch(() => undefined);
    await running;

    session.dispose();
    await turn;

    expect(run.requests.filter((entry) => entry.includes('/cancel'))).toEqual([]);
  });

  test('a stop cancels the run', async () => {
    const run = runThatWaits();
    const { session, running } = openOver(run);
    const turn = session.controller.adapter
      .sendMessage({ role: 'user', content: 'Start' }, [])
      .catch(() => undefined);
    await running;

    await session.controller.stop();
    await turn;

    expect(run.requests.some((entry) => entry.includes('/cancel'))).toBe(true);
  });
});

describe('a run that waits on a person’s answer', () => {
  const wait = {
    id: 'human-wait:native-1:environment:0',
    reason: 'human-wait',
    message: 'Which environment should the release go to?',
  };

  test('shows the question, and the next message answers it and not a new run', async () => {
    const bodies: Array<{ messages: unknown[]; resume?: unknown }> = [];
    const session = open(async (_input, init) => {
      bodies.push(JSON.parse(bodyText(init)));
      return bodies.length === 1
        ? sse([started, { ...finished, outcome: { type: 'interrupt', interrupts: [wait] } }])
        : sse([
            { ...started, runId: 'run-2' },
            { ...finished, runId: 'run-2' },
          ]);
    });
    await session.controller.adapter.sendMessage({ role: 'user', content: 'Ship it' }, []);

    expect(session.humanRequests).toEqual([{ interruptId: wait.id, message: wait.message }]);
    await session.controller.adapter.sendMessage({ role: 'user', content: 'staging' }, []);

    expect(bodies[1]?.messages).toEqual([]);
    expect(bodies[1]?.resume).toEqual([
      {
        interruptId: wait.id,
        status: 'resolved',
        payload: { decision: 'approve', answer: 'staging' },
      },
    ]);
    expect(session.humanRequests).toEqual([]);
    expect(session.failure).toBeUndefined();
  });
});

describe('an attach that is still opening', () => {
  test('holds a message until it is done, so the message goes to the run the attach joins', async () => {
    const requests: string[] = [];
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const session = open(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      requests.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.includes('/threads/') && url.endsWith('/run')) {
        await held;
        return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      if (url.endsWith('/messages')) return Response.json({ threadId: THREAD, messages: [] });
      return sse([started, finished]);
    });

    const attaching = session.attach();
    const sent = session.adapter.sendMessage({ role: 'user', content: 'Hello' }, []);
    for (let turn = 0; turn < 5; turn += 1) await Bun.sleep(0);

    expect(requests.some((entry) => entry.startsWith('POST'))).toBe(false);
    release?.();
    await attaching;
    await sent;
    expect(requests.some((entry) => entry.startsWith('POST'))).toBe(true);
  });
});

describe('a failed attach', () => {
  test('is the session’s failure, not an unhandled rejection', async () => {
    const session = open(async () => {
      throw new TypeError('Failed to fetch');
    });

    await session.attach();

    expect(session.failure).toContain('Failed to fetch');
    expect(session.attaching).toBe(false);
  });
});

describe('the failure a person is told of', () => {
  const fail = () => sse([{ type: 'RUN_ERROR', message: 'The thread is busy.', code: 'X' }]);

  test('is cleared when a later turn goes through', async () => {
    let healthy = false;
    const session = open(async () => (healthy ? sse([started, finished]) : fail()));
    await session.adapter.sendMessage({ role: 'user', content: 'Hi' }, []).catch(() => undefined);
    expect(session.failure).toBe('The thread is busy.');

    healthy = true;
    await session.adapter.sendMessage({ role: 'user', content: 'Again' }, []);

    expect(session.failure).toBeUndefined();
  });

  test('is shown again when the same thing fails again after it was dismissed', async () => {
    const session = open(async () => fail());
    await session.adapter.sendMessage({ role: 'user', content: 'Hi' }, []).catch(() => undefined);

    session.dismissFailure();
    expect(session.failure).toBeUndefined();
    await session.adapter
      .sendMessage({ role: 'user', content: 'Again' }, [])
      .catch(() => undefined);

    expect(session.failure).toBe('The thread is busy.');
  });
});

/** A fetch over the mount that answers each route as `answers` says, and records what it was asked. */
function mountOver(answers: {
  start: Array<() => Response>;
  attach?: Array<() => Response>;
  history?: () => Response;
  forget?: () => Promise<void>;
}) {
  const requests: string[] = [];
  const bodies: Array<{ messages: unknown[]; resume?: Array<{ interruptId: string }> }> = [];
  const fetchStub: Fetcher = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    // The page also reads the chat's last run for why it stopped; this chat has none.
    if (url.endsWith('/jsonrpc')) {
      const body = JSON.parse(bodyText(init)) as { method?: string };
      if (body.method === 'bureau.contexts.forgetgrants') {
        await answers.forget?.();
        return Response.json({
          jsonrpc: '2.0',
          id: body.method,
          result: { forgotten: [] },
        });
      }
      return Response.json({
        jsonrpc: '2.0',
        id: 'tasks',
        result: { tasks: [], nextPageToken: null },
      });
    }
    requests.push(`${init?.method ?? 'GET'} ${url}`);
    if (url.endsWith('/messages')) {
      return answers.history?.() ?? Response.json({ threadId: THREAD, messages: [] });
    }
    if (url.includes('/threads/') && url.endsWith('/run')) {
      return (
        answers.attach?.shift()?.() ??
        sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }])
      );
    }
    bodies.push(JSON.parse(bodyText(init)));
    const answer = answers.start.shift();
    return answer === undefined ? new Response('', { status: 404 }) : answer();
  };
  return { fetch: fetchStub, requests, bodies };
}

const refusalOf =
  (code: string, message = 'No.') =>
  () =>
    sse([{ type: 'RUN_ERROR', message, code }]);
const parkedOn =
  (...interrupts: unknown[]) =>
  () =>
    sse([
      started,
      { type: 'MESSAGES_SNAPSHOT', messages: [] },
      { ...finished, outcome: { type: 'interrupt', interrupts } },
    ]);
const toolCall = [
  { type: 'TOOL_CALL_START', toolCallId: 'call-refund', toolCallName: 'issue-refund' },
  { type: 'TOOL_CALL_ARGS', toolCallId: 'call-refund', delta: '{}' },
  { type: 'TOOL_CALL_END', toolCallId: 'call-refund' },
  {
    type: 'TOOL_CALL_RESULT',
    messageId: 'result-1',
    toolCallId: 'call-refund',
    content: 'requires approval',
    role: 'tool',
  },
];
const approval = {
  id: 'approval:native-1:call-refund',
  reason: 'tool-approval',
  toolCallId: 'call-refund',
  message: 'Refund order-1001?',
};
const environment = {
  id: 'human-wait:native-1:environment:0',
  reason: 'human-wait',
  message: 'Which environment?',
};
const region = {
  id: 'human-wait:native-1:region:0',
  reason: 'human-wait',
  message: 'Which region?',
};
const second =
  (events: readonly unknown[] = []) =>
  () =>
    sse([{ ...started, runId: 'run-2' }, ...events, { ...finished, runId: 'run-2' }]);

/**
 * The thread as the mount restores it while its run is parked on {@link approval}: the call, and
 * its result waiting on a person, in the shape the Bureau writes. The action must be complete, or
 * the result is read back as a plain success and nothing is pending.
 */
const parkedThread = {
  type: 'MESSAGES_SNAPSHOT',
  messages: [
    { id: 'user-1', role: 'user', content: 'Refund it' },
    {
      id: 'step-1',
      role: 'assistant',
      toolCalls: [
        {
          id: 'call-refund',
          type: 'function',
          function: { name: 'issue-refund', arguments: '{}' },
        },
      ],
    },
    {
      id: 'result-1',
      role: 'tool',
      toolCallId: 'call-refund',
      content: 'requires approval',
      metadata: {
        'conversationalist:toolResult': {
          outcome: 'action_required',
          action: {
            type: 'approval',
            message: 'Refund order-1001?',
            risk: 'high',
            operation: { argsPreview: {}, kind: 'other' },
            policyVersion: 'policy:1',
            idempotencyKey: 'approval:refund-1001',
          },
          content: 'requires approval',
        },
      },
    },
  ],
};
/**
 * A run parked on `interrupts`, as an attach reads it: the thread with the approval pending, the
 * call it waits on streamed again for a client that did not watch it, then the interrupts.
 */
const parkedWithThread =
  (...interrupts: unknown[]) =>
  () =>
    sse([
      started,
      parkedThread,
      ...toolCall,
      { ...finished, outcome: { type: 'interrupt', interrupts } },
    ]);

describe('an attach to a run parked on an approval', () => {
  test('Ask again retries the matching expired approval with a fresh turn', async () => {
    const mountedApproval = mountOver({ start: [second()], attach: [parkedWithThread(approval)] });
    const attached = open(mountedApproval.fetch);
    await attached.attach();
    await until(() => attached.approvals.length === 1 && !attached.streaming);
    const resultId = attached.conversation.ids.find(
      (id) => attached.conversation.messages[id]?.toolResult !== undefined,
    );
    if (resultId === undefined) throw new Error('The approval result was not restored.');
    const resultRow = attached.conversation.messages[resultId]!;
    if (resultRow.toolResult?.action?.type !== 'approval')
      throw new Error('The approval action was not restored.');
    attached.conversation = {
      ...attached.conversation,
      messages: {
        ...attached.conversation.messages,
        [resultId]: {
          ...resultRow,
          toolResult: {
            ...resultRow.toolResult,
            action: { ...resultRow.toolResult.action, expiresAt: '2020-01-01T00:00:00.000Z' },
          },
        },
      },
    };

    await attached.retryExpiredApproval('call-refund', {
      tools: new Map([['issue-refund', { title: null, tier: 'read-only' }]]),
    });
    expect(mountedApproval.bodies).toHaveLength(1);
    expect(mountedApproval.bodies[0]?.messages.at(-1)).toMatchObject({ content: 'Refund it' });
  });

  test('Ask again honors a durable expiry when the action deadline is stale', async () => {
    let replaceAction: (() => Promise<void>) | undefined;
    const mountedApproval = mountOver({
      start: [second()],
      attach: [parkedWithThread(approval)],
      forget: async () => replaceAction?.(),
    });
    const attached = open(mountedApproval.fetch);
    await attached.attach();
    await until(() => attached.approvals.length === 1);
    const resultId = attached.conversation.ids.find(
      (id) => attached.conversation.messages[id]?.toolResult !== undefined,
    );
    if (resultId === undefined) throw new Error('The approval result was not restored.');
    const resultRow = attached.conversation.messages[resultId]!;
    if (resultRow.toolResult?.action?.type !== 'approval')
      throw new Error('The approval action was not restored.');
    attached.conversation = {
      ...attached.conversation,
      messages: {
        ...attached.conversation.messages,
        [resultId]: {
          ...resultRow,
          toolResult: {
            ...resultRow.toolResult,
            action: { ...resultRow.toolResult.action, expiresAt: '2999-01-01T00:00:00.000Z' },
          },
        },
      },
    };
    replaceAction = async () => {
      attached.conversation = {
        ...attached.conversation,
        messages: {
          ...attached.conversation.messages,
          [resultId]: {
            ...attached.conversation.messages[resultId]!,
            toolResult: {
              ...attached.conversation.messages[resultId]!.toolResult!,
              action: {
                ...attached.conversation.messages[resultId]!.toolResult!.action!,
                idempotencyKey: 'approval:replacement',
              } as Extract<ToolAction, { type: 'approval' }>,
            },
          },
        },
      };
    };
    restore = installFetchImplementation(async (_input, init) => {
      const body = JSON.parse(bodyText(init)) as { method?: string };
      if (body.method !== 'bureau.contexts.forgetgrants')
        return Response.json({ jsonrpc: '2.0', id: body.method, result: { forgotten: [] } });
      await replaceAction?.();
      return Response.json({
        jsonrpc: '2.0',
        id: body.method,
        result: { forgotten: [] },
      });
    });

    await attached.retryExpiredApproval('call-refund', {
      tools: new Map([['issue-refund', { title: null, tier: 'mutating' }]]),
      expiredAt: Date.now() - 1,
    });
    expect(mountedApproval.bodies).toHaveLength(0);
  });

  test('does not retry when the same result row advances to a new approval round while forgetting grants', async () => {
    let signalForget!: () => void;
    const forgetEntered = new Promise<void>((resolve) => {
      signalForget = resolve;
    });
    let releaseForget!: () => void;
    const forgetStarted = new Promise<void>((resolve) => {
      releaseForget = resolve;
    });
    let replaceAction: (() => void) | undefined;
    const mountedApproval = mountOver({
      start: [second()],
      attach: [parkedWithThread(approval)],
    });
    const attached = open(mountedApproval.fetch);
    await attached.attach();
    await until(() => attached.approvals.length === 1 && !attached.streaming);
    const resultId = attached.conversation.ids.find(
      (id) => attached.conversation.messages[id]?.toolResult !== undefined,
    );
    if (resultId === undefined) throw new Error('The approval result was not restored.');
    restore = installFetchImplementation(async (_input, init) => {
      const body = JSON.parse(bodyText(init)) as { method?: string };
      if (body.method !== 'bureau.contexts.forgetgrants')
        return Response.json({ jsonrpc: '2.0', id: body.method, result: { forgotten: [] } });
      signalForget();
      await forgetStarted;
      replaceAction?.();
      return Response.json({
        jsonrpc: '2.0',
        id: body.method,
        result: { forgotten: [] },
      });
    });
    const retry = attached.retryExpiredApproval('call-refund', {
      tools: new Map([['issue-refund', { title: null, tier: 'mutating' }]]),
      expiredAt: Date.now() - 1,
    });
    await forgetEntered;
    replaceAction = () => {
      attached.conversation = {
        ...attached.conversation,
        messages: {
          ...attached.conversation.messages,
          [resultId]: {
            ...attached.conversation.messages[resultId]!,
            metadata: { '@lostgradient/bureau': { round: 2 } },
          },
        },
      };
    };
    releaseForget();
    await retry;

    expect(mountedApproval.bodies).toHaveLength(0);
    expect(attached.conversation.messages[resultId]?.metadata).toEqual({
      '@lostgradient/bureau': { round: 2 },
    });
  });

  test('does not retry a missing, invalid, or future approval deadline', async () => {
    const mountedApproval = mountOver({ start: [second()], attach: [parkedWithThread(approval)] });
    const attached = open(mountedApproval.fetch);
    await attached.attach();
    await until(() => attached.approvals.length === 1);
    const resultId = attached.conversation.ids.find(
      (id) => attached.conversation.messages[id]?.toolResult !== undefined,
    );
    if (resultId === undefined) throw new Error('The approval result was not restored.');
    const resultRow = attached.conversation.messages[resultId]!;
    if (resultRow.toolResult?.action?.type !== 'approval')
      throw new Error('The approval action was not restored.');
    for (const expiresAt of [undefined, 'not-a-date', '2999-01-01T00:00:00.000Z'] as const) {
      attached.conversation = {
        ...attached.conversation,
        messages: {
          ...attached.conversation.messages,
          [resultId]: {
            ...resultRow,
            toolResult: {
              ...resultRow.toolResult,
              action: {
                ...resultRow.toolResult.action,
                ...(expiresAt === undefined ? {} : { expiresAt }),
              },
            },
          },
        },
      };
      await attached.retryExpiredApproval('call-refund', {
        tools: new Map([['issue-refund', { title: null, tier: 'read-only' }]]),
      });
    }
    await attached.retryExpiredApproval('different-call', {
      tools: new Map([['issue-refund', { title: null, tier: 'read-only' }]]),
    });
    expect(mountedApproval.bodies).toHaveLength(0);
  });

  test('shows the approval, and deciding it sends the decision as the run’s resume', async () => {
    const mounted = mountOver({ start: [second()], attach: [parkedWithThread(approval)] });
    const session = open(mounted.fetch);
    await session.attach();
    await until(() => !session.streaming && session.approvals.length === 1);

    await session.controller.adapter.resolveToolApproval?.('call-refund', {
      decision: 'approve',
      remember: false,
    });

    expect(mounted.bodies).toHaveLength(1);
    expect(mounted.bodies[0]?.resume?.map((entry) => entry.interruptId)).toEqual([approval.id]);
    expect(session.failure).toBeUndefined();
  });
});

describe('a run that waits on several questions', () => {
  function sessionWaitingOn(...interrupts: unknown[]) {
    const mounted = mountOver({
      start: [
        () => sse([started, { ...finished, outcome: { type: 'interrupt', interrupts } }]),
        second(),
      ],
    });
    return { mounted, session: open(mounted.fetch) };
  }

  test('holds each answer typed, shows the next question, and sends one resume for all of them', async () => {
    const { mounted, session } = sessionWaitingOn(environment, region);
    await session.controller.adapter.sendMessage({ role: 'user', content: 'Ship it' }, []);
    expect(session.humanRequests.map((request) => request.interruptId)).toEqual([
      environment.id,
      region.id,
    ]);

    await session.adapter.sendMessage({ role: 'user', content: 'staging' }, []);

    // The first answer is a row in the transcript, and nothing was sent for it.
    expect(mounted.bodies).toHaveLength(1);
    expect(session.humanRequests.map((request) => request.interruptId)).toEqual([region.id]);
    const typed = () =>
      session.conversation.ids
        .map((id) => session.conversation.messages[id]?.content)
        .filter((content) => content === 'staging' || content === 'eu');
    expect(typed()).toEqual(['staging']);

    await session.adapter.sendMessage({ role: 'user', content: 'eu' }, []);

    expect(mounted.bodies).toHaveLength(2);
    expect(mounted.bodies[1]?.messages).toEqual([]);
    expect(mounted.bodies[1]?.resume?.map((entry) => entry.interruptId)).toEqual([
      environment.id,
      region.id,
    ]);
    expect(session.humanRequests).toEqual([]);
    expect(session.failure).toBeUndefined();
  });
});

describe('a run that waits on a question and an approval', () => {
  const parked =
    (...interrupts: unknown[]) =>
    () =>
      sse([started, ...toolCall, { ...finished, outcome: { type: 'interrupt', interrupts } }]);

  test('holds the answer typed while the approval waits, and one resume carries both once it is decided', async () => {
    const mounted = mountOver({ start: [parked(environment, approval), second()] });
    const session = open(mounted.fetch);
    await session.controller.adapter.sendMessage({ role: 'user', content: 'Ship it' }, []);
    expect(session.approvals).toHaveLength(1);

    await session.adapter.sendMessage({ role: 'user', content: 'staging' }, []);
    expect(session.failure).toBeUndefined();
    expect(mounted.bodies).toHaveLength(1);
    expect(session.humanRequests).toEqual([]);

    await session.controller.adapter.resolveToolApproval?.('call-refund', {
      decision: 'approve',
      remember: false,
    });

    expect(mounted.bodies).toHaveLength(2);
    expect(mounted.bodies[1]?.resume?.map((entry) => entry.interruptId)).toEqual([
      environment.id,
      approval.id,
    ]);
    expect(session.failure).toBeUndefined();
  });

  test('holds the decision until the question is answered, and the answer then sends both', async () => {
    const mounted = mountOver({ start: [parked(environment, approval), second()] });
    const session = open(mounted.fetch);
    await session.controller.adapter.sendMessage({ role: 'user', content: 'Ship it' }, []);

    await session.controller.adapter.resolveToolApproval?.('call-refund', {
      decision: 'approve',
      remember: false,
    });
    expect(mounted.bodies).toHaveLength(1);
    expect(session.streaming).toBe(false);
    expect(session.failure).toBeUndefined();
    expect(session.humanRequests.map((request) => request.interruptId)).toEqual([environment.id]);

    await session.adapter.sendMessage({ role: 'user', content: 'staging' }, []);

    expect(mounted.bodies).toHaveLength(2);
    expect(mounted.bodies[1]?.resume?.map((entry) => entry.interruptId)).toEqual([
      environment.id,
      approval.id,
    ]);
  });
});

describe('a resume the mount refused', () => {
  const parked =
    (...interrupts: unknown[]) =>
    () =>
      sse([started, ...toolCall, { ...finished, outcome: { type: 'interrupt', interrupts } }]);

  /** A session whose run stopped on an approval, and the decision on it, over what the mount answers next. */
  async function approvedWith(
    answers: Parameters<typeof mountOver>[0]['start'],
    attach: Array<() => Response>,
    history?: () => Response,
  ) {
    const mounted = mountOver({
      start: [parked(approval), ...answers],
      attach,
      ...(history === undefined ? {} : { history }),
    });
    const session = open(mounted.fetch);
    await session.controller.adapter.sendMessage({ role: 'user', content: 'Refund it' }, []);
    await session.controller.adapter
      .resolveToolApproval?.('call-refund', { decision: 'approve', remember: false })
      .catch(() => undefined);
    // The refusal is answered by reading the thread again, and a message waits for that.
    await until(
      () =>
        mounted.requests.some((entry) => entry.includes('/threads/')) &&
        !session.attaching &&
        !session.streaming,
    );
    return { mounted, session };
  }

  test('for a busy thread shows no failure, keeps the decision, and the next send applies it', async () => {
    const { mounted, session } = await approvedWith(
      [refusalOf('THREAD_BUSY', 'Thread has a run in progress'), second(), second()],
      [parkedOn(approval)],
    );

    expect(session.failure).toBeUndefined();
    await session.adapter.sendMessage({ role: 'user', content: 'Go on' }, []);

    // The decision is sent again first, and the message after it as a start of its own.
    expect(mounted.bodies).toHaveLength(4);
    expect(mounted.bodies[2]?.resume).toEqual(mounted.bodies[1]?.resume);
    expect(mounted.bodies[3]?.resume).toBeUndefined();
    expect(session.failure).toBeUndefined();
  });

  test('for a busy thread whose reread still shows the approval pending, the next send applies the decision', async () => {
    const { mounted, session } = await approvedWith(
      [refusalOf('THREAD_BUSY', 'Thread has a run in progress'), second(), second()],
      [parkedWithThread(approval)],
    );

    await session.adapter.sendMessage({ role: 'user', content: 'Go on' }, []);

    expect(mounted.bodies).toHaveLength(4);
    expect(mounted.bodies[2]?.resume).toEqual(mounted.bodies[1]?.resume);
    expect(mounted.bodies[3]?.resume).toBeUndefined();
    expect(session.failure).toBeUndefined();
  });

  test('keeps a genuinely new approval pending after authoritative refresh', async () => {
    const freshCallId = 'call-refund-fresh';
    const freshHistory = parkedThread.messages.map((message) => {
      if (message.role === 'assistant') {
        return {
          ...message,
          id: 'step-fresh',
          toolCalls: message.toolCalls?.map((call) => ({ ...call, id: freshCallId })),
        };
      }
      if (message.role === 'tool') {
        return {
          ...message,
          id: 'result-fresh',
          toolCallId: freshCallId,
          metadata: {
            ...message.metadata,
            'conversationalist:toolResult': {
              ...message.metadata?.['conversationalist:toolResult'],
              action: {
                ...message.metadata?.['conversationalist:toolResult']?.action,
                idempotencyKey: 'approval:refund-fresh',
              },
            },
          },
        };
      }
      return message;
    });
    const { mounted, session } = await approvedWith(
      [refusalOf('THREAD_BUSY', 'Thread has a run in progress'), second(), second()],
      [parkedWithThread(approval)],
      () => Response.json({ threadId: THREAD, messages: freshHistory }),
    );

    expect(
      await rejectionOf(session.adapter.sendMessage({ role: 'user', content: 'Go on' }, [])),
    ).toEqual(new Error('Cannot start a new turn while tool approval is pending'));
    expect(mounted.bodies).toHaveLength(3);
  });

  test('does not admit a new turn when authoritative refresh fails after the owed resume', async () => {
    const mounted = mountOver({
      start: [parked(approval), refusalOf('THREAD_BUSY', 'Thread has a run in progress'), second()],
      attach: [parkedOn(approval)],
      history: () => {
        throw new Error('history unavailable');
      },
    });
    const session = open(mounted.fetch);
    await session.adapter.sendMessage({ role: 'user', content: 'Refund it' }, []);
    await session.adapter
      .resolveToolApproval?.('call-refund', { decision: 'approve', remember: false })
      .catch(() => undefined);
    await until(() => !session.attaching && !session.streaming);

    expect(
      await rejectionOf(session.adapter.sendMessage({ role: 'user', content: 'Go on' }, [])),
    ).toEqual(new Error('history unavailable'));
    expect(mounted.bodies).toHaveLength(3);
  });

  test('does not admit a new turn when authoritative refresh has no history', async () => {
    const mounted = mountOver({
      start: [parked(approval), refusalOf('THREAD_BUSY', 'Thread has a run in progress'), second()],
      attach: [parkedOn(approval)],
      history: () => new Response('', { status: 404 }),
    });
    const session = open(mounted.fetch);
    await session.adapter.sendMessage({ role: 'user', content: 'Refund it' }, []);
    await session.adapter
      .resolveToolApproval?.('call-refund', { decision: 'approve', remember: false })
      .catch(() => undefined);
    await until(() => !session.attaching && !session.streaming);

    expect(
      await rejectionOf(session.adapter.sendMessage({ role: 'user', content: 'Go on' }, [])),
    ).toEqual(new Error(CHAT_COPY.answersNotApplied));
    expect(mounted.bodies).toHaveLength(3);
  });

  test('that failed after the approvals were applied tells the person, keeps no decision, and the next send is a plain message', async () => {
    const { mounted, session } = await approvedWith(
      [
        refusalOf('RUN_FAILED', 'The approval was applied, but its outcome was not written'),
        second(),
      ],
      [],
    );

    expect(session.failure).toBe('The approval was applied, but its outcome was not written');
    await session.adapter.sendMessage({ role: 'user', content: 'Continue' }, []);

    expect(mounted.bodies[2]?.resume).toBeUndefined();
    expect(mounted.bodies[2]?.messages.length).toBeGreaterThan(0);
  });

  test('that failed while an attempt is still applying it shows no failure and keeps the decision', async () => {
    const { mounted, session } = await approvedWith(
      [
        refusalOf(
          'RUN_FAILED',
          'An earlier attempt at this resume is still being applied; try again shortly',
        ),
        second(),
        second(),
      ],
      [parkedOn(approval)],
    );

    expect(session.failure).toBeUndefined();
    await session.adapter.sendMessage({ role: 'user', content: 'Go on' }, []);

    expect(mounted.bodies[2]?.resume).toEqual(mounted.bodies[1]?.resume);
  });

  test('that left an interrupt unanswered shows the failure and surfaces the question the page lacked', async () => {
    const { session } = await approvedWith(
      [
        refusalOf(
          'INTERRUPTS_UNADDRESSED',
          `The resume leaves interrupts unanswered: ${environment.id}`,
        ),
      ],
      [parkedOn(approval, environment)],
    );
    await until(() => session.humanRequests.length > 0);

    expect(session.failure).toContain('interrupts unanswered');
    expect(session.humanRequests).toEqual([
      { interruptId: environment.id, message: environment.message },
    ]);
  });
});

describe('a stop before the run’s first event', () => {
  /** A mount that has admitted the start and not yet answered it, until the test lets it. */
  function heldMount(first: unknown) {
    const requests: string[] = [];
    const signals: Array<AbortSignal | null | undefined> = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchStub: Fetcher = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      requests.push(`${init?.method ?? 'GET'} ${url}`);
      if (!url.includes('/agents/')) {
        return url.includes('/runs/')
          ? sse([{ type: 'RUN_ERROR', message: 'over', code: 'RUN_NOT_FOUND' }])
          : sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      signals.push(init?.signal);
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          init?.signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
          await held;
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(first)}\n\n`));
          if ((first as { type: string }).type === 'RUN_ERROR') controller.close();
        },
      });
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    };
    return { fetch: fetchStub, requests, signals, release };
  }

  const named = {
    ...started,
    metadata: { '@lostgradient/bureau': { runId: 'native-1', sessionId: THREAD } },
  };

  test('keeps the turn going until the first event, then cancels the run it names, with no failure shown', async () => {
    const mounted = heldMount(named);
    const session = open(mounted.fetch);
    const turn = session.adapter
      .sendMessage({ role: 'user', content: 'Start' }, [])
      .catch(() => undefined);
    await until(() => mounted.signals.length === 1);

    const stopped = session.controller.stop();
    await quietFor(10);

    // The request was not aborted, and the page still holds the turn: nothing can be sent yet.
    expect(mounted.signals[0]?.aborted).toBe(false);
    expect(session.streaming).toBe(true);
    expect(mounted.requests.some((entry) => entry.includes('/cancel'))).toBe(false);

    mounted.release();
    await stopped;
    await turn;

    expect(mounted.requests.filter((entry) => entry.includes('/cancel'))).toEqual([
      'POST /bureau/ag-ui/runs/native-1/cancel',
    ]);
    expect(session.streaming).toBe(false);
    expect(session.failure).toBeUndefined();
  });

  test('cancels nothing when the first event is a refusal, and the page can send again', async () => {
    const mounted = heldMount({ type: 'RUN_ERROR', message: 'busy', code: 'THREAD_BUSY' });
    const session = open(mounted.fetch);
    const turn = session.adapter
      .sendMessage({ role: 'user', content: 'Start' }, [])
      .catch(() => undefined);
    await until(() => mounted.signals.length === 1);

    const stopped = session.controller.stop();
    mounted.release();
    await stopped;
    await turn;

    expect(mounted.requests.some((entry) => entry.includes('/cancel'))).toBe(false);
    expect(session.streaming).toBe(false);
    expect(session.failure).toBeUndefined();
  });

  test('cancels nothing when the response fails with no event, and leaves the page usable', async () => {
    let calls = 0;
    const requests: string[] = [];
    const session = open(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      requests.push(`${init?.method ?? 'GET'} ${url}`);
      if (!url.includes('/agents/')) {
        return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      calls += 1;
      if (calls === 1) throw new TypeError('Failed to fetch');
      return sse([started, finished]);
    });
    const turn = session.adapter
      .sendMessage({ role: 'user', content: 'Start' }, [])
      .catch(() => undefined);
    const stopped = session.controller.stop();
    await stopped;
    await turn;

    expect(requests.some((entry) => entry.includes('/cancel'))).toBe(false);
    expect(session.streaming).toBe(false);

    await session.adapter.sendMessage({ role: 'user', content: 'Again' }, []);

    expect(calls).toBe(2);
    expect(session.streaming).toBe(false);
  });
});

describe('a follow-up sent on a page that joined the run', () => {
  const contents = (session: ChatSessionState): string[] =>
    session.conversation.ids.map((id) => {
      const content = session.conversation.messages[id]?.content;
      return typeof content === 'string' ? content : '';
    });
  const idOf = (session: ChatSessionState, content: string) =>
    session.conversation.ids.find((id) => session.conversation.messages[id]?.content === content)!;
  const row = (id: string, role: 'user' | 'assistant', content: string) => ({ id, role, content });
  const reply = (id: string, delta: string) => [
    { type: 'TEXT_MESSAGE_START', messageId: id, role: 'assistant' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: id, delta },
    { type: 'TEXT_MESSAGE_END', messageId: id },
  ];

  /** A stream the test writes to as the Bureau would, and closes when the run ends. */
  function liveStream() {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(opened) {
        controller = opened;
      },
    });
    return {
      body,
      write: (...events: unknown[]) => {
        for (const event of events)
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
      },
      close: () => controller.close(),
    };
  }

  function admitFollowUps(): void {
    restore = installFetchImplementation(async () =>
      Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: { outcome: 'admitted', receipt: { id: 'row', state: 'accepted' } },
      }),
    );
  }

  function openOn(stream: ReturnType<typeof liveStream>): ChatSessionState {
    return open(
      async () => new Response(stream.body, { headers: { 'content-type': 'text/event-stream' } }),
    );
  }

  // The peer stream sends no text events, so no row this turn streamed is on screen when the run
  // ends, and the run's end has only the opening snapshot's rows to place the follow-up among.
  test('stays between the replies the Bureau saw it between, with nothing streamed', async () => {
    admitFollowUps();
    const stream = liveStream();
    const session = openOn(stream);
    stream.write(started, {
      type: 'MESSAGES_SNAPSHOT',
      messages: [row('u1', 'user', 'Start'), row('r0', 'assistant', 'First.')],
    });
    await session.attach();
    await until(() => session.streaming && contents(session).join() === 'Start,First.');

    await session.controller.adapter.sendRunInput?.(THREAD, { role: 'user', content: 'More' }, []);
    stream.write(
      {
        type: 'MESSAGES_SNAPSHOT',
        messages: [
          row('u1', 'user', 'Start'),
          row('r0', 'assistant', 'First.'),
          row(idOf(session, 'More'), 'user', 'More'),
          row('r1', 'assistant', 'Second.'),
        ],
      },
      finished,
    );
    stream.close();
    await until(() => !session.streaming);

    expect(contents(session)).toEqual(['Start', 'First.', 'More', 'Second.']);
  });

  test('keeps two follow-ups in the order the Bureau saw them, with nothing streamed', async () => {
    admitFollowUps();
    const stream = liveStream();
    const session = openOn(stream);
    stream.write(started, { type: 'MESSAGES_SNAPSHOT', messages: [row('u1', 'user', 'Start')] });
    await session.attach();
    await until(() => session.streaming && contents(session).join() === 'Start');

    await session.controller.adapter.sendRunInput?.(THREAD, { role: 'user', content: 'More' }, []);
    await session.controller.adapter.sendRunInput?.(THREAD, { role: 'user', content: 'Again' }, []);
    stream.write(
      {
        type: 'MESSAGES_SNAPSHOT',
        messages: [
          row('u1', 'user', 'Start'),
          row(idOf(session, 'More'), 'user', 'More'),
          row('r0', 'assistant', 'First.'),
          row(idOf(session, 'Again'), 'user', 'Again'),
          row('r1', 'assistant', 'Second.'),
        ],
      },
      finished,
    );
    stream.close();
    await until(() => !session.streaming);

    expect(contents(session)).toEqual(['Start', 'More', 'First.', 'Again', 'Second.']);
  });

  test('stays between the replies it was sent between when the page started the run', async () => {
    admitFollowUps();
    const stream = liveStream();
    const session = openOn(stream);
    const turn = session.controller.adapter.sendMessage({ role: 'user', content: 'Start' }, []);
    stream.write(started, ...reply('r0', 'First.'));
    await until(() => session.streaming && contents(session).includes('First.'));

    await session.controller.adapter.sendRunInput?.(THREAD, { role: 'user', content: 'More' }, []);
    await session.controller.adapter.sendRunInput?.(THREAD, { role: 'user', content: 'Again' }, []);
    stream.write(...reply('r1', 'Second.'), ...reply('r2', 'Third.'), {
      type: 'MESSAGES_SNAPSHOT',
      messages: [
        row(idOf(session, 'Start'), 'user', 'Start'),
        row('r0', 'assistant', 'First.'),
        row(idOf(session, 'More'), 'user', 'More'),
        row('r1', 'assistant', 'Second.'),
        row(idOf(session, 'Again'), 'user', 'Again'),
        row('r2', 'assistant', 'Third.'),
      ],
    });
    stream.write(finished);
    stream.close();
    await turn;

    expect(contents(session)).toEqual(['Start', 'First.', 'More', 'Second.', 'Again', 'Third.']);
  });

  test('stays between the replies it was sent between when the page started the run, with one follow-up', async () => {
    admitFollowUps();
    const stream = liveStream();
    const session = openOn(stream);
    const turn = session.controller.adapter.sendMessage({ role: 'user', content: 'Start' }, []);
    const startId = idOf(session, 'Start');
    stream.write(started, ...reply('r0', 'First.'));
    await until(() => session.streaming && contents(session).includes('First.'));

    await session.controller.adapter.sendRunInput?.(THREAD, { role: 'user', content: 'More' }, []);
    stream.write(...reply('r1', 'Second.'), {
      type: 'MESSAGES_SNAPSHOT',
      messages: [
        row(startId, 'user', 'Start'),
        row('r0', 'assistant', 'First.'),
        row(idOf(session, 'More'), 'user', 'More'),
        row('r1', 'assistant', 'Second.'),
      ],
    });
    stream.write(finished);
    stream.close();
    await turn;

    expect(contents(session)).toEqual(['Start', 'First.', 'More', 'Second.']);
  });
});

// COR-2438: the banner read "The agent did not answer" over "No approval is waiting for this tool
// call." while the card under it still offered Approve and Deny, and Approve did nothing.
describe('a decision on an approval that is no longer waiting', () => {
  test('says so in one sentence in place of any failure, and reads the chat again', async () => {
    const mounted = mountOver({
      start: [],
      // Nothing is going on the thread, and nothing waits: the run that asked has stopped.
      history: () => Response.json({ threadId: THREAD, messages: parkedThread.messages }),
    });
    const session = open(mounted.fetch);
    await session.attach();
    await until(() => session.approvals.length === 1 && !session.attaching);
    // The page reads what the run waits on, and the parked call is not among it.
    expect(session.waitingApprovals).toEqual(new Set());
    const entry = { state: 'needs-you' as const, decision: undefined, callId: 'call-refund' };
    const known = () => ({
      waiting: session.waitingApprovals,
      refused: session.refusedApprovals,
      reviewed: new Set<string>(),
      settled: true,
    });
    expect(approvalLapsed(entry, known())).toBe(true);
    session.failure = 'The run failed.';
    const reads = mounted.requests.filter((request) => request.endsWith('/messages')).length;

    const refused = await session.controller.adapter
      .resolveToolApproval?.('call-refund', { decision: 'approve', remember: false })
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    expect(refused).toBeInstanceOf(ApprovalNotWaitingError);
    expect(session.approvalNotice).toBe(CHAT_COPY.approval.notWaiting);
    expect(session.failure).toBeUndefined();
    // Nothing was sent, and the thread is read again so the card shows what became of it.
    expect(mounted.bodies).toHaveLength(0);
    await until(
      () =>
        mounted.requests.filter((request) => request.endsWith('/messages')).length > reads &&
        !session.attaching,
    );
    expect(session.refusedApprovals.has('call-refund')).toBe(true);
    // Refused, it offers no decision even where the Bureau still says the run is parked on input.
    expect(approvalLapsed(entry, { ...known(), parked: true })).toBe(true);
    // The next turn begins with nothing said.
    session.dismissFailure();
    expect(session.approvalNotice).toBeUndefined();
  });

  test('is told apart from an approval still waiting, and from one that is being read', () => {
    const entry = { state: 'needs-you' as const, decision: undefined, callId: 'call-refund' };
    const none = new Set<string>();
    const read = { waiting: none, reviewed: none, settled: true };
    expect(approvalLapsed(entry, { ...read, waiting: new Set(['call-refund']) })).toBe(false);
    expect(approvalLapsed(entry, { ...read, waiting: undefined })).toBe(false);
    // The Bureau's pending reviews, which the chat list reads, still hold it, or are not read yet.
    expect(approvalLapsed(entry, { ...read, reviewed: new Set(['call-refund']) })).toBe(false);
    expect(approvalLapsed(entry, { ...read, reviewed: undefined })).toBe(false);
    expect(approvalLapsed(entry, { ...read, settled: false })).toBe(false);
    expect(approvalLapsed(entry, { ...read, parked: true })).toBe(false);
    expect(approvalLapsed({ ...entry, state: 'done' }, read)).toBe(false);
    expect(approvalLapsed(entry, read)).toBe(true);
  });
});
