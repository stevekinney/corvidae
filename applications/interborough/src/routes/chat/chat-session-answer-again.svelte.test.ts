/**
 * COR-3702 — Retry on a turn whose run failed has the Bureau answer the message the thread already
 * has (`bureau.contexts.resumeturn`), so the person's message stays in the thread once. A second
 * press, another tab, an answer that got lost and a reload all ask for the same run, and the page
 * joins it. Only a turn the Bureau says cannot go on has its message sent again.
 *
 * The Bureau is stubbed with a thread and runs of its own, and it answers `resumeturn` by the real
 * one's rules: one run goes on from a failed run, its command answers that run again, and another
 * command is refused.
 */
import { resolveMessageNotes } from '@lostgradient/chat';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, test } from 'bun:test';

import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import type { Fetcher } from '~/src/lib/bureau-client.ts';
import { installFetchImplementation } from '~/src/lib/live-source/fetch.test-support.ts';
import { ChatSessionState, MAX_RECONNECT_ATTEMPTS } from './chat-session.svelte.ts';
import { failedStopNoteId } from './stop-line.ts';

const THREAD = 'thread-1';
const QUESTION = { id: 'u1', role: 'user', content: 'Please refund 4471' };
const PARTIAL = { id: 'run-1:step:0', role: 'assistant', content: 'Order 4471 is' };

type Row = { readonly id: string; readonly role: string; readonly content: string };
type Run = { readonly id: string; status: 'failed' | 'canceled' | 'running' | 'completed' };

const sse = (events: readonly unknown[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });

const fault = (code: string, status: number, data: Record<string, unknown>) =>
  Response.json(
    {
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32000, message: code, data: { weftCode: code, ...data } },
    },
    { status },
  );
const refusal = (reason: string) => fault('Conflict', 409, { reason });

let sessions: ChatSessionState[] = [];
let restore: (() => void) | undefined;
afterEach(() => {
  for (const session of sessions) session.dispose();
  sessions = [];
  restore?.();
  restore = undefined;
});

/**
 * A Bureau whose thread ends in a failed run. `script` says how each run a retry starts goes:
 * it answers, it fails before it writes, or it is still going when the page looks for it, and then
 * answers (`goes`) or fails once the test lets it, which its stream says (`breaks`) or not, because
 * the connection dropped (`drops`).
 */
