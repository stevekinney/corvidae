/**
 * Where a message sent while a run is going stands on the page (COR-3678): after the reply it
 * arrived during and before the answer to it, through a dropped stream, a reload, and in a second
 * window. The session and its controller are real; the streams are the Bureau's events, scripted.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { installFetchImplementation } from '~/src/lib/live-source/fetch.test-support.ts';
import { ChatSessionState } from './chat-session.svelte.ts';

const THREAD = 'thread-1';
const sessions: ChatSessionState[] = [];
let restore: (() => void) | undefined;
afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
  restore?.();
  restore = undefined;
});

/** A stream the test writes to as the Bureau would, and closes or drops. */
function liveStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(opened) {
      controller = opened;
    },
  });
  return {
    response: () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
    write: (...events: unknown[]) => {
      for (const event of events)
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
    },
    close: () => controller.close(),
    drop: () => controller.error(new TypeError('drop')),
  };
}

const started = { type: 'RUN_STARTED', threadId: THREAD, runId: 'run-1' };
const running = { type: 'STATE_SNAPSHOT', snapshot: {} };
const finished = {
  type: 'RUN_FINISHED',
  threadId: THREAD,
  runId: 'run-1',
  outcome: { type: 'success' },
};
const row = (id: string, role: 'user' | 'assistant', content: string) => ({ id, role, content });
const snapshot = (...messages: unknown[]) => ({ type: 'MESSAGES_SNAPSHOT', messages });
const step = (index: number) => ({ type: 'STEP_STARTED', stepName: `step-${index}` });
const stepEnd = (index: number) => ({ type: 'STEP_FINISHED', stepName: `step-${index}` });
const reply = (id: string, delta: string) => [
  { type: 'TEXT_MESSAGE_START', messageId: id, role: 'assistant' },
  { type: 'TEXT_MESSAGE_CONTENT', messageId: id, delta },
  { type: 'TEXT_MESSAGE_END', messageId: id },
];
const called = [
  { type: 'TOOL_CALL_START', toolCallId: 'call', toolCallName: 'read' },
  { type: 'TOOL_CALL_ARGS', toolCallId: 'call', delta: '{}' },
  { type: 'TOOL_CALL_END', toolCallId: 'call' },
];
const answered = {
  type: 'TOOL_CALL_RESULT',
  messageId: 'result',
  toolCallId: 'call',
  content: 'x',
};
const delivered = (...inputIds: string[]) => ({
  type: 'CUSTOM',
  name: 'bureau.inputs-delivered',
  value: { runId: 'run-1', inputIds },
});

/** What the Bureau answers a start with while the thread's run is going. */
const busy = () =>
  new Response(
    `data: ${JSON.stringify({ type: 'RUN_ERROR', code: 'THREAD_BUSY', message: 'Busy' })}\n\n`,
    { headers: { 'content-type': 'text/event-stream' } },
  );

/** A page that reads `run` when it starts a run, and `again` when it joins the run afresh. */
function openPage(
  run: ReturnType<typeof liveStream>,
  again?: ReturnType<typeof liveStream>,
  receipt: Promise<void> = Promise.resolve(),
) {
  let opened = false;
  restore ??= installFetchImplementation(async (_input, init) => {
    // Only a sent input waits for its receipt; the page's other calls answer at once.
    const body = typeof init?.body === 'string' ? init.body : '';
    if (body.includes('bureau.contexts.input')) await receipt;
    return Response.json({
      jsonrpc: '2.0',
      id: 1,
      result: { outcome: 'admitted', receipt: { id: 'row', state: 'accepted' }, tasks: [] },
    });
  });
  const asked: string[] = [];
  const session = new ChatSessionState({
    sessionId: THREAD,
    agentName: () => 'assistant',
    fetch: async (input, init) => {
      asked.push(
        `${init?.method ?? 'GET'} ${String(input instanceof Request ? input.url : input)}`,
      );
      if (!opened) {
        opened = true;
        return run.response();
      }
      if (init?.method === 'POST') return busy();
      if (again === undefined) throw new Error(`No stream left for ${asked.at(-1)}`);
      return again.response();
    },
  });
  sessions.push(session);
  const drawn = () =>
    session.conversation.ids.flatMap((id) => {
      const message = session.conversation.messages[id]!;
      if (message.hidden) return [];
      if (message.toolCall) return ['call'];
      if (message.toolResult) return ['result'];
      return typeof message.content === 'string' && message.content !== '' ? [message.content] : [];
    });
  const idOf = (content: string) =>
    session.conversation.ids.find((id) => session.conversation.messages[id]?.content === content)!;
  const send = (content: string) =>
    session.controller.adapter.sendRunInput!(THREAD, { role: 'user', content }, []);
  const shows = (...rows: string[]) =>
    waitUntil(() => drawn().join('|') === rows.join('|'), { message: `drawn: ${rows.join('|')}` });
  return { session, asked, drawn, idOf, send, shows };
}

