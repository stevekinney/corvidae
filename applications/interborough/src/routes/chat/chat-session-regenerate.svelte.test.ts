/**
 * COR-3742 — after Regenerate the person sees the new answer, or a sentence with something to press,
 * whatever order the Bureau's answer, the page's reads and another turn come in. One press asks the
 * model once, and the answer it replaced is never shown as the new one.
 *
 * The Bureau is stubbed with a thread whose last answer `bureau.contexts.regenerate` replaces before
 * it answers, as the real one does, and with one answer per command.
 */
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, test } from 'bun:test';

import type { Fetcher } from '~/src/lib/bureau-client.ts';
import { installFetchImplementation } from '~/src/lib/live-source/fetch.test-support.ts';
import { ChatSessionState } from './chat-session.svelte.ts';

const THREAD = 'thread-1';
const OLD = 'The old answer.';
const NEW = 'The new answer.';

type Row = { readonly id: string; readonly role: string; readonly content: string };

const sse = (events: readonly unknown[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
const lost = () => new TypeError('The network connection was lost.');

let sessions: ChatSessionState[] = [];
let restore: (() => void) | undefined;
afterEach(() => {
  for (const session of sessions) session.dispose();
  sessions = [];
  restore?.();
  restore = undefined;
});

async function open() {
  const state = {
    thread: [
      { id: 'u1', role: 'user', content: 'A question' },
      { id: 'a1', role: 'assistant', content: OLD },
    ] as Row[],
    /** The commands the page sent, and those the model was asked for. */
    commands: [] as string[],
    asked: [] as string[],
    /** Holds, loses or refuses the Bureau's answer, once the answer is replaced. */
    answers: undefined as (() => Promise<Response | void> | Response | void) | undefined,
    /** Holds, loses or refuses one read, whose rows are those of the moment it was made. */
    reads: undefined as (() => Promise<Response | void> | Response | void) | undefined,
    /** The same for a look for a run to join. */
    joins: undefined as (() => Promise<Response | void> | Response | void) | undefined,
    readCount: 0,
    /** Ends the turn a message of the person's starts. */
    turn: Promise.withResolvers<void>(),
    /** How that turn's stream ends: with its reply, with the whole thread as well, or broken. */
    ends: 'plainly' as 'plainly' | 'with the thread' | 'broken',
    /** What becomes of the message that starts it. */
    starts: 'are taken' as 'are taken' | 'are lost' | 'are refused',
  };
  restore = installFetchImplementation(async (_input, init) => {
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
      method: string;
      params: { commandId: string };
    };
    if (body.method !== 'bureau.contexts.regenerate') {
      throw new Error(`Unexpected Bureau call: ${body.method}`);
    }
    state.commands.push(body.params.commandId);
    if (!state.asked.includes(body.params.commandId)) {
      state.asked.push(body.params.commandId);
      state.thread = state.thread.map((row) => (row.id === 'a1' ? { ...row, content: NEW } : row));
    }
    return (
      (await state.answers?.()) ??
      Response.json({ jsonrpc: '2.0', id: 1, result: { contextId: THREAD, messageId: 'a1' } })
    );
  });
  const fetchAgUi: Fetcher = async (url, init) => {
    const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    if (target.endsWith('/jsonrpc')) {
      return Response.json({ jsonrpc: '2.0', id: 1, result: { tasks: [], nextPageToken: null } });
    }
    if (target.endsWith('/messages')) {
      state.readCount += 1;
      const messages = state.thread;
      return (await state.reads?.()) ?? Response.json({ threadId: THREAD, messages });
    }
    if (target.endsWith('/cancel')) return Response.json({ runId: 'run-2', status: 'aborting' });
    if (target.includes('/threads/')) {
      return (
        (await state.joins?.()) ??
        sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }])
      );
    }
    const { messages } = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
      messages: Row[];
    };
    const held = new Set(state.thread.map((row) => row.id));
    state.thread = [...state.thread, ...messages.filter((row) => !held.has(row.id))];
    if (state.starts === 'are lost') throw lost();
    if (state.starts === 'are refused') {
      return sse([{ type: 'RUN_ERROR', message: 'It adds nothing.', code: 'INVALID_INPUT' }]);
    }
    const metadata = { '@lostgradient/bureau': { runId: 'run-2', sessionId: THREAD } };
    const line = (event: object) =>
      new TextEncoder().encode(`id: 1\ndata: ${JSON.stringify({ ...event, metadata })}\n\n`);
    return new Response(
      new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(line({ type: 'RUN_STARTED', threadId: THREAD, runId: 'run-2' }));
          await state.turn.promise;
          if (state.ends === 'broken') {
            controller.error(lost());
            return;
          }
          const reply = { id: 'a2', role: 'assistant', content: 'The next answer.' };
          state.thread = [...state.thread, reply];
          controller.enqueue(
            line({ type: 'TEXT_MESSAGE_START', messageId: 'a2', role: 'assistant' }),
          );
          controller.enqueue(
            line({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'a2', delta: reply.content }),
          );
          controller.enqueue(line({ type: 'TEXT_MESSAGE_END', messageId: 'a2' }));
          if (state.ends === 'with the thread') {
            controller.enqueue(line({ type: 'MESSAGES_SNAPSHOT', messages: state.thread }));
          }
          controller.enqueue(
            line({
              type: 'RUN_FINISHED',
              threadId: THREAD,
              runId: 'run-2',
              outcome: { type: 'success' },
            }),
          );
          controller.close();
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  };
  const session = new ChatSessionState({
    sessionId: THREAD,
    agentName: () => 'assistant',
    fetch: fetchAgUi,
  });
  sessions.push(session);
  await session.attach();
  expect(shown(session)).toBe(OLD);
  return { state, session };
}

