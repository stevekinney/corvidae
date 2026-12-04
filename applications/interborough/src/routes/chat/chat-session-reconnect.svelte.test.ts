import { rejectionOf } from '@lostgradient/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, expect, jest, spyOn, test } from 'bun:test';
import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import type { Fetcher } from '~/src/lib/bureau-client.ts';
import { settle } from '~/src/lib/fake-timers.test-support.ts';
import { ChatSessionState } from './chat-session.svelte.ts';

const sessions: ChatSessionState[] = [];
afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
  jest.restoreAllMocks();
  jest.useRealTimers();
});
const open = (fetch: Fetcher, options: { readonly readOnly?: boolean } = {}) => {
  const session = new ChatSessionState({
    sessionId: 'thread',
    agentName: () => 'assistant',
    fetch,
    ...options,
  });
  sessions.push(session);
  return session;
};
const encoded = (event: unknown, id?: string) =>
  new TextEncoder().encode(
    `${id === undefined ? '' : `id: ${id}\n`}data: ${JSON.stringify(event)}\n\n`,
  );
const started = { type: 'RUN_STARTED', threadId: 'thread', runId: 'run' };
const state = { type: 'STATE_SNAPSHOT', snapshot: {} };

test('retries exponential delays through eight consecutive failures and caps the delay', async () => {
  jest.useFakeTimers();
  const scheduled = spyOn(globalThis, 'setTimeout');
  let calls = 0;
  const session = open(async () => {
    calls += 1;
    throw new TypeError('offline');
  });
  expect(await session.attach()).toBe(false);
  expect(calls).toBe(1);
  for (const delay of [500, 1000, 2000, 4000, 8000, 10000, 10000]) {
    expect(scheduled.mock.calls.at(-1)?.[1]).toBe(delay);
    const before = calls;
    jest.runOnlyPendingTimers();
    await settle();
    expect(calls).toBe(before + 1);
  }
  expect(calls).toBe(8);
  jest.advanceTimersByTime(60000);
  await settle();
  expect(calls).toBe(8);
});

test.each([403, 404, 410])('does not retry HTTP %s', async (status) => {
  jest.useFakeTimers();
  let calls = 0;
  const session = open(async () => {
    calls += 1;
    return new Response('', { status });
  });
  expect(await session.attach()).toBe(false);
  jest.advanceTimersByTime(60000);
  await settle();
  expect(calls).toBe(1);
});

test('marks a missing shared projection failed and asks its route to refresh access state', async () => {
  let unavailable = 0;
  const session = new ChatSessionState({
    sessionId: 'thread',
    agentName: () => 'assistant',
    readOnly: true,
    onSharedHistoryUnavailable: () => {
      unavailable += 1;
    },
    fetch: async () => new Response('', { status: 404 }),
  });
  sessions.push(session);

  expect(await session.attach()).toBe(false);
  expect(session.historySettled).toBe(true);
  expect(session.readFailed).toBe(true);
  expect(session.failure).toBe(CHAT_COPY.load.errorDescription);
  expect(unavailable).toBe(1);
});

test('retries a failed shared-history read without opening a writable stream', async () => {
  jest.useFakeTimers();
  const calls: Array<{ url: string; method: string }> = [];
  let historyReads = 0;
  const session = open(
    async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calls.push({ url, method: init?.method ?? 'GET' });
      if (url.endsWith('/shared-messages')) {
        historyReads += 1;
        if (historyReads === 1) throw new TypeError('shared history unavailable');
        return Response.json({
          threadId: 'thread',
          messages: [{ id: 'visible', role: 'assistant', content: 'Restored shared text.' }],
        });
      }
      if (url.endsWith('/jsonrpc')) {
        return Response.json({ jsonrpc: '2.0', id: 1, result: { tasks: [], nextPageToken: null } });
      }
      throw new Error(`Unexpected request: ${url}`);
    },
    { readOnly: true },
  );

  expect(await session.attach()).toBe(false);
  expect(session.historySettled).toBe(true);
  expect(session.readFailed).toBe(true);
  expect(session.failure).toBe('shared history unavailable');

  jest.runOnlyPendingTimers();
  await settle();
  await waitUntil(() => !session.readFailed, { message: 'shared history retry settles' });

  expect(session.historySettled).toBe(true);
  expect(session.failure).toBeUndefined();
  expect(session.conversation.messages['visible']?.content).toBe('Restored shared text.');
  expect(historyReads).toBe(2);
  expect(calls.filter((call) => call.url.includes('/ag-ui/'))).toEqual(
    calls.filter((call) => call.url.endsWith('/shared-messages') && call.method === 'GET'),
  );
});