describe('Retry on a message a busy thread refused while the page was rejoining', () => {
  test('puts it where the thread gets it, after the reply it waited out', async () => {
    const run = liveStream();
    const again = liveStream();
    const thread: unknown[] = [];
    let opened = false;
    let starts = 0;
    restore = installFetchImplementation(async () =>
      Response.json({ jsonrpc: '2.0', id: 1, result: {} }),
    );
    const answer = (...events: unknown[]) =>
      new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
        headers: { 'content-type': 'text/event-stream' },
      });
    const session = new ChatSessionState({
      sessionId: THREAD,
      agentName: () => 'assistant',
      fetch: async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.endsWith('/messages')) return Response.json({ threadId: THREAD, messages: thread });
        if (!opened) {
          opened = true;
          return run.response();
        }
        if (init?.method !== 'POST') return again.response();
        if (!url.endsWith('/run')) return new Response('', { status: 404 });
        starts += 1;
        if (starts === 1) return busy();
        return answer({ ...started, runId: 'run-2' }, ...reply('r2', 'Again.'), {
          ...finished,
          runId: 'run-2',
        });
      },
    });
    sessions.push(session);
    const drawn = () =>
      session.conversation.ids.flatMap((id) => {
        const message = session.conversation.messages[id]!;
        return !message.hidden && typeof message.content === 'string' && message.content !== ''
          ? [message.content]
          : [];
      });
    const shows = (...rows: string[]) =>
      waitUntil(() => drawn().join('|') === rows.join('|'), {
        message: `drawn: ${rows.join('|')}`,
      });
    const turn = session.controller.adapter
      .sendMessage({ role: 'user', content: 'Start' }, [])
      .catch(() => undefined);
    run.write(started, step(0), ...reply('r0', 'Partly.'));
    await shows('Start', 'Partly.');
    const opener = row(session.conversation.ids[0]!, 'user', 'Start');
    run.drop();
    await turn;
    // While the run is to be read again, the broken stream is no failure to tell.
    expect(session.failure).toBeUndefined();
    const sent = session.adapter
      .sendMessage({ role: 'user', content: 'Next' }, [])
      .catch(() => undefined);
    await sent;
    // The refused send says nothing of the stream: the run is still to be read again.
    expect(session.runDropped).toBe(true);
    // The run is still going when the page reads it again: its reply is drawn after the row.
    thread.push(opener);
    again.write(started, snapshot(opener), running);
    await shows('Start', 'Next');
    thread.push(row('r1', 'assistant', 'First.'));
    again.write(...reply('r1', 'First.'), finished);
    again.close();
    await shows('Start', 'Next', 'First.');
    await waitUntil(() => !session.streaming && !session.runDropped, {
      message: 'the run is over',
    });
    const next = session.conversation.ids.find(
      (id) => session.conversation.messages[id]?.content === 'Next',
    )!;

    await session.adapter.retryMessage!(next);

    expect(starts).toBe(2);
    expect(drawn()).toEqual(['Start', 'First.', 'Next', 'Again.']);
  });
});