/** What the page shows as the answer that was regenerated. */
const shown = (session: ChatSessionState) => session.conversation.messages['a1']?.content;
const status = (session: ChatSessionState) => session.regeneration?.status;

/** The new answer is on screen, and nothing says it is being written, read or missing. */
async function settled(session: ChatSessionState): Promise<void> {
  await waitUntil(() => session.regeneration === undefined, {
    message: 'nothing to be said of the answer',
  });
  expect(shown(session)).toBe(NEW);
}

/** Holds the first call, and answers every later one. */
function once(held: Promise<Response | void>) {
  let calls = 0;
  return () => {
    calls += 1;
    return calls === 1 ? held : undefined;
  };
}

describe('the new answer shows', () => {
  test('when nothing else goes on, after one request', async () => {
    const { state, session } = await open();
    await session.regenerateAnswer('a1');
    await settled(session);
    expect(state.commands).toHaveLength(1);
  });

  test('when a read made before the Bureau answered gives the old answer back after it', async () => {
    const { state, session } = await open();
    const early = Promise.withResolvers<Response | void>();
    const answer = Promise.withResolvers<void>();
    state.answers = () => answer.promise;
    const pressed = session.regenerateAnswer('a1');
    await waitUntil(() => state.asked.length === 1, { message: 'the Bureau to be asked' });
    state.reads = once(early.promise);
    const reread = session.attach({ rereading: true });
    await waitUntil(() => state.readCount === 2, { message: 'the early read to be out' });
    answer.resolve();
    await quietFor(20);
    expect(status(session)).not.toBe('failed');
    early.resolve(
      Response.json({
        threadId: THREAD,
        messages: [state.thread[0], { id: 'a1', role: 'assistant', content: OLD }],
      }),
    );
    await Promise.all([pressed, reread]);
    await settled(session);
  });

  test('when a message went out before the Bureau answered, once its turn is over', async () => {
    const { state, session } = await open();
    const answer = Promise.withResolvers<void>();
    state.answers = () => answer.promise;
    const pressed = session.regenerateAnswer('a1');
    await waitUntil(() => state.asked.length === 1, { message: 'the Bureau to be asked' });
    const sent = session.send('And another');
    await waitUntil(() => session.streaming, { message: 'the next turn to go' });
    answer.resolve();
    await pressed;
    // The old answer is still on screen, so the page says that the new one is on its way.
    expect(shown(session)).toBe(OLD);
    expect(session.regeneration).toMatchObject({ messageId: 'a1', status: 'reading' });
    state.turn.resolve();
    await sent;
    await settled(session);
    expect(session.conversation.messages['a2']?.content).toBe('The next answer.');
  });

  test('when a message goes out while the new answer is read', async () => {
    const { state, session } = await open();
    const read = Promise.withResolvers<Response | void>();
    state.reads = once(read.promise);
    const pressed = session.regenerateAnswer('a1');
    await waitUntil(() => state.readCount === 2, { message: 'the read to be out' });
    const sent = session.send('And another');
    await waitUntil(() => session.streaming, { message: 'the next turn to go' });
    read.resolve();
    await pressed;
    await quietFor(20);
    expect(status(session)).toBe('reading');
    state.turn.resolve();
    await sent;
    await settled(session);
  });

  test('as another tab replaced it since, when that came before the read', async () => {
    const { state, session } = await open();
    state.reads = once(new Promise(() => {}));
    await session.regenerateAnswer('a1');
    await waitUntil(() => state.readCount === 2, { message: 'the read to be out' });
    const newest = 'The answer another tab asked for.';
    state.thread = state.thread.map((row) => (row.id === 'a1' ? { ...row, content: newest } : row));

    session.readAnswerAgain('a1');

    await waitUntil(() => session.regeneration === undefined, { message: 'the answer to show' });
    expect(shown(session)).toBe(newest);
    expect(state.commands).toHaveLength(1);
  });

  test('though what the thread waits on could not be read after it', async () => {
    const { state, session } = await open();
    state.joins = () => Promise.reject(lost());
    await session.regenerateAnswer('a1');
    await settled(session);
  });
});