function bureau(
  rows: readonly Row[],
  ...script: ('answers' | 'fails' | 'goes' | 'breaks' | 'drops')[]
) {
  const breaking = new Set<string>();
  const dropping = new Set<string>();
  const state = {
    /** Settles when the run the page watches fails, which a real model takes its time to do. */
    failing: Promise.withResolvers<void>(),
    unreadable: false,
    /** How often the page looked for a run to join, and whether it is given the last one once more. */
    joins: 0,
    replays: false,
    finishReason: 'error',
    thread: [...rows],
    runs: [{ id: 'run-1', status: 'failed' }] as Run[],
    /** The run that goes on from each failed run, and the command that started it. */
    continued: new Map<string, { readonly runId: string; readonly commandId: string }>(),
    commands: [] as string[],
    /** What the page sent through the AG-UI door, which is how a message is sent again. */
    sent: [] as string[],
    /** Whether a cancel is taken while the chat cannot be read, and the runs of those that were. */
    cancels: false,
    cancelled: [] as string[],
    /** Whether the chat can no longer be read once a message was sent. */
    unreadableOnceSent: false,
    /** Runs before the Bureau handles a call, or in place of its answer. */
    before: undefined as (() => void) | undefined,
    after: undefined as (() => void) | undefined,
    refuses: undefined as Response | undefined,
    /** Answers a Retry in the Bureau's place, once the test lets it. */
    held: undefined as (() => Promise<Response>) | undefined,
    /** Holds the forgetting of a grant until the test lets it, or answers it. */
    forgetting: undefined as (() => Promise<Response | void>) | undefined,
    /** What a read of the chat says after a not-found: that it is there, that it is gone, or nothing. */
    stillThere: undefined as boolean | undefined,
    /** The door finds the thread's lease held by another start. */
    busy: false,
    tasksUnreadable: false,
  };
  const reply = (runId: string): Row => ({
    id: `${runId}:step:0`,
    role: 'assistant',
    content: 'Refunded.',
  });
  const start = (): string => {
    const next = script.shift();
    if (next === undefined) throw new Error('More runs were started than the test says.');
    const run: Run = {
      id: `run-${state.runs.length + 1}`,
      status: next === 'answers' ? 'completed' : next === 'fails' ? 'failed' : 'running',
    };
    state.runs.push(run);
    if (next === 'breaks' || next === 'drops') breaking.add(run.id);
    if (next === 'drops') dropping.add(run.id);
    if (next === 'answers') state.thread.push(reply(run.id));
    return run.id;
  };
  const resume = ({ runId, commandId }: { runId: string; commandId: string }): Response => {
    if (state.refuses !== undefined) return state.refuses.clone();
    const earlier = state.continued.get(runId);
    if (earlier !== undefined && earlier.commandId !== commandId) return refusal('not-latest-turn');
    if (earlier === undefined && state.runs.at(-1)?.id !== runId) return refusal('not-latest-turn');
    const started = earlier?.runId ?? start();
    state.continued.set(runId, { runId: started, commandId });
    return Response.json({
      jsonrpc: '2.0',
      id: 1,
      result: { contextId: THREAD, runId: started, resumedRunId: runId },
    });
  };
  restore = installFetchImplementation(async (_input, init) => {
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
      method?: string;
      params: { runId: string; commandId: string };
    };
    if (body.method === 'bureau.contexts.forgetgrants') {
      const answer = await state.forgetting?.();
      if (answer !== undefined) return answer;
      return Response.json({ jsonrpc: '2.0', id: 1, result: { forgotten: [] } });
    }
    if (body.method !== 'bureau.contexts.resumeturn') {
      throw new Error(`Unexpected Bureau call: ${String(body.method)}`);
    }
    state.commands.push(body.params.commandId);
    state.before?.();
    if (state.held !== undefined) return state.held();
    const answer = resume(body.params);
    state.after?.();
    return answer;
  });
  const task = (run: Run) => ({
    id: run.id,
    contextId: THREAD,
    origin: { kind: 'chat' },
    status: run.status,
    finishReason: run.status === 'failed' ? state.finishReason : null,
    statusMessage: run.status === 'failed' ? 'The model provider dropped the connection.' : null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:01.000Z',
    openWaits: [],
  });
  /** The stream of a run that fails while it is watched, as the mount projects it. */
  const breaks = (run: Run, opened: readonly Row[]): Response => {
    const metadata = {
      '@lostgradient/bureau': { runId: run.id, sessionId: THREAD, durable: false },
    };
    const line = (event: object) =>
      new TextEncoder().encode(`data: ${JSON.stringify({ ...event, metadata })}\n\n`);
    return new Response(
      new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(line({ type: 'RUN_STARTED', threadId: THREAD, runId: run.id }));
          controller.enqueue(line({ type: 'MESSAGES_SNAPSHOT', messages: opened }));
          await state.failing.promise;
          run.status = 'failed';
          if (dropping.has(run.id)) {
            controller.error(new TypeError('The network connection was lost.'));
            return;
          }
          controller.enqueue(
            line({ type: 'RUN_ERROR', message: 'The model provider dropped the connection.' }),
          );
          controller.close();
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  };
  const fetchAgUi: Fetcher = async (url, init) => {
    const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    const body = typeof init?.body === 'string' ? init.body : '{}';
    if (target.endsWith('/jsonrpc')) {
      if (state.tasksUnreadable) throw new TypeError('The network connection was lost.');
      const { params } = JSON.parse(body) as { params: { contextId?: string } };
      const tasks = params.contextId === undefined ? [] : state.runs.toReversed().map(task);
      return Response.json({ jsonrpc: '2.0', id: 1, result: { tasks, nextPageToken: null } });
    }
    // The mount answers the cancel of a run that is over as it does any other.
    const cancelled = /\/runs\/([^/]+)\/cancel$/u.exec(target)?.[1];
    if (cancelled !== undefined && state.cancels) {
      state.cancelled.push(cancelled);
      return Response.json({ runId: cancelled, status: 'error' });
    }
    if (state.unreadable) throw new TypeError('The network connection was lost.');
    if (target.endsWith('/messages')) {
      return Response.json({ threadId: THREAD, messages: state.thread });
    }
    if (target.includes('/threads/')) {
      state.joins += 1;
      if (state.joins > 10) throw new Error('The page reads the chat for ever.');
      const going =
        state.runs.find((run) => run.status === 'running') ??
        (state.replays ? state.runs.at(-1) : undefined);
      if (going === undefined) {
        return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      const opened = [...state.thread];
      if (breaking.has(going.id)) return breaks(going, opened);
      const { id, content } = reply(going.id);
      going.status = 'completed';
      state.thread.push(reply(going.id));
      return sse([
        { type: 'RUN_STARTED', threadId: THREAD, runId: going.id },
        { type: 'MESSAGES_SNAPSHOT', messages: opened },
        { type: 'TEXT_MESSAGE_START', messageId: id, role: 'assistant' },
        { type: 'TEXT_MESSAGE_CONTENT', messageId: id, delta: content },
        { type: 'TEXT_MESSAGE_END', messageId: id },
        { type: 'MESSAGES_SNAPSHOT', messages: state.thread },
        { type: 'RUN_FINISHED', threadId: THREAD, runId: going.id, outcome: { type: 'success' } },
      ]);
    }
    // The page tells a run whose stream ended in an error to stop, which has ended already.
    if (target.includes('/runs/')) return new Response(null, { status: 404 });
    state.sent.push(body);
    if (state.unreadableOnceSent) state.unreadable = true;
    const held = new Set(state.thread.map((row) => row.id));
    const { messages, forwardedProps } = JSON.parse(body) as {
      messages: Row[];
      forwardedProps: Record<string, string>;
    };
    // The mount decides both under the thread's lease, and names the thread in its own words.
    const after = forwardedProps['bureau.afterRunId'];
    const code = state.busy
      ? 'THREAD_BUSY'
      : after !== undefined && after !== state.runs.at(-1)?.id
        ? 'THREAD_ADVANCED'
        : undefined;
    if (code !== undefined) {
      return sse([{ type: 'RUN_ERROR', message: `Thread "${THREAD}" said no`, code }]);
    }
    state.thread.push(...messages.filter((row) => !held.has(row.id) && row.role === 'user'));
    const runId = start();
    return sse([
      { type: 'RUN_STARTED', threadId: THREAD, runId },
      { type: 'MESSAGES_SNAPSHOT', messages: state.thread },
      { type: 'RUN_FINISHED', threadId: THREAD, runId, outcome: { type: 'success' } },
    ]);
  };
  /** A tab opened on the thread as the Bureau holds it now. */
  const open = async (): Promise<ChatSessionState> => {
    const session = new ChatSessionState({
      sessionId: THREAD,
      agentName: () => 'assistant',
      fetch: fetchAgUi,
      stillThere: async () => state.stillThere,
    });
    sessions.push(session);
    await session.attach();
    return session;
  };
  return { state, open };
}

/** What the page shows, once nothing is going. */
async function shown(session: ChatSessionState): Promise<string[]> {
  await waitUntil(() => !session.streaming && !session.attaching, { message: 'the run to end' });
  return session.conversation.ids.flatMap((id) => {
    const row = session.conversation.messages[id];
    if (row === undefined || row.hidden) return [];
    return [`${row.role}:${typeof row.content === 'string' ? row.content : 'not text'}`];
  });
}

const ASKED = 'user:Please refund 4471';
const ANSWERED = 'assistant:Refunded.';

describe('Retry on a turn whose run failed', () => {
  test.each([
    ['before the first words (20b)', [QUESTION], [ASKED, ANSWERED]],
    [
      'after part of a reply (20c)',
      [QUESTION, PARTIAL],
      [ASKED, 'assistant:Order 4471 is', ANSWERED],
    ],
  ])(
    '%s leaves the message in the thread once, and one new run answers it',
    async (_label, rows, expected) => {
      for (const run of ['answers', 'goes'] as const) {
        const { state, open } = bureau(rows, run);
        const session = await open();
        expect(failedStopNoteId(session.conversation)).toBe('stopped:run-1');

        await session.retryTurn();

        expect(await shown(session)).toEqual(expected);
        expect(state.sent).toEqual([]);
        expect(state.commands).toEqual(['retry:run-1']);
        expect(session.failure).toBeUndefined();
        // The turn ended in its answer, so nothing says it failed or offers Retry.
        expect(failedStopNoteId(session.conversation)).toBeUndefined();
        expect(await session.refresh()).toBe(true);
        expect(failedStopNoteId(session.conversation)).toBeUndefined();
        restore?.();
      }
    },
  );

  test('is offered again when the retry fails too, for that run, until one answers', async () => {
    const { state, open } = bureau([QUESTION], 'fails', 'fails', 'answers');
    const session = await open();

    await session.retryTurn();
    expect(await shown(session)).toEqual([ASKED]);
    expect(failedStopNoteId(session.conversation)).toBe('stopped:run-2');
    await session.retryTurn();
    expect(failedStopNoteId(session.conversation)).toBe('stopped:run-3');
    await session.retryTurn();

    expect(await shown(session)).toEqual([ASKED, ANSWERED]);
    expect(state.commands).toEqual(['retry:run-1', 'retry:run-2', 'retry:run-3']);
    expect(state.sent).toEqual([]);
  });

  test.each([
    ['before the first words', [QUESTION]],
    ['after part of a reply', [QUESTION, PARTIAL]],
  ])(
    'is offered again when the page watched the retry go and then fail, %s',
    async (_label, rows) => {
      const { state, open } = bureau(rows, 'breaks', 'answers');
      const session = await open();
      await session.retryTurn();
      expect(session.streaming).toBe(true);
      expect(session.failedAgain).toBe(false);

      state.failing.resolve();

      await waitUntil(() => failedStopNoteId(session.conversation) === 'stopped:run-2', {
        message: 'the line of the run that failed',
      });
      await shown(session);
      expect(session.canRetryTurn).toBe(true);
      expect(session.failedAgain).toBe(true);
      // The line says it, so a page that draws the line says it once.
      expect(session.failureOnLine).toBe(true);
      await session.retryTurn();
      const rowsShown = await shown(session);
      expect(rowsShown.at(-1)).toBe(ANSWERED);
      expect(state.commands).toEqual(['retry:run-1', 'retry:run-2']);
      expect(state.sent).toEqual([]);
    },
  );

  test('still says the line failed again while the next Retry is accepted and not joined', async () => {
    const { state, open } = bureau([QUESTION], 'fails', 'answers');
    const session = await open();
    await session.retryTurn();
    await shown(session);
    expect(session.failedAgain).toBe(true);
    state.after = () => {
      state.unreadable = true;
    };

    // The Bureau accepts it and the link drops before the page joins the run.
    await session.retryTurn();
    expect(failedStopNoteId(session.conversation)).toBe('stopped:run-2');
    expect(session.failedAgain).toBe(true);
    expect(session.retryPending).toBe(false);
    const reading = session.attach({ rereading: true });
    expect(session.attaching && session.retryHeld).toBe(true);
    await reading;

    state.unreadable = false;
    await session.attach({ rereading: true });
    await shown(session);
    expect(session.failedAgain).toBe(false);
    // Nothing is held once the chat was read.
    const later = session.attach({ rereading: true });
    expect(session.attaching && !session.retryHeld).toBe(true);
    await later;
  });

  test('says that Stop stopped nothing, once the page gave up on reading an accepted Retry', async () => {
    const { state, open } = bureau([QUESTION], 'goes');
    const session = await open();
    state.after = () => {
      state.unreadable = true;
    };
    await session.retryTurn();
    for (let read = 0; read < MAX_RECONNECT_ATTEMPTS && !session.disconnected; read += 1)
      await session.attach({ rereading: true });
    expect(session.disconnected).toBe(true);
    expect(session.retryUnread).toBe(true);
    expect(session.failure).not.toBe(CHAT_COPY.stopLine.stopFailed);

    await session.adapter.stopGenerating!('row');

    expect(session.failure).toBe(CHAT_COPY.stopLine.stopFailed);
    expect(session.disconnected).toBe(true);
    expect(session.stopping).toBe(false);
  });

  // The run that went on is another tab's, whose ID this page has not read.
  test('does not take an earlier run of its own for the one Stop is to end', async () => {
    const { state, open } = bureau([QUESTION], 'fails');
    const session = await open();
    await session.retryTurn();
    await shown(session);
    expect(failedStopNoteId(session.conversation)).toBe('stopped:run-2');
    state.runs.push({ id: 'run-3', status: 'running' });
    state.refuses = refusal('run-not-resumable');
    state.unreadableOnceSent = true;
    state.cancels = true;
    await session.retryTurn();
    await waitUntil(() => session.retryUnread && session.reconnectAttempt > 0, {
      message: 'the run of the other tab to be out of reach',
    });

    await session.adapter.stopGenerating!('row');

    expect(state.cancelled).toEqual([]);
    expect(session.failure).toBe(CHAT_COPY.stopLine.stopFailed);
    expect(session.retryUnread).toBe(true);

    // Reconnect reads that run, and Stop then ends it like any other.
    state.unreadable = false;
    await session.reconnect();
    expect(session.failure).toBeUndefined();
    expect(session.retryUnread).toBe(false);
  });

  // The page still holds the ID of a run whose connection dropped, for a Stop while it reconnects.
  test('cancels no run that dropped and then failed, when another tab’s run is the one to stop', async () => {
    const { state, open } = bureau([QUESTION], 'drops');
    const session = await open();
    await session.retryTurn();
    await waitUntil(() => session.streaming, { message: 'the page to watch its run' });
    state.failing.resolve();
    await waitUntil(() => failedStopNoteId(session.conversation) === 'stopped:run-2', {
      message: 'the page to read that the dropped run failed',
    });
    // Both tabs press Retry, and the other tab's is first.
    state.runs.push({ id: 'run-3', status: 'running' });
    state.refuses = refusal('run-not-resumable');
    state.unreadableOnceSent = true;
    state.cancels = true;
    await session.retryTurn();
    await waitUntil(() => session.retryUnread && session.reconnectAttempt > 0, {
      message: 'the run of the other tab to be out of reach',
    });

    await session.adapter.stopGenerating!('row');

    expect(state.cancelled).toEqual([]);
    expect(session.failure).toBe(CHAT_COPY.stopLine.stopFailed);
    expect(session.failureOfStop).toBe(true);
    expect(session.retryUnread).toBe(true);

    state.unreadable = false;
    await session.reconnect();
    expect(session.failure).toBeUndefined();
    expect(session.retryUnread).toBe(false);
  });

  // The mount answers the cancel of a run that is over as it does any other, so only what is read
  // after it says that another tab's newer message has a run going (COR-3742).
  describe.each([
    ['whose run was never read', 'goes'],
    ['whose stream dropped', 'drops'],
  ] as const)('Stop on a Retry %s, and is over', (_how, script) => {
    async function stopsAnEndedRun(newer: boolean) {
      const { state, open } = bureau([QUESTION], script);
      const session = await open();
      if (script === 'goes') {
        state.after = () => {
          state.unreadable = true;
        };
        await session.retryTurn();
      } else {
        await session.retryTurn();
        await waitUntil(() => session.streaming, { message: 'the page to watch its run' });
        state.unreadable = true;
        state.failing.resolve();
      }
      await waitUntil(() => session.reconnectAttempt > 0, { message: 'the page to reconnect' });
      const own = state.runs.at(-1);
      if (own?.id !== 'run-2') throw new Error('The Retry started no run.');
      own.status = 'completed';
      state.thread.push({ id: 'run-2:step:0', role: 'assistant', content: 'Refunded.' });
      if (newer) {
        state.thread.push({ id: 'u2', role: 'user', content: 'And 4472' });
        state.runs.push({ id: 'run-3', status: 'running' });
      }
      state.cancels = true;
      return { state, session };
    }

    test('says that the run of a newer message goes on, which Reconnect joins', async () => {
      const { state, session } = await stopsAnEndedRun(true);
      state.unreadable = false;

      await session.adapter.stopGenerating!('row');

      expect(state.cancelled).toEqual(['run-2']);
      expect(session.failure).toBe(CHAT_COPY.stopLine.stopFailed);
      expect(session.failureOfStop).toBe(true);
      expect(session.failureHeading).toBe(CHAT_COPY.stopLine.stopFailedTitle);
      expect(session.disconnected).toBe(true);
      // Another press has no run of its own to name, and says the same.
      await session.adapter.stopGenerating!('row');
      expect(state.cancelled).toEqual(['run-2']);
      expect(session.failure).toBe(CHAT_COPY.stopLine.stopFailed);

      await session.reconnect();
      expect(session.failure).toBeUndefined();
      expect(session.disconnected).toBe(false);
      expect(await shown(session)).toEqual([ASKED, ANSWERED, 'user:And 4472', ANSWERED]);
    });

    test('says so too when the chat cannot be read after it', async () => {
      const { state, session } = await stopsAnEndedRun(true);

      await session.adapter.stopGenerating!('row');

      expect(state.cancelled).toEqual(['run-2']);
      expect(session.failure).toBe(CHAT_COPY.stopLine.stopFailed);
      expect(session.disconnected).toBe(true);
    });

    test('says so too when the chat is read and its runs cannot be', async () => {
      const { state, session } = await stopsAnEndedRun(true);
      state.unreadable = false;
      state.tasksUnreadable = true;

      await session.adapter.stopGenerating!('row');

      expect(session.failure).toBe(CHAT_COPY.stopLine.stopFailed);
      expect(session.disconnected).toBe(true);
    });

    test('says nothing when no other run goes on', async () => {
      const { state, session } = await stopsAnEndedRun(false);
      state.unreadable = false;

      await session.adapter.stopGenerating!('row');

      expect(state.cancelled).toEqual(['run-2']);
      expect(session.failure).toBeUndefined();
      expect(await shown(session)).toEqual([ASKED, ANSWERED]);
    });
  });

  test('reads the chat once for a run that failed, though the stream gives that run back', async () => {
    const { state, open } = bureau([QUESTION], 'breaks');
    const session = await open();
    await session.retryTurn();
    state.replays = true;
    const before = state.joins;

    state.failing.resolve();

    await waitUntil(() => state.joins > before && !session.streaming && !session.attaching, {
      message: 'the chat to be read again',
    });
    await quietFor(20);
    expect(state.joins).toBe(before + 1);
  });

  test('is one run when it is pressed twice', async () => {
    const { state, open } = bureau([QUESTION], 'answers');
    const session = await open();

    const first = session.retryTurn();
    expect(session.retryPending).toBe(true);
    await Promise.all([first, session.retryTurn()]);

    expect(session.retryPending).toBe(false);
    expect(state.commands).toHaveLength(1);
    expect(await shown(session)).toEqual([ASKED, ANSWERED]);
  });
});

describe('a Retry whose answer did not arrive', () => {
  const lost = () => {
    throw new TypeError('The network connection was lost.');
  };

  test.each(['answers', 'goes', 'fails'] as const)(
    'joins the run it started when that run %s, and shows no error',
    async (run) => {
      const { state, open } = bureau([QUESTION], run);
      const session = await open();
      state.after = lost;

      await session.retryTurn();

      expect(await shown(session)).toEqual(run === 'fails' ? [ASKED] : [ASKED, ANSWERED]);
      expect(session.failure).toBeUndefined();
      expect(state.runs).toHaveLength(2);
      expect(state.sent).toEqual([]);
      expect(failedStopNoteId(session.conversation)).toBe(
        run === 'fails' ? 'stopped:run-2' : undefined,
      );
    },
  );

  test('says so when no run was started, sends nothing, and asks for the same run on the next press', async () => {
    const { state, open } = bureau([QUESTION], 'answers');
    const session = await open();
    state.before = lost;

    await session.retryTurn();
    expect(session.failure).toBe(CHAT_COPY.stopLine.retryNotStarted);
    expect(state.sent).toEqual([]);

    state.before = undefined;
    await session.retryTurn();
    expect(session.failure).toBeUndefined();
    expect(state.commands).toEqual(['retry:run-1', 'retry:run-1']);
    expect(await shown(session)).toEqual([ASKED, ANSWERED]);
  });

  test.each(['answers', 'goes', 'fails'] as const)(
    'says it could not check when the chat cannot be read either, until it is read and the run %s',
    async (run) => {
      const { state, open } = bureau([QUESTION], run);
      const session = await open();
      state.after = () => {
        state.unreadable = true;
        lost();
      };

      await session.retryTurn();

      expect(session.failureHeading).toBe(CHAT_COPY.stopLine.retryUnknownTitle);
      expect(session.failure).toBe(CHAT_COPY.stopLine.retryUnknown);
      expect(state.runs).toHaveLength(2);

      state.unreadable = false;
      await session.attach({ rereading: true });

      expect(await shown(session)).toEqual(run === 'fails' ? [ASKED] : [ASKED, ANSWERED]);
      expect(session.failure).toBeUndefined();
      expect(failedStopNoteId(session.conversation)).toBe(
        run === 'fails' ? 'stopped:run-2' : undefined,
      );
      expect(state.sent).toEqual([]);
    },
  );

  test.each([
    ['the chat could be read', false],
    ['the chat could not be read at first', true],
  ])('says "again" when the run it joined fails later, when %s', async (_label, unreadable) => {
    const { state, open } = bureau([QUESTION], 'breaks');
    const session = await open();
    state.after = () => {
      state.unreadable = unreadable;
      lost();
    };
    await session.retryTurn();
    if (unreadable) {
      state.unreadable = false;
      await session.attach({ rereading: true });
    }
    expect(session.streaming).toBe(true);
    expect(session.failedAgain).toBe(false);

    state.failing.resolve();

    await waitUntil(() => failedStopNoteId(session.conversation) === 'stopped:run-2', {
      message: 'the line of the run that failed',
    });
    expect(session.failedAgain).toBe(true);
  });

  test('does not say "again" of another message that failed', async () => {
    const { state, open } = bureau([QUESTION]);
    const session = await open();
    state.thread.push({ id: 'question-2', role: 'user', content: 'Something else' });
    state.runs.push({ id: 'run-2', status: 'failed' });

    await session.retryTurn();

    await shown(session);
    expect(failedStopNoteId(session.conversation)).toBe('stopped:run-2');
    expect(session.failedAgain).toBe(false);
    expect(state.sent).toEqual([]);
  });

  test('tells nothing of the last Retry while the next one asks', async () => {
    const { state, open } = bureau([QUESTION], 'answers');
    const session = await open();
    state.before = lost;
    await session.retryTurn();
    expect(session.failure).toBe(CHAT_COPY.stopLine.retryNotStarted);
    state.before = undefined;

    const next = session.retryTurn();

    expect(session.retryPending).toBe(true);
    expect(session.failure).toBeUndefined();
    await next;
  });

  test('joins the run after a reload too', async () => {
    const { state, open } = bureau([QUESTION], 'goes');
    const session = await open();
    state.after = () => {
      session.dispose();
      lost();
    };
    await session.retryTurn();
    state.after = undefined;

    const reloaded = await open();

    expect(await shown(reloaded)).toEqual([ASKED, ANSWERED]);
    expect(state.runs).toHaveLength(2);
    expect(state.sent).toEqual([]);
  });
});

describe('Retry in a second tab', () => {
  test.each(['answers', 'goes', 'fails'] as const)(
    'joins the run the first tab started when that run %s, and shows no error',
    async (run) => {
      const { state, open } = bureau([QUESTION], run);
      const first = await open();
      const second = await open();

      // Both ask at once, so the second is answered after the first tab's run exists.
      await Promise.all([first.retryTurn(), second.retryTurn()]);

      expect(state.runs).toHaveLength(2);
      expect(state.sent).toEqual([]);
      for (const session of [first, second]) {
        expect(await shown(session)).toEqual(run === 'fails' ? [ASKED] : [ASKED, ANSWERED]);
        expect(session.failure).toBeUndefined();
        expect(failedStopNoteId(session.conversation)).toBe(
          run === 'fails' ? 'stopped:run-2' : undefined,
        );
      }
    },
  );

  test('joins a run that went on under another command, or that a newer message started', async () => {
    const { state, open } = bureau([QUESTION], 'answers');
    const session = await open();
    state.runs.push({ id: 'run-2', status: 'completed' });
    state.thread.push({ id: 'run-2:step:0', role: 'assistant', content: 'Refunded.' });

    await session.retryTurn();

    expect(await shown(session)).toEqual([ASKED, ANSWERED]);
    expect(session.failure).toBeUndefined();
    expect(state.sent).toEqual([]);
  });
});

describe('the line of a run that stopped, once newer messages are sent', () => {
  /** Every line that says why a run stopped, on any turn. */
  const lines = (session: ChatSessionState): string[] =>
    session.conversation.ids.flatMap((id) =>
      (resolveMessageNotes(session.conversation.messages[id]!) ?? []).flatMap((note) =>
        note.kind === 'stopped' ? note.id : [],
      ),
    );
  const sendTwice = async (session: ChatSessionState, check: () => void) => {
    for (const text of ['And 4472', 'And 4473']) {
      await session.send(text);
      await shown(session);
      check();
      expect(await session.refresh()).toBe(true);
      check();
    }
  };

  test.each([
    ['the retry answered', [QUESTION], ['answers'], 1],
    ['the retry answered after part of a reply', [QUESTION, PARTIAL], ['answers'], 1],
    ['the retry was still going when it was joined', [QUESTION], ['goes'], 1],
    ['the second retry answered', [QUESTION], ['fails', 'answers'], 2],
  ] as const)('stays off when %s, and after a reopen', async (_label, rows, retries, presses) => {
    const { open } = bureau(rows, ...retries, 'answers', 'answers');
    const session = await open();
    for (let press = 0; press < presses; press += 1) {
      await session.retryTurn();
      await shown(session);
    }
    expect(lines(session)).toEqual([]);

    await sendTwice(session, () => expect(lines(session)).toEqual([]));

    expect(lines(await open())).toEqual([]);
  });

  test('stays off when another tab’s retry answered, which only the rows say', async () => {
    const { open } = bureau([QUESTION], 'answers', 'answers', 'answers');
    const session = await open();
    const other = await open();
    expect(lines(session)).toEqual(['stopped:run-1']);
    await other.retryTurn();
    await other.send('Meanwhile');
    await shown(other);

    // This tab first reads the chat when the answered turn is no longer its last.
    expect(await session.refresh()).toBe(true);
    expect(lines(session)).toEqual([]);
    await session.send('And 4472');
    await shown(session);
    expect(lines(session)).toEqual([]);
  });

  test('stays off when another tab’s retry failed too, which only the newer line says', async () => {
    const { open } = bureau([QUESTION], 'fails', 'answers', 'answers');
    const session = await open();
    const other = await open();
    await other.retryTurn();
    expect(await session.refresh()).toBe(true);
    expect(lines(session)).toEqual(['stopped:run-2']);

    await sendTwice(session, () => expect(lines(session)).toEqual(['stopped:run-2']));
  });

  test('stays for a run the person stopped', async () => {
    const { state, open } = bureau([QUESTION, PARTIAL], 'answers', 'answers');
    state.runs[0]!.status = 'canceled';
    const session = await open();
    expect(lines(session)).toEqual(['stopped:run-1']);

    await sendTwice(session, () => expect(lines(session)).toEqual(['stopped:run-1']));
  });

  test('stays for a run the person stopped and then continued', async () => {
    const { state, open } = bureau([QUESTION, PARTIAL], 'answers', 'answers', 'answers');
    state.runs[0]!.status = 'canceled';
    const session = await open();
    await session.resumeTurn('run-1');
    await shown(session);
    expect(lines(session)).toEqual(['stopped:run-1']);

    await sendTwice(session, () => expect(lines(session)).toEqual(['stopped:run-1']));
  });

  test('shows the last run’s only after a reopen, which reads no earlier run’s', async () => {
    const { state, open } = bureau([QUESTION, PARTIAL], 'answers');
    state.runs[0]!.status = 'canceled';
    const session = await open();
    expect(lines(await open())).toEqual(['stopped:run-1']);

    await session.send('And 4472');
    await shown(session);
    expect(lines(session)).toEqual(['stopped:run-1']);
    expect(lines(await open())).toEqual([]);
  });
});

describe('a turn the Bureau does not go on with', () => {
  test.each([
    ['stopped inside a call', refusal('turn-interrupted-call')],
    ['reached its step or cost limit, or a guardrail', refusal('run-not-resumable')],
    ['took a follow-up', refusal('follow-up-delivered')],
    ['has a follow-up queued', refusal('follow-ups-queued')],
    ['finished with no answer', refusal('turn-finished')],
    ['was discarded', refusal('nothing-to-resume')],
    [
      'is an agent’s that Bureau does not run',
      fault('UnsupportedCapability', 501, { capability: 'resume-turn', httpStatus: 501 }),
    ],
    ['has something after it that the Bureau did not write', refusal('not-latest-turn')],
  ])('and that %s has its message sent again, once', async (_label, answer) => {
    const { state, open } = bureau([QUESTION], 'answers');
    const session = await open();
    state.refuses = answer;

    await session.retryTurn();

    expect(await shown(session)).toEqual([ASKED, ASKED, ANSWERED]);
    expect(state.sent).toHaveLength(1);
    expect(session.failure).toBeUndefined();
    // The failed attempt keeps its line, in a turn of its own (B06).
    expect(failedStopNoteId(session.conversation)).toBeUndefined();
  });

  const afterRunOf = (sent: string | undefined): unknown =>
    (JSON.parse(sent ?? '{}') as { forwardedProps?: Record<string, unknown> }).forwardedProps?.[
      'bureau.afterRunId'
    ];

  test('names the failed run with the message it sends again, and with no other', async () => {
    const { state, open } = bureau([QUESTION], 'answers', 'answers');
    const session = await open();
    state.refuses = refusal('run-not-resumable');

    await session.retryTurn();
    await shown(session);
    await session.send('Thanks');
    await shown(session);

    expect(state.sent.map(afterRunOf)).toEqual(['run-1', undefined]);
  });

  test('names it again when the message did not go out and is sent from its own row', async () => {
    const { state, open } = bureau([QUESTION], 'answers');
    const session = await open();
    state.refuses = refusal('run-not-resumable');
    state.unreadable = true;
    await session.retryTurn().catch(() => undefined);
    await waitUntil(() => !session.streaming, { message: 'the send to fail' });
    const row = session.lastQuestionId!;
    expect(row).not.toBe(QUESTION.id);
    expect(session.conversation.messages[row]?.metadata['_deliveryStatus']).toBe('failed');

    state.unreadable = false;
    await session.adapter.retryMessage?.(row);
    await shown(session);

    expect(state.sent.map(afterRunOf)).toEqual(['run-1']);
  });

  const FORMS = [
    ['before the first words', [QUESTION]],
    ['after part of a reply', [QUESTION, PARTIAL]],
  ] as const;

  test.each(
    FORMS.flatMap(([label, rows]) =>
      (['answers', 'goes', 'fails'] as const).map((run) => [label, run, rows] as const),
    ),
  )(
    'is not sent twice by two tabs, and the second shows how the chat went on, %s, when the run %s',
    async (_label, run, rows) => {
      const { state, open } = bureau(rows, run);
      const [first, second] = [await open(), await open()];
      state.refuses = refusal('run-not-resumable');

      await first.retryTurn();
      await shown(first);
      await second.retryTurn();
      await quietFor(5);

      expect(state.runs).toHaveLength(2);
      expect(state.sent.map(afterRunOf)).toEqual(['run-1', 'run-1']);
      // What the second tab drew for its own message is gone, and it shows the thread as it is.
      expect(await shown(second)).toEqual(state.thread.map((row) => `${row.role}:${row.content}`));
      expect(state.thread.filter((row) => row.content === QUESTION.content)).toHaveLength(2);
      expect(second.failure).toBeUndefined();
      expect(second.canRetryTurn).toBe(true);
      expect(failedStopNoteId(second.conversation)).toBe(
        run === 'fails' ? 'stopped:run-2' : undefined,
      );
    },
  );

  test('is taken off and said plainly when another start holds the thread and nothing went on', async () => {
    const { state, open } = bureau([QUESTION], 'answers');
    const session = await open();
    state.refuses = refusal('run-not-resumable');
    state.busy = true;

    await session.retryTurn();
    await waitUntil(() => session.failure !== undefined, { message: 'the page to say so' });

    expect(await shown(session)).toEqual([ASKED]);
    expect(session.failure).toBe(CHAT_COPY.stopLine.retryNotStarted);
    expect(session.failureOfRetry).toBe(true);
    // The next press sends it.
    state.busy = false;
    await session.retryTurn();
    expect(await shown(session)).toEqual([ASKED, ASKED, ANSWERED]);
  });

  test('is not sent, nor drawn, when the page joins another run just before it goes out', async () => {
    const { state, open } = bureau([QUESTION]);
    const session = await open();
    state.refuses = refusal('run-not-resumable');
    const send = session.send.bind(session);
    session.send = (text) => {
      state.runs.push({ id: 'run-2', status: 'running' });
      void session.attach({ rereading: true });
      return send(text);
    };

    await session.retryTurn();

    expect(await shown(session)).toEqual([ASKED, ANSWERED]);
    expect(state.sent).toEqual([]);
  });

  // No failed run is named with the message of a stopped turn, so nothing after this wait stops it.
  test.each([
    ['another run of the turn failed', 'failed', [ASKED]],
    ['the page began to join another run', 'running', [ASKED, ANSWERED]],
  ] as const)('is not sent when %s while a grant was being forgotten', async (_, status, after) => {
    const CALL = {
      id: 'run-1:step:0',
      role: 'assistant',
      content: '',
      toolCalls: [
        { id: 'call-1', type: 'function', function: { name: 'issue-refund', arguments: '{}' } },
      ],
    };
    const { state, open } = bureau([QUESTION, CALL]);
    state.runs[0]!.status = 'canceled';
    const session = await open();
    expect(failedStopNoteId(session.conversation)).toBeUndefined();
    const asked = Promise.withResolvers<void>();
    const forgotten = Promise.withResolvers<void>();
    state.forgetting = () => {
      asked.resolve();
      return forgotten.promise;
    };
    const tools = new Map([['issue-refund', { name: 'issue-refund', tier: 'external' as const }]]);
    const retried = session.retryTurn({ tools: tools as never });
    await asked.promise;

    // Another tab pressed Retry on the same message, and this page reads what became of it.
    state.runs.push({ id: 'run-2', status });
    const read = session.attach({ rereading: true });
    if (status === 'failed') await read;
    expect(session.lastQuestionId).toBe(QUESTION.id);
    forgotten.resolve();
    await retried;

    const rows = await shown(session);
    expect(rows.filter((row) => !row.startsWith('tool-call:'))).toEqual([...after]);
    expect(state.sent).toEqual([]);
  });

  test.each([
    ['still there', true, CHAT_COPY.stopLine.retryFailed],
    ['deleted', false, CHAT_COPY.gone.description],
    ['not to be read', undefined, CHAT_COPY.stopLine.retryMaybeDeleted],
  ])(
    'is not sent when the Bureau finds no chat to forget a grant in, which is %s',
    async (_label, stillThere, said) => {
      const CALL = {
        id: 'run-1:step:0',
        role: 'assistant',
        content: '',
        toolCalls: [
          { id: 'call-1', type: 'function', function: { name: 'issue-refund', arguments: '{}' } },
        ],
      };
      const { state, open } = bureau([QUESTION, CALL]);
      const session = await open();
      state.refuses = refusal('run-not-resumable');
      state.forgetting = async () => fault('NotFound', 404, { resource: 'context' });
      state.stillThere = stillThere;
      const tools = new Map([
        ['issue-refund', { name: 'issue-refund', tier: 'external' as const }],
      ]);

      await session.retryTurn({ tools: tools as never });

      expect(session.failure).toBe(said);
      expect(session.failureOfRetry).toBe(true);
      expect(state.sent).toEqual([]);
      expect(state.runs).toHaveLength(1);
    },
  );

  // The composer stays open while Retry asks, so the chat may go on before the answer comes.
  test.each([
    ['refuses to go on with the turn', () => refusal('run-not-resumable')],
    ['does not run the agent', () => fault('UnsupportedCapability', 501, { httpStatus: 501 })],
    ['names a newer run', () => refusal('not-latest-turn')],
    ['has lost the run', () => fault('NotFound', 404, { resource: 'run', httpStatus: 404 })],
    ['has lost the agent', () => fault('NotFound', 404, { resource: 'agent', httpStatus: 404 })],
    ['is shutting down', () => fault('Unavailable', 503, { httpStatus: 503 })],
    [
      'gives no answer',
      () => {
        throw new TypeError('The network connection was lost.');
      },
    ],
  ])(
    'sends nothing after a newer message, and says nothing of Retry, when the Bureau %s',
    async (_label, answer) => {
      const { state, open } = bureau([QUESTION], 'answers');
      const session = await open();
      const asked = Promise.withResolvers<void>();
      const answered = Promise.withResolvers<void>();
      state.held = async () => {
        asked.resolve();
        await answered.promise;
        return answer();
      };
      const retried = session.retryTurn();
      await asked.promise;

      await session.send('Never mind, what is the weather?');
      answered.resolve();
      await retried;

      expect(state.sent).toHaveLength(1);
      expect(state.sent[0]).toContain('Never mind');
      const rowsShown = await shown(session);
      expect(rowsShown.filter((row) => row === ASKED)).toHaveLength(1);
      expect(session.failure).toBeUndefined();
    },
  );

  test('keeps the failure of a newer message that went out while Retry asked', async () => {
    const { state, open } = bureau([QUESTION]);
    const session = await open();
    const asked = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<void>();
    state.held = async () => {
      asked.resolve();
      await answered.promise;
      return refusal('run-not-resumable');
    };
    const retried = session.retryTurn();
    await asked.promise;
    state.unreadable = true;
    await session.send('Never mind').catch(() => undefined);
    const said = session.failure;
    expect(said).toBeDefined();

    answered.resolve();
    await retried;

    expect(session.failure).toBe(said);
    expect(state.sent).toEqual([]);
  });

  const { retryNotStarted, retryWaits } = CHAT_COPY.stopLine;
  test.each([
    [
      'its process stopped, and the Bureau may go on with it',
      refusal('turn-recovering'),
      retryWaits,
    ],
    ['it is still going', refusal('turn-running'), retryNotStarted],
    ['the chat is archived', refusal('context-archived'), retryNotStarted],
    [
      'the Bureau is shutting down',
      fault('Unavailable', 503, { reason: 'shutting-down' }),
      retryNotStarted,
    ],
    [
      'the chat is gone',
      fault('NotFound', 404, { resource: 'context' }),
      CHAT_COPY.stopLine.retryMaybeDeleted,
    ],
    [
      'its agent is deleted',
      fault('NotFound', 404, { resource: 'agent', identifier: 'helper', httpStatus: 404 }),
      CHAT_COPY.composer.agentWentAway,
    ],
  ])('sends nothing when %s, and says so', async (_label, answer, said) => {
    const { state, open } = bureau([QUESTION]);
    const session = await open();
    state.refuses = answer;

    await session.retryTurn();

    expect(state.sent).toEqual([]);
    expect(state.runs).toHaveLength(1);
    expect(session.failure).toBe(said);
    expect(session.failureOfRetry).toBe(true);
  });

  test.each([
    ['error', false],
    ['owner-lost', false],
    ['maximum-steps', true],
    ['budget-exceeded', true],
  ])(
    'knows from the run’s record that one ended by %s is sent again: %s',
    async (reason, limit) => {
      const { state, open } = bureau([QUESTION]);
      state.finishReason = reason;

      const session = await open();
      expect(session.failedOnLimit).toBe(limit);
    },
  );

  test('sends nothing when it cannot read whether a newer run is there', async () => {
    const { state, open } = bureau([QUESTION]);
    const session = await open();
    state.refuses = refusal('not-latest-turn');
    state.tasksUnreadable = true;

    await session.retryTurn();

    expect(state.sent).toEqual([]);
    expect(session.failure).toBe(CHAT_COPY.stopLine.retryUnknown);
  });
});