describe('a message sent during a reply', () => {
  test('stands after the tool’s result and before the answer, through the run’s end', async () => {
    const run = liveStream();
    const page = openPage(run);
    const turn = page.session.controller.adapter.sendMessage(
      { role: 'user', content: 'Start' },
      [],
    );
    run.write(started, step(0), ...reply('r0', 'First.'), ...called);
    await page.shows('Start', 'First.', 'call');
    await page.send('More');
    run.write(
      answered,
      stepEnd(0),
      step(1),
      delivered(page.idOf('More')),
      ...reply('r1', 'Second.'),
    );
    await page.shows('Start', 'First.', 'call', 'result', 'More', 'Second.');
    // A run that took input ends with the thread.
    run.write(
      stepEnd(1),
      snapshot(
        row(page.idOf('Start'), 'user', 'Start'),
        row('r0', 'assistant', 'First.'),
        {
          id: 'called',
          role: 'assistant',
          toolCalls: [
            { id: 'call', type: 'function', function: { name: 'read', arguments: '{}' } },
          ],
        },
        { id: 'result', role: 'tool', toolCallId: 'call', content: 'x' },
        row(page.idOf('More'), 'user', 'More'),
        row('r1', 'assistant', 'Second.'),
      ),
      finished,
    );
    run.close();
    await turn;

    expect(page.drawn()).toEqual(['Start', 'First.', 'call', 'result', 'More', 'Second.']);
  });

  const receipts = [
    'before the delivery event',
    'between it and the answer',
    'after the answer',
    'after the run ends',
  ];
  test.each(
    ['before', 'after'].flatMap((drop) => receipts.map((receipt) => [drop, receipt] as const)),
  )(
    'is drawn once, in its place, when the stream drops %s the delivery event and the receipt comes %s',
    async (drop, receipt) => {
      const run = liveStream();
      const again = liveStream();
      const owed = Promise.withResolvers<void>();
      const page = openPage(run, again, owed.promise);
      const delivery = spyOn(page.session.controller, 'markFollowUpsDelivered');
      const turn = page.session.controller.adapter
        .sendMessage({ role: 'user', content: 'Start' }, [])
        .catch(() => undefined);
      run.write(started, step(0), ...reply('r0', 'First.'), stepEnd(0));
      await page.shows('Start', 'First.');
      const sent = page.send('More').catch(() => undefined);
      const start = row(page.idOf('Start'), 'user', 'Start');
      const more = row(page.idOf('More'), 'user', 'More');
      const first = row('r0', 'assistant', 'First.');
      const receive = async () => {
        owed.resolve();
        await sent;
      };
      if (receipt === 'before the delivery event') await receive();
      if (drop === 'after') {
        run.write(step(1), delivered(more.id));
        // A dropped stream loses what was not read yet, so the event is read first.
        await waitUntil(() => delivery.mock.calls.length === 1, {
          message: 'the delivery is read',
        });
        if (receipt === 'between it and the answer') await receive();
      }
      run.drop();
      await turn;

      // The Bureau's thread holds the message once the step has taken it. The run still has it.
      again.write(
        started,
        snapshot(...(drop === 'after' ? [start, first, more] : [start, first])),
        running,
      );
      await page.session.reconnect();
      if (drop === 'before') {
        // A stream resumed from its cursor replays the event the dropped one lost.
        again.write(delivered(more.id));
        await waitUntil(() => delivery.mock.calls.length === 1, {
          message: 'the delivery is read',
        });
        if (receipt === 'between it and the answer') await receive();
      }
      again.write(snapshot(start, first, more, row('r1', 'assistant', 'Second.')));
      await page.shows('Start', 'First.', 'More', 'Second.');
      if (receipt === 'after the answer') await receive();
      again.write(finished);
      again.close();
      await waitUntil(() => !page.session.streaming, { message: 'the run ends' });
      if (receipt === 'after the run ends') await receive();

      expect(page.drawn()).toEqual(['Start', 'First.', 'More', 'Second.']);
      // A dropped run has not ended, so the page asks to start no second turn, and nothing it
      // took reads as failed.
      expect(
        page.asked.filter((request) => request.startsWith('POST') && request.endsWith('/run')),
      ).toHaveLength(1);
      expect(
        page.session.conversation.ids.filter(
          (id) => page.session.conversation.messages[id]?.metadata['_deliveryStatus'] !== undefined,
        ),
      ).toEqual([]);
      expect(page.session.failure).toBeUndefined();
    },
  );

  test('is not sent again when a rejoined run that showed it taken then fails', async () => {
    const run = liveStream();
    const again = liveStream();
    const page = openPage(run, again);
    const turn = page.session.controller.adapter
      .sendMessage({ role: 'user', content: 'Start' }, [])
      .catch(() => undefined);
    run.write(started, step(0), ...reply('r0', 'First.'));
    await page.shows('Start', 'First.');
    await page.send('More');
    run.drop();
    await turn;
    // The delivery event goes unread: the snapshot alone says the run took the message.
    again.write(
      started,
      snapshot(
        row(page.idOf('Start'), 'user', 'Start'),
        row('r0', 'assistant', 'First.'),
        row(page.idOf('More'), 'user', 'More'),
      ),
      running,
    );
    await page.session.reconnect();
    again.write({
      type: 'RUN_ERROR',
      code: 'RUN_FAILED',
      message: 'Failed',
      metadata: { '@lostgradient/bureau': { runId: 'run-1', sessionId: THREAD } },
    });
    again.close();
    await waitUntil(() => page.session.failure !== undefined && !page.session.streaming, {
      message: 'the run fails',
    });

    expect(page.drawn()).toEqual(['Start', 'First.', 'More']);
    expect(
      page.asked.filter((request) => request.startsWith('POST') && request.endsWith('/run')),
    ).toHaveLength(1);
  });

  test('stands in the thread’s order when the page is loaded again while the run goes', async () => {
    const run = liveStream();
    const page = openPage(run);
    run.write(
      started,
      snapshot(
        row('u1', 'user', 'Start'),
        row('r0', 'assistant', 'First.'),
        row('u2', 'user', 'More'),
      ),
      running,
    );
    await page.session.attach();
    run.write(
      snapshot(
        row('u1', 'user', 'Start'),
        row('r0', 'assistant', 'First.'),
        row('u2', 'user', 'More'),
        row('r1', 'assistant', 'Second.'),
      ),
      finished,
    );
    run.close();

    await page.shows('Start', 'First.', 'More', 'Second.');
  });

  test('stands in its place in a second window once the run has ended', async () => {
    const run = liveStream();
    const page = openPage(run);
    const before = [row('u1', 'user', 'Start'), row('r0', 'assistant', 'First.')];
    run.write(started, snapshot(...before), running);
    await page.session.attach();
    await page.shows('Start', 'First.');
    // The second window never sent it: the delivery event names a row it does not hold.
    run.write(delivered('u2'));
    run.write(
      snapshot(...before, row('u2', 'user', 'More'), row('r1', 'assistant', 'Second.')),
      finished,
    );
    run.close();

    await page.shows('Start', 'First.', 'More', 'Second.');
  });
});