describe('a new answer that does not arrive', () => {
  test('is said to be written once it is, and a press reads it again and asks for none', async () => {
    const { state, session } = await open();
    // A read that is never answered: the request never left the browser, or its answer never came.
    state.reads = once(new Promise(() => {}));
    void session.regenerateAnswer('a1');
    await waitUntil(() => state.readCount === 2, { message: 'the read to be out' });
    expect(status(session)).toBe('reading');
    expect(shown(session)).toBe(OLD);

    session.readAnswerAgain('a1');
    expect(session.regeneration).toMatchObject({ status: 'reading', again: true });

    await settled(session);
    expect(state.commands).toHaveLength(1);
  });

  test('is read again past a look for a run that is never answered', async () => {
    const { state, session } = await open();
    const answer = Promise.withResolvers<void>();
    state.answers = () => answer.promise;
    void session.regenerateAnswer('a1');
    await waitUntil(() => state.asked.length === 1, { message: 'the Bureau to be asked' });
    state.joins = once(new Promise(() => {}));
    void session.attach({ rereading: true });
    answer.resolve();
    await waitUntil(() => status(session) === 'reading', { message: 'the answer to be written' });

    session.readAnswerAgain('a1');

    await settled(session);
    expect(state.commands).toHaveLength(1);
  });

  test.each([
    ['failed', () => Promise.reject(lost())],
    ['was refused', () => new Response(null, { status: 500 })],
    ['found no chat', () => new Response(null, { status: 404 })],
  ])(
    'is said to be saved and not loaded when the read %s, until a press loads it',
    async (_how, reads) => {
      const { state, session } = await open();
      state.reads = reads;
      await session.regenerateAnswer('a1');
      await waitUntil(() => status(session) === 'unread', { message: 'the page to say so' });
      expect(shown(session)).toBe(OLD);
      state.reads = undefined;

      session.readAnswerAgain('a1');

      await settled(session);
      expect(state.commands).toHaveLength(1);
    },
  );

  /** The new answer is written, and the page's read of it failed. */
  async function unread() {
    const page = await open();
    page.state.reads = () => Promise.reject(lost());
    await page.session.regenerateAnswer('a1');
    await waitUntil(() => status(page.session) === 'unread', { message: 'the page to say so' });
    return page;
  }

  /** As {@link unread}, and then a turn of another message's loses its stream. */
  async function unreadAfterALostStream() {
    const page = await unread();
    page.state.ends = 'broken';
    const sent = page.session.send('And another').catch(() => undefined);
    await waitUntil(() => page.session.streaming, { message: 'the next turn to go' });
    page.state.joins = () => Promise.reject(lost());
    page.state.turn.resolve();
    await sent;
    await waitUntil(() => page.session.reconnectAttempt > 0, { message: 'the page to reconnect' });
    expect(status(page.session)).toBe('unread');
    expect(shown(page.session)).toBe(OLD);
    return page;
  }

  test('is no longer said to be missing once the end of another turn brings it', async () => {
    const { state, session } = await unread();
    state.ends = 'with the thread';
    const sent = session.send('And another');
    await waitUntil(() => session.streaming, { message: 'the next turn to go' });
    state.turn.resolve();
    await sent;
    await settled(session);
  });

  test('is no longer said to be missing once a Stop brings it', async () => {
    const { state, session } = await unreadAfterALostStream();
    state.reads = undefined;
    await session.adapter.stopGenerating!('row');
    await settled(session);
  });

  test('is no longer said to be missing once a read after a repeated message brings it', async () => {
    const { state, session } = await unread();
    state.starts = 'are lost';
    await session.send('And another').catch(() => undefined);
    const row = session.conversation.ids.at(-1)!;
    expect(session.conversation.messages[row]?.metadata['_deliveryStatus']).toBe('failed');
    // The thread took it, and the read before it is sent again is from before that.
    const before = state.thread.filter(({ id }) => id !== row);
    let reads = 0;
    state.reads = () => {
      reads += 1;
      if (reads === 1) return Response.json({ threadId: THREAD, messages: before });
      return reads === 2 ? undefined : Promise.reject(lost());
    };
    state.starts = 'are refused';
    await session.adapter.retryMessage!(row).catch(() => undefined);
    await settled(session);
  });

  test('is still said to be missing when the page rejoins a run from where it left it', async () => {
    const { state, session } = await unreadAfterALostStream();
    // What follows the page's cursor, with no transcript: the rows are the page's own.
    state.joins = () =>
      sse([
        { type: 'RUN_STARTED', threadId: THREAD, runId: 'run-2' },
        { type: 'STATE_SNAPSHOT', snapshot: {} },
        { type: 'RUN_FINISHED', threadId: THREAD, runId: 'run-2', outcome: { type: 'success' } },
      ]);
    await session.reconnect();
    await waitUntil(() => !session.streaming && !session.attaching, { message: 'the run to end' });
    expect(shown(session)).toBe(OLD);
    expect(status(session)).toBe('unread');
  });

  test('is no longer said to be missing when it says what the old one said', async () => {
    const { state, session } = await unread();
    state.thread = state.thread.map((row) => (row.id === 'a1' ? { ...row, content: OLD } : row));
    state.reads = undefined;
    await session.refresh();
    await waitUntil(() => session.regeneration === undefined, { message: 'the sentence to go' });
    expect(shown(session)).toBe(OLD);
  });

  test('is not said to have failed once a later read brings it, though the request’s answer was lost', async () => {
    const { state, session } = await open();
    state.answers = () => Promise.reject(lost());
    await session.regenerateAnswer('a1');
    expect(status(session)).toBe('failed');
    await session.refresh();
    await settled(session);
  });

  test('is said to have failed still after a read that brings the old one', async () => {
    const { state, session } = await open();
    state.answers = () => Promise.reject(lost());
    await session.regenerateAnswer('a1');
    state.thread = state.thread.map((row) => (row.id === 'a1' ? { ...row, content: OLD } : row));
    await session.refresh();
    expect(shown(session)).toBe(OLD);
    expect(status(session)).toBe('failed');
  });

  test.each(['reading', 'unread'] as const)(
    'gives way to another when Regenerate is pressed while it is %s',
    async (while_) => {
      const { state, session } = await open();
      state.reads =
        while_ === 'unread' ? () => Promise.reject(lost()) : once(new Promise(() => {}));
      await session.regenerateAnswer('a1');
      await waitUntil(() => status(session) === while_ && state.readCount === 2, {
        message: 'the page to say so',
      });
      state.reads = undefined;

      await session.regenerateAnswer('a1');

      await settled(session);
      // A command of its own: the same one would only give the first answer back.
      expect(new Set(state.commands).size).toBe(2);
      expect(state.asked).toHaveLength(2);
    },
  );

  test('is asked for under the same command when the answer to the request was lost', async () => {
    const { state, session } = await open();
    state.answers = () => Promise.reject(lost());
    await session.regenerateAnswer('a1');
    expect(status(session)).toBe('failed');
    state.answers = undefined;

    await session.regenerateAnswer('a1');

    await settled(session);
    expect(state.commands).toHaveLength(2);
    expect(state.asked).toHaveLength(1);
  });

  test('is one request when it is pressed twice while the model writes', async () => {
    const { state, session } = await open();
    const answer = Promise.withResolvers<void>();
    state.answers = () => answer.promise;
    const presses = [session.regenerateAnswer('a1'), session.regenerateAnswer('a1')];
    answer.resolve();
    await Promise.all(presses);
    await settled(session);
    expect(state.commands).toHaveLength(1);
  });

  test('is not waited for once the person left the chat', async () => {
    const { state, session } = await open();
    const read = Promise.withResolvers<Response | void>();
    state.reads = once(read.promise);
    const pressed = session.regenerateAnswer('a1');
    await waitUntil(() => state.readCount === 2, { message: 'the read to be out' });
    session.dispose();
    read.resolve();
    await pressed;
    await quietFor(20);
    expect(shown(session)).toBe(OLD);
    expect(state.readCount).toBe(2);
  });
});
