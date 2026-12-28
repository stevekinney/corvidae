/**
 * Where a message sent while a run is going stands on the page (COR-3678): after the reply it
 * arrived during and before the answer to it, through a dropped stream, a reload, and in a second
 * window. The session and its controller are real; the streams are the Bureau's events, scripted.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, test } from 'bun:test';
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
function openPage(run: ReturnType<typeof liveStream>, again?: ReturnType<typeof liveStream>) {
  let opened = false;
  restore ??= installFetchImplementation(async () =>
    Response.json({
      jsonrpc: '2.0',
      id: 1,
      result: { outcome: 'admitted', receipt: { id: 'row', state: 'accepted' }, tasks: [] },
    }),
  );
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

  test.each(['before', 'after'])(
    'is drawn once, in its place, when the stream drops %s the delivery event',
    async (when) => {
      const run = liveStream();
      const again = liveStream();
      const page = openPage(run, again);
      const turn = page.session.controller.adapter
        .sendMessage({ role: 'user', content: 'Start' }, [])
        .catch(() => undefined);
      run.write(started, step(0), ...reply('r0', 'First.'), stepEnd(0));
      await page.shows('Start', 'First.');
      await page.send('More');
      const start = row(page.idOf('Start'), 'user', 'Start');
      const more = row(page.idOf('More'), 'user', 'More');
      const first = row('r0', 'assistant', 'First.');
      if (when === 'after') {
        run.write(step(1), delivered(more.id));
        // A dropped stream loses what was not read yet, so the event is read first.
        await waitUntil(
          () =>
            page.session.conversation.messages[more.id]?.metadata['_deliveryStatus'] === undefined,
          { message: 'the delivery is read' },
        );
      }
      run.drop();
      await turn;

      // The Bureau's thread holds the message once the step has taken it. The run still has it.
      again.write(
        started,
        snapshot(...(when === 'after' ? [start, first, more] : [start, first])),
        running,
      );
      // Before the event, the page takes the dropped run for a failed one and sends the message as a
      // turn of its own. The Bureau refuses that as busy, and the page joins the run by itself.
      if (when === 'after') await page.session.reconnect();
      again.write(snapshot(start, first, more, row('r1', 'assistant', 'Second.')), finished);
      again.close();
      await page.shows('Start', 'First.', 'More', 'Second.');
      await waitUntil(() => !page.session.streaming, { message: 'the run ends' });

      expect(page.drawn().filter((content) => content === 'More')).toHaveLength(1);
      expect(page.drawn().slice(-2)).toEqual(['More', 'Second.']);
    },
  );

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