test('a shared reader rejects recovery commands without an owner RPC', async () => {
  const calls: string[] = [];
  const session = open(
    async (input) => {
      calls.push(input instanceof Request ? input.url : input.toString());
      throw new Error('A shared reader must not write.');
    },
    { readOnly: true },
  );

  expect(await session.discardTurn('run')).toBe(false);
  expect(await session.resumeTurn('run')).toBe(false);
  await session.regenerateAnswer('reply');
  await session.retryTurn();
  await session.retryExpiredApproval('call');
  await session.send('must not send');

  expect(calls).toEqual([]);
});

test('a stale shared-history retry cannot restore after a newer read succeeds', async () => {
  const first = Promise.withResolvers<Response>();
  let historyReads = 0;
  const session = open(
    async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/shared-messages')) {
        historyReads += 1;
        if (historyReads === 1) return first.promise;
        return Response.json({
          threadId: 'thread',
          messages: [{ id: 'fresh', role: 'assistant', content: 'Fresh shared text.' }],
        });
      }
      if (url.endsWith('/jsonrpc')) {
        return Response.json({ jsonrpc: '2.0', id: 1, result: { tasks: [], nextPageToken: null } });
      }
      throw new Error(`Unexpected request: ${url}`);
    },
    { readOnly: true },
  );

  const stale = session.attach();
  await waitUntil(() => historyReads === 1, { message: 'first shared history read opens' });
  await session.reconnect();
  first.resolve(
    Response.json({
      threadId: 'thread',
      messages: [{ id: 'stale', role: 'assistant', content: 'Stale shared text.' }],
    }),
  );
  await stale;

  expect(session.conversation.messages['fresh']?.content).toBe('Fresh shared text.');
  expect(session.conversation.messages['stale']).toBeUndefined();
});

test('manual reconnect and disposal invalidate pending retry timers', async () => {
  jest.useFakeTimers();
  let calls = 0;
  const session = open(async () => {
    calls += 1;
    throw new TypeError('offline');
  });
  await session.attach();
  jest.advanceTimersByTime(250);
  await settle();
  await session.reconnect();
  expect(calls).toBe(2);
  jest.advanceTimersByTime(250);
  await settle();
  expect(calls).toBe(2);
  session.dispose();
  jest.advanceTimersByTime(60000);
  await settle();
  expect(calls).toBe(2);
});

test('a received frame resets consecutive failures and the resumed request uses its real cursor', async () => {
  jest.useFakeTimers();
  const scheduled = spyOn(globalThis, 'setTimeout');
  let calls = 0;
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const cursors: Array<string | null> = [];
  const session = open(async (_input, init) => {
    calls += 1;
    cursors.push(new Headers(init?.headers).get('Last-Event-ID'));
    if (calls < 3) throw new TypeError('offline');
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          stream = controller;
          controller.enqueue(encoded(started));
          controller.enqueue(encoded(state));
          controller.enqueue(
            encoded({ type: 'STEP_STARTED', stepName: 'step-0' }, 'actual-cursor'),
          );
        },
      }),
    );
  });
  await session.attach();
  jest.runOnlyPendingTimers();
  await settle();
  jest.runOnlyPendingTimers();
  await settle();
  await waitUntil(() => session.streaming, { message: 'attached stream' });
  stream!.error(new TypeError('drop'));
  await settle();
  expect(scheduled.mock.calls.at(-1)?.[1]).toBe(500);
  expect(calls).toBe(3);
  jest.runOnlyPendingTimers();
  await settle();
  expect(calls).toBe(4);
  expect(cursors[3]).toBe('actual-cursor');
});

test('a stale opening cannot restore the transcript after a manual reconnect', async () => {
  let first: ((response: Response) => void) | undefined;
  let calls = 0;
  const session = open(async (input) => {
    // A task read after an attach (COR-1987) is not an opening of the stream.
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith('/jsonrpc')) return new Response('', { status: 404 });
    calls += 1;
    if (calls === 1)
      return new Promise<Response>((resolve) => {
        first = resolve;
      });
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoded(started));
          controller.enqueue(
            encoded({
              type: 'MESSAGES_SNAPSHOT',
              messages: [{ id: 'fresh', role: 'user', content: 'fresh' }],
            }),
          );
        },
      }),
    );
  });
  const old = session.attach();
  await session.reconnect();
  first!(
    new Response(
      [
        started,
        { type: 'MESSAGES_SNAPSHOT', messages: [{ id: 'stale', role: 'user', content: 'stale' }] },
      ]
        .map((event) => `data: ${JSON.stringify(event)}\n\n`)
        .join(''),
    ),
  );
  await old;
  expect(session.conversation.ids).toContain('fresh');
  expect(session.conversation.ids).not.toContain('stale');
});

