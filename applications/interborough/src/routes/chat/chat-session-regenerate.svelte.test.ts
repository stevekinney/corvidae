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
    const line = (event: object) => new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
    return new Response(
      new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(line({ type: 'RUN_STARTED', threadId: THREAD, runId: 'run-2' }));
          await state.turn.promise;
          const reply = { id: 'a2', role: 'assistant', content: 'The next answer.' };
          state.thread = [...state.thread, reply];
          controller.enqueue(
            line({ type: 'TEXT_MESSAGE_START', messageId: 'a2', role: 'assistant' }),
          );
          controller.enqueue(
            line({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'a2', delta: reply.content }),
          );
          controller.enqueue(line({ type: 'TEXT_MESSAGE_END', messageId: 'a2' }));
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

    await session.regenerateAnswer('a1');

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

    await session.regenerateAnswer('a1');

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

    await session.regenerateAnswer('a1');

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

      await session.regenerateAnswer('a1');

      await settled(session);
      expect(state.commands).toHaveLength(1);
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