describe('a message the thread does not hold once its run has ended', () => {
  /** The run drops with `More` on the page, and the read after it finds no run going. */
  async function dropped(receipt: 'taken' | 'offline') {
    const run = liveStream();
    const thread = [row('u1', 'user', 'Start'), row('r0', 'assistant', 'First.')];
    const starts: { content: unknown }[][] = [];
    let opened = false;
    const asked: string[] = [];
    restore = installFetchImplementation(async (_input, init) => {
      const body = typeof init?.body === 'string' ? init.body : '';
      asked.push(body);
      if (receipt === 'offline' && body.includes('bureau.contexts.input'))
        throw new TypeError('offline');
      return Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: { outcome: 'admitted', receipt: { id: 'row', state: 'accepted' }, tasks: [] },
      });
    });
    const answer = (...events: unknown[]) =>
      new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
        headers: { 'content-type': 'text/event-stream' },
      });
    const session = new ChatSessionState({
      sessionId: THREAD,
      agentName: () => 'assistant',
      fetch: async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.endsWith('/messages')) return Response.json({ threadId: THREAD, messages: thread });
        if (!opened) {
          opened = true;
          return run.response();
        }
        if (init?.method !== 'POST')
          return answer({ type: 'RUN_ERROR', code: 'RUN_NOT_FOUND', message: 'None' });
        // The page also asks for the thread's tasks by POST.
        if (!url.endsWith('/run')) return new Response('', { status: 404 });
        const body = typeof init.body === 'string' ? init.body : '';
        starts.push((JSON.parse(body) as { messages: { content: unknown }[] }).messages);
        return answer({ ...started, runId: 'run-2' }, { ...finished, runId: 'run-2' });
      },
    });
    sessions.push(session);
    const rows = () => session.conversation.ids.map((id) => session.conversation.messages[id]!);
    const turn = session.controller.adapter
      .sendMessage({ role: 'user', content: 'Start' }, [])
      .catch(() => undefined);
    // The thread holds the opener under the page's own identifier.
    await waitUntil(() => rows().length > 0, { message: 'the opener draws' });
    thread[0] = row(rows()[0]!.id, 'user', 'Start');
    run.write(started, step(0), ...reply('r1', 'Partly.'));
    await waitUntil(() => rows().some((message) => message.content === 'Partly.'), {
      message: 'the reply draws',
    });
    await session.controller.adapter
      .sendRunInput?.(THREAD, { role: 'user', content: 'More' }, [])
      ?.catch(() => undefined);
    run.drop();
    await turn;
    await session.reconnect();
    const more = () => rows().filter((message) => message.content === 'More');
    return { session, starts, more, rows, thread, asked };
  }

  test.each(['taken', 'offline'] as const)(
    'stays on the page as not sent, last, when the receipt was %s',
    async (receipt) => {
      const page = await dropped(receipt);

      expect(page.more().map((message) => message.metadata['_deliveryStatus'])).toEqual(['failed']);
      expect(page.rows().at(-1)?.content).toBe('More');
    },
  );

  test('is not sent along with the next message, nor after its run', async () => {
    const page = await dropped('taken');
    await page.session.adapter.sendMessage({ role: 'user', content: 'Next' }, []);

    expect(page.starts).toHaveLength(1);
    expect(page.starts[0]!.map((message) => message.content)).not.toContain('More');
    expect(page.more().map((message) => message.metadata['_deliveryStatus'])).toEqual(['failed']);
  });

  test('is sent once when the person sends it again', async () => {
    const page = await dropped('taken');
    await page.session.adapter.retryMessage?.(page.more()[0]!.id);

    expect(page.starts).toHaveLength(1);
    expect(page.starts[0]!.at(-1)?.content).toBe('More');
    expect(page.more().map((message) => message.metadata['_deliveryStatus'])).toEqual([undefined]);
  });

  test('leaves the page when the person removes it, without asking the Bureau', async () => {
    const page = await dropped('taken');
    const before = page.asked.length;
    await page.session.adapter.removeRunInput?.(page.more()[0]!.id);

    expect(page.more()).toEqual([]);
    expect(page.asked.slice(before)).toEqual([]);
  });
});