test('even one opening frame resets failures before a drop awaiting the snapshot', async () => {
  jest.useFakeTimers();
  const scheduled = spyOn(globalThis, 'setTimeout');
  let calls = 0;
  let fail: (() => void) | undefined;
  const session = open(async () => {
    calls += 1;
    if (calls === 1) throw new TypeError('offline');
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoded(started));
          fail = () => controller.error(new TypeError('drop before snapshot'));
        },
      }),
    );
  });
  await session.attach();
  jest.runOnlyPendingTimers();
  await settle();
  fail!();
  await settle();
  expect(scheduled.mock.calls.at(-1)?.[1]).toBe(500);
});

test('disposal fences a late opening reader as well as its timers', async () => {
  const response = Promise.withResolvers<Response>();
  const session = open(async () => response.promise);
  const attaching = session.attach();
  session.dispose();
  response.resolve(
    new Response(
      [
        started,
        { type: 'MESSAGES_SNAPSHOT', messages: [{ id: 'late', role: 'user', content: 'late' }] },
      ]
        .map((event) => `data: ${JSON.stringify(event)}\n\n`)
        .join(''),
    ),
  );
  expect(await attaching).toBe(false);
  expect(session.conversation.ids).toEqual([]);
});

for (const recovery of ['suffix', 'snapshot', 'other-run'] as const) {
  test(`asset announcements survive rollback only for same-run suffix recovery: ${recovery}`, async () => {
    jest.useFakeTimers();
    const native = (runId: string, wireId: string) => ({
      ...started,
      runId: wireId,
      metadata: { '@lostgradient/bureau': { runId } },
    });
    const response = (events: Array<{ event: unknown; id?: string }>) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const { event, id } of events) controller.enqueue(encoded(event, id));
            controller.close();
          },
        }),
      );
    let calls = 0;
    const cursors: Array<string | null> = [];
    const session = open(async (_input, init) => {
      calls += 1;
      cursors.push(new Headers(init?.headers).get('Last-Event-ID'));
      if (calls === 1)
        return response([
          { event: native('native-1', 'wire-1') },
          { event: { type: 'TEXT_MESSAGE_START', role: 'assistant', messageId: 'reply' } },
          { event: { type: 'TEXT_MESSAGE_CONTENT', messageId: 'reply', delta: 'Here.' } },
          {
            event: {
              type: 'CUSTOM',
              name: 'bureau.asset-part',
              value: { messageId: 'reply', index: 0, assetId: 'asset-a', mediaType: 'image/png' },
            },
            id: 'asset-cursor',
          },
        ]);
      const opening =
        recovery === 'snapshot'
          ? [
              {
                event: {
                  type: 'MESSAGES_SNAPSHOT',
                  messages: [{ id: 'reply', role: 'assistant', content: 'Here.' }],
                },
              },
            ]
          : [{ event: state }];
      const text =
        recovery === 'other-run'
          ? [
              { event: { type: 'TEXT_MESSAGE_START', role: 'assistant', messageId: 'reply' } },
              { event: { type: 'TEXT_MESSAGE_CONTENT', messageId: 'reply', delta: 'New.' } },
            ]
          : [];
      return response([
        { event: native(recovery === 'other-run' ? 'native-2' : 'native-1', 'wire-2') },
        ...opening,
        ...text,
        ...(recovery === 'snapshot'
          ? []
          : [{ event: { type: 'TEXT_MESSAGE_END', messageId: 'reply' } }]),
        { event: { type: 'RUN_FINISHED', threadId: 'thread', runId: 'wire-2' } },
      ]);
    });
    expect(
      await rejectionOf(session.adapter.sendMessage({ role: 'user', content: 'Draw it' }, [])),
    ).toBeInstanceOf(Error);
    expect(session.conversation.messages['reply']).toBeUndefined();
    expect(await session.reconnect()).toBe(true);
    await waitUntil(() => !session.streaming, { message: 'resumed terminal' });
    expect(cursors[1]).toBe('asset-cursor');
    expect(session.failure).toBeUndefined();
    const row = session.conversation.messages['reply'];
    expect(row?.content).toBe(recovery === 'other-run' ? 'New.' : 'Here.');
    expect(row?.metadata?.['bureau:assetParts']).toEqual(
      recovery === 'suffix'
        ? [{ index: 0, assetId: 'asset-a', mediaType: 'image/png' }]
        : undefined,
    );
  });
}

test('a refresh that replaces the transcript reads the run from its snapshot, not from the old cursor', async () => {
  const response = (events: Array<{ event: unknown; id?: string }>) =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const { event, id } of events) controller.enqueue(encoded(event, id));
          controller.close();
        },
      }),
    );
  const asked = { id: 'step-0', role: 'assistant', toolCalls: [call('ask-1', 'environment')] };
  const answered = { id: 'ask-1-result', role: 'tool', toolCallId: 'ask-1', content: '{}' };
  const answer = {
    id: 'signal-environment',
    role: 'user',
    content: '[signal:environment] "staging"',
  };
  const opener = { id: 'opener', role: 'user', content: 'Ship it' };
  const parked = {
    type: 'RUN_FINISHED',
    threadId: 'thread',
    runId: 'run',
    outcome: {
      type: 'interrupt',
      interrupts: [{ id: 'human-wait:region', reason: 'human-wait', message: 'Which region?' }],
    },
  };
  const runCursors: Array<string | null> = [];
  const session = open(async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    // The page also reads the chat's last run for why it stopped; this chat has none.
    if (url.endsWith('/jsonrpc'))
      return Response.json({
        jsonrpc: '2.0',
        id: 'tasks',
        result: { tasks: [], nextPageToken: null },
      });
    // The Bureau's history of a parked run holds only the turn that started it.
    if (url.endsWith('/messages')) return Response.json({ threadId: 'thread', messages: [opener] });
    const cursor = new Headers(init?.headers).get('Last-Event-ID');
    runCursors.push(cursor);
    if (runCursors.length === 1)
      return response([
        { event: started },
        { event: { type: 'MESSAGES_SNAPSHOT', messages: [opener, asked, answered, answer] } },
        { event: callStart('ask-2'), id: 'cursor-1' },
        { event: { type: 'TOOL_CALL_END', toolCallId: 'ask-2' }, id: 'cursor-2' },
        { event: parked },
      ]);
    // From the cursor, the run goes on past the rows the page held when it was taken.
    if (cursor !== null)
      return response([
        { event: started },
        { event: state },
        {
          event: {
            type: 'TOOL_CALL_RESULT',
            messageId: 'ask-2-result',
            toolCallId: 'ask-2',
            content: '{}',
          },
          id: 'cursor-3',
        },
        { event: parked },
      ]);
    const regionAsked = { id: 'step-1', role: 'assistant', toolCalls: [call('ask-2', 'region')] };
    const regionParked = { id: 'ask-2-result', role: 'tool', toolCallId: 'ask-2', content: '{}' };
    return response([
      { event: started },
      {
        event: {
          type: 'MESSAGES_SNAPSHOT',
          messages: [opener, asked, answered, answer, regionAsked, regionParked],
        },
      },
      { event: state },
      { event: parked },
    ]);
  });

  expect(await session.attach()).toBe(true);
  await waitUntil(() => !session.streaming && session.humanRequests.length === 1, {
    message: 'the run parked on its second question',
  });
  expect(await session.refresh()).toBe(true);
  await waitUntil(() => !session.streaming && !session.attaching, { message: 'the reread ended' });

  expect(session.failure).toBeUndefined();
  expect(session.conversation.messages['signal-environment']).toBeDefined();
  expect(session.humanRequests.map((request) => request.message)).toEqual(['Which region?']);
  expect(runCursors).toEqual([null, null]);
});

function call(id: string, signalName: string) {
  return {
    id,
    type: 'function',
    function: { name: 'requestHumanInput', arguments: JSON.stringify({ signalName }) },
  };
}

function callStart(toolCallId: string) {
  return {
    type: 'TOOL_CALL_START',
    toolCallId,
    toolCallName: 'requestHumanInput',
    parentMessageId: 'step-1',
  };
}

test('counts the failed reads while it retries, for the composer’s reconnect line, and stops at zero once it gives up', async () => {
  jest.useFakeTimers();
  const session = open(async () => {
    throw new TypeError('offline');
  });
  expect(session.reconnectAttempt).toBe(0);

  await session.attach();
  expect(session.reconnectAttempt).toBe(1);
  for (const expected of [2, 3]) {
    jest.runOnlyPendingTimers();
    await settle();
    expect(session.reconnectAttempt).toBe(expected);
  }
  for (let attempt = 0; attempt < 5; attempt += 1) {
    jest.runOnlyPendingTimers();
    await settle();
  }
  expect(session.disconnected).toBe(true);
  // A session that has given up is not reconnecting: it offers Reconnect instead.
  expect(session.reconnectAttempt).toBe(0);
});

test('a manual reconnect starts the count over', async () => {
  jest.useFakeTimers();
  const session = open(async () => {
    throw new TypeError('offline');
  });
  await session.attach();
  jest.runOnlyPendingTimers();
  await settle();
  expect(session.reconnectAttempt).toBe(2);

  await session.reconnect();

  expect(session.reconnectAttempt).toBe(1);
});

test('Retry now pressed twice in a row is one read of the stream, not two (COR-2725)', async () => {
  jest.useFakeTimers();
  let reads = 0;
  const session = open(async () => {
    reads += 1;
    throw new TypeError('offline');
  });
  await session.attach();
  expect(reads).toBe(1);

  const answers = await Promise.all([session.reconnect(), session.reconnect()]);

  // The second press takes over from the first before it reads, so the Bureau is asked once.
  expect(reads).toBe(2);
  expect(answers).toEqual([false, false]);
  expect(session.reconnectAttempt).toBe(1);
});

/**
 * A Bureau whose run's stream drops after it starts, so the page reconnects; `cancelStatus` is how
 * the cancel route answers. Records each request by method and path.
 */
function droppingRun(cancelStatus = 202) {
  const requests: string[] = [];
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const fetch: Fetcher = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, 'http://host').pathname;
    requests.push(`${init?.method ?? 'GET'} ${path}`);
    if (path.endsWith('/threads/thread/run')) {
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller;
            controller.enqueue(
              encoded({ ...started, metadata: { '@lostgradient/bureau': { runId: 'native-1' } } }),
            );
            controller.enqueue(encoded(state));
            controller.enqueue(encoded({ type: 'STEP_STARTED', stepName: 'step-0' }, 'cursor-1'));
          },
        }),
      );
    }
    if (path.endsWith('/runs/native-1/cancel')) return new Response('{}', { status: cancelStatus });
    // The run's own stream, which ends with the run.
    if (path.endsWith('/runs/native-1')) return new Response('');
    if (path.endsWith('/threads/thread/messages')) {
      return Response.json({ threadId: 'thread', messages: [] });
    }
    return new Response('', { status: 404 });
  };
  return { fetch, requests, drop: () => stream!.error(new TypeError('drop')) };
}

test('Stop while reconnecting cancels the run the dropped stream was reading, and nothing reconnects', async () => {
  jest.useFakeTimers();
  const bureau = droppingRun();
  const session = open(bureau.fetch);
  await session.attach();
  await waitUntil(() => session.streaming, { message: 'attached stream' });
  bureau.drop();
  await settle();
  expect(session.reconnectAttempt).toBe(1);

  await session.adapter.stopGenerating!('row');

  expect(bureau.requests).toContain('POST /bureau/ag-ui/runs/native-1/cancel');
  expect(session.reconnectAttempt).toBe(0);
  expect(session.stopping).toBe(false);
  expect(session.failure).toBeUndefined();
  jest.advanceTimersByTime(60_000);
  await settle();
  expect(bureau.requests.filter((request) => request.endsWith('/threads/thread/run'))).toHaveLength(
    1,
  );
});

test('Stop while reconnecting says so when the run could not be cancelled, and does not rejoin it', async () => {
  jest.useFakeTimers();
  const bureau = droppingRun(503);
  const session = open(bureau.fetch);
  await session.attach();
  await waitUntil(() => session.streaming, { message: 'attached stream' });
  bureau.drop();
  await settle();

  await session.adapter.stopGenerating!('row');

  expect(bureau.requests).toContain('POST /bureau/ag-ui/runs/native-1/cancel');
  expect(session.failure).toBe(CHAT_COPY.stopLine.stopFailed);
  expect(session.disconnected).toBe(true);
  jest.advanceTimersByTime(60_000);
  await settle();
  expect(bureau.requests.filter((request) => request.endsWith('/threads/thread/run'))).toHaveLength(
    1,
  );
});

test('Stop while reconnecting before any run was read cancels nothing, says so, and does not rejoin', async () => {
  jest.useFakeTimers();
  const requests: string[] = [];
  const session = open(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    requests.push(`${init?.method ?? 'GET'} ${new URL(url, 'http://host').pathname}`);
    throw new TypeError('offline');
  });
  await session.attach();
  expect(session.reconnectAttempt).toBe(1);

  await session.adapter.stopGenerating!('row');

  expect(requests.filter((request) => request.includes('/cancel'))).toEqual([]);
  expect(session.failure).toBe(CHAT_COPY.stopLine.stopFailed);
  expect(session.disconnected).toBe(true);
  jest.advanceTimersByTime(60_000);
  await settle();
  expect(requests.filter((request) => request.endsWith('/threads/thread/run'))).toHaveLength(1);
});
