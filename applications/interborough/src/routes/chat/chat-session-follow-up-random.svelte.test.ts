/**
 * Messages sent during a run, in random orders of send, receipt (or its loss), delivery, dropped
 * stream, rejoin, run end and run error (COR-3678). A rejoin takes either shape the Bureau sends:
 * the events after the page's cursor with no snapshot, or, for a cursor it no longer holds, the
 * thread as a snapshot. The session and its controller are real; the Bureau is a model of the
 * thread, so the page is judged against what the thread holds and never against what the
 * controller believes. A failure names its seed and the steps it took, which can be replayed by
 * name.
 */
import { awakeTurns, waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, test } from 'bun:test';
import { installFetchImplementation } from '~/src/lib/live-source/fetch.test-support.ts';
import { ChatSessionState } from './chat-session.svelte.ts';

const THREAD = 'thread-1';
let session: ChatSessionState | undefined;
let restore: (() => void) | undefined;
afterEach(() => {
  session?.dispose();
  session = undefined;
  restore?.();
  restore = undefined;
});

const REFUSAL = 'A start must add a user message as its last message';

type Row = Record<string, unknown> & { id: string; role: string };
type Receipt = { text: string; answer: (ok: boolean) => void };

const metadata = { '@lostgradient/bureau': { runId: 'run', sessionId: THREAD } };
const headers = { 'content-type': 'text/event-stream' };
const frame = (event: unknown, id?: number) =>
  `${id === undefined ? '' : `id: ${id}\n`}data: ${JSON.stringify(event)}\n\n`;
const sse = (...events: unknown[]) =>
  new Response(events.map((event) => frame(event)).join(''), { headers });
const started = { type: 'RUN_STARTED', threadId: THREAD, runId: 'run', metadata };
const finished = {
  type: 'RUN_FINISHED',
  threadId: THREAD,
  runId: 'run',
  outcome: { type: 'success' },
  metadata,
};
const running = { type: 'STATE_SNAPSHOT', snapshot: {} };

/** The Bureau's side of one thread: what it holds, what its run has yet to take, and its stream. */
class Bureau {
  rows: Row[] = [];
  held: Row[] = [];
  going = false;
  step = 0;
  call: string | undefined;
  stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  /** Every event the run has announced, each under its position as its cursor. */
  log: unknown[] = [];
  /** Whether the next rejoin finds the page's cursor no longer held. */
  expired = false;
  receipts: Receipt[] = [];
  /** Whether the run going has taken an input. */
  took = false;
  /** Whether the next read of the thread fails. */
  unreadable = false;
  /** Starts refused for adding nothing. */
  refused = 0;

  open(): Response {
    let opened: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        opened = controller;
        this.stream = controller;
      },
      // A page that stops reading loses the stream as it would to a drop.
      cancel: () => {
        if (this.stream === opened) this.stream = undefined;
      },
    });
    return new Response(body, { headers });
  }

  send(event: unknown, id?: number) {
    this.stream?.enqueue(new TextEncoder().encode(frame(event, id)));
  }

  write(...events: unknown[]) {
    for (const event of events) this.send(event, this.log.push(event) - 1);
  }

  snapshot(rows = this.rows) {
    return { type: 'MESSAGES_SNAPSHOT', messages: rows };
  }

  drop() {
    this.stream?.error(new TypeError('drop'));
    this.stream = undefined;
  }

  rejoin(cursor: string | null): Response {
    const response = this.open();
    this.send(started);
    if (cursor === null || this.expired) {
      this.expired = false;
      this.send(this.snapshot(), this.log.length - 1);
      this.send(running);
    } else {
      this.send(running);
      for (let id = Number(cursor) + 1; id < this.log.length; id += 1) this.send(this.log[id], id);
    }
    return response;
  }

  callTool() {
    this.call = `call-${this.rows.length}`;
    this.rows.push({
      id: this.call,
      role: 'assistant',
      toolCalls: [{ id: this.call, type: 'function', function: { name: 'read', arguments: '{}' } }],
    });
    this.write(
      { type: 'TOOL_CALL_START', toolCallId: this.call, toolCallName: 'read' },
      { type: 'TOOL_CALL_ARGS', toolCallId: this.call, delta: '{}' },
      { type: 'TOOL_CALL_END', toolCallId: this.call },
    );
  }

  /** A step boundary: the result of the running tool, what the run takes, and the answer. */
  nextStep() {
    if (this.call !== undefined) {
      const content = 'x';
      this.rows.push({ id: `${this.call}-result`, role: 'tool', toolCallId: this.call, content });
      this.write({
        type: 'TOOL_CALL_RESULT',
        messageId: `${this.call}-result`,
        toolCallId: this.call,
        content,
      });
      this.call = undefined;
    }
    this.step += 1;
    const taken = this.held.splice(0);
    this.rows.push(...taken);
    this.took ||= taken.length > 0;
    this.write(
      { type: 'STEP_FINISHED', stepName: `step-${this.step - 1}` },
      { type: 'STEP_STARTED', stepName: `step-${this.step}` },
      ...(taken.length === 0
        ? []
        : [
            {
              type: 'CUSTOM',
              name: 'bureau.inputs-delivered',
              value: { runId: 'run', inputIds: taken.map((row) => row.id) },
            },
          ]),
    );
    const id = `reply-${this.step}`;
    this.rows.push({ id, role: 'assistant', content: id });
    this.write(
      { type: 'TEXT_MESSAGE_START', messageId: id, role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: id, delta: id },
      { type: 'TEXT_MESSAGE_END', messageId: id },
    );
  }

  /** The run ends, and drops what it did not take. */
  end(how: 'finished' | 'error') {
    this.going = false;
    this.held = [];
    // The thread never keeps a call without a result.
    if (this.call !== undefined) {
      const id = `${this.call}-result`;
      this.rows.push({ id, role: 'tool', toolCallId: this.call, content: 'stopped' });
      this.call = undefined;
    }
    // A run that took input ends with the thread as a snapshot, however it ends; one that took
    // none ends bare.
    if (this.took) this.write(this.snapshot());
    if (how === 'finished') this.write(finished);
    else this.write({ type: 'RUN_ERROR', code: 'RUN_FAILED', message: 'Failed', metadata });
    this.stream?.close();
    this.stream = undefined;
  }

  /** A start: the thread gains the rows it lacks, and the run of a resent message ends at once. */
  start(messages: Row[]): Response {
    const held = new Set(this.rows.map((row) => row.id));
    const added = messages.filter((row) => !held.has(row.id));
    // What the Bureau refuses: a start that adds no message of the person's, last.
    if (added.at(-1)?.role !== 'user') {
      this.refused += 1;
      return sse({ type: 'RUN_ERROR', code: 'INVALID_INPUT', message: REFUSAL });
    }
    this.rows.push(...added);
    const runId = `run-${this.rows.length}`;
    const own = { runId, metadata: { '@lostgradient/bureau': { runId, sessionId: THREAD } } };
    if (this.rows.length > added.length)
      return sse({ ...started, ...own }, { ...finished, ...own });
    this.going = true;
    this.took = false;
    this.log = [];
    return this.open();
  }
}

/** A row's words; a row of parts has none here. */
const textOf = (content: unknown) => (typeof content === 'string' ? content : '');

/**
 * Lets the page get as far as `count` turns take it. Not a wait for anything: how much of what was
 * written it has read when the next thing happens is one of the orders under test.
 */
async function interleave(count: number) {
  for await (const turn of awakeTurns()) if (turn >= count) return;
}

/** A small seeded generator, so that a failing order can be run again. */
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
}

/** Plays the orders `seed` draws, or the steps of `script`, each written `name ~turns`. */
async function play(seed: number, script?: readonly string[]) {
  const next = random(seed);
  const bureau = new Bureau();
  const steps: string[] = [];
  restore = installFetchImplementation(async (_input, init) => {
    const body = typeof init?.body === 'string' ? init.body : '';
    let admitted = true;
    if (body.includes('bureau.contexts.input')) {
      const text = /msg-\d+/.exec(body)![0];
      const answer = Promise.withResolvers<boolean>();
      bureau.receipts.push({ text, answer: answer.resolve });
      admitted = await answer.promise;
    }
    if (!admitted) throw new TypeError('offline');
    return Response.json({
      jsonrpc: '2.0',
      id: 1,
      result: { outcome: 'admitted', receipt: { id: 'row', state: 'accepted' }, tasks: [] },
    });
  });
  const page = new ChatSessionState({
    sessionId: THREAD,
    agentName: () => 'assistant',
    fetch: async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith('/messages') && bureau.unreadable) {
        bureau.unreadable = false;
        throw new TypeError('unreadable');
      }
      if (url.endsWith('/messages'))
        return Response.json({ threadId: THREAD, messages: bureau.rows });
      if (init?.method === 'POST') {
        const body = typeof init.body === 'string' ? init.body : '';
        if (bureau.going) return sse({ type: 'RUN_ERROR', code: 'THREAD_BUSY', message: 'Busy' });
        return bureau.start((JSON.parse(body) as { messages: Row[] }).messages);
      }
      if (!bureau.going) return sse({ type: 'RUN_ERROR', code: 'RUN_NOT_FOUND', message: 'None' });
      return bureau.rejoin(new Headers(init?.headers).get('Last-Event-ID'));
    },
  });
  session = page;

  const rowsOnPage = () =>
    page.conversation.ids.flatMap((id) => {
      const message = page.conversation.messages[id]!;
      return typeof message.content === 'string' && /^(msg|reply|Start)/.test(message.content)
        ? [message]
        : [];
    });
  /** How often each pair of rows has changed places. */
  const flips = new Map<string, number>();
  let before: string[] = [];
  const drawn = new Set<string>();
  const watch = () => {
    const now = rowsOnPage().map((message) => textOf(message.content));
    for (const text of now) drawn.add(text);
    const common = before.filter((text) => now.includes(text));
    for (const [index, first] of common.entries())
      for (const second of common.slice(index + 1))
        if (now.indexOf(first) > now.indexOf(second)) {
          const pair = [first, second].sort().join(' and ');
          flips.set(pair, (flips.get(pair) ?? 0) + 1);
        }
    before = now;
  };

  void page.adapter.sendMessage({ role: 'user', content: 'Start' }, []).catch(() => undefined);
  await waitUntil(() => bureau.stream !== undefined, { message: 'the run starts' });
  // The opening snapshot is this stream’s alone: a rejoin from a cursor does not repeat it.
  bureau.write(started);
  bureau.send(bureau.snapshot(), 0);
  bureau.send(running);
  bureau.write({ type: 'STEP_STARTED', stepName: 'step-0' });
  await interleave(script === undefined ? next(6) : 3);

  const sent: string[] = [];
  const answer = (receipt: Receipt, how: 'accepted' | 'lost' | 'offline') => {
    const accepted = how !== 'offline' && bureau.going;
    if (accepted) {
      const id = page.conversation.ids.find(
        (candidate) => page.conversation.messages[candidate]?.content === receipt.text,
      );
      if (id !== undefined && !bureau.rows.some((row) => row.id === id))
        bureau.held.push({ id, role: 'user', content: receipt.text });
    }
    bureau.receipts.splice(bureau.receipts.indexOf(receipt), 1);
    receipt.answer(accepted && how === 'accepted');
  };

  for (let count = 0; count < (script?.length ?? 24); count += 1) {
    const choices: [string, () => unknown][] = [];
    if (
      sent.filter((text) => text !== 'msg-9').length < 3 &&
      page.streaming &&
      !page.attaching &&
      page.adapter.sendRunInput !== undefined
    )
      choices.push([
        'send',
        () => {
          const text = `msg-${sent.filter((sentText) => sentText !== 'msg-9').length}`;
          sent.push(text);
          void page.adapter.sendRunInput!(THREAD, { role: 'user', content: text }, []).catch(
            () => undefined,
          );
        },
      ]);
    // A new message after a run the page lost or saw fail has ended, before it has rejoined.
    if (!sent.includes('msg-9') && !bureau.going && !page.streaming && !page.attaching) {
      const sendNext = () => {
        sent.push('msg-9');
        // The composer's own send.
        void page.adapter
          .sendMessage({ role: 'user', content: 'msg-9' }, [])
          .catch(() => undefined);
      };
      choices.push(['next', sendNext]);
      // Written orders only: after a failed read, nothing need ever ask the thread again.
      if (script !== undefined)
        choices.push([
          'next unread',
          () => {
            bureau.unreadable = true;
            sendNext();
          },
        ]);
    }
    for (const receipt of bureau.receipts)
      for (const how of ['accepted', 'lost', 'offline'] as const)
        choices.push([`${how} ${receipt.text}`, () => answer(receipt, how)]);
    if (bureau.going) {
      if (bureau.call === undefined) choices.push(['call', () => bureau.callTool()]);
      choices.push(['step', () => bureau.nextStep()], ['step', () => bureau.nextStep()]);
      if (bureau.stream !== undefined) choices.push(['drop', () => bureau.drop()]);
      // A drawn order keeps its run for a while, so that something happens during it.
      if (count > 6 || script !== undefined) {
        choices.push(['finished', () => bureau.end('finished')]);
        choices.push(['error', () => bureau.end('error')]);
      }
    }
    if (bureau.stream === undefined && !page.attaching) {
      choices.push(['rejoin by replay', () => page.reconnect()]);
      choices.push([
        'rejoin by snapshot',
        () => {
          bureau.expired = true;
          return page.reconnect();
        },
      ]);
    }
    if (choices.length === 0) break;
    const written = script?.[count]!.split(' ~');
    const chosen =
      written === undefined
        ? choices[next(choices.length)]!
        : choices.find(([name]) => name === written[0]);
    if (chosen === undefined) throw new Error(`Step ${count} cannot happen: ${script![count]}`);
    const turns = written === undefined ? next(6) : Number(written[1]);
    steps.push(`${chosen[0]} ~${turns}`);
    void chosen[1]();
    await interleave(turns);
    watch();
  }

  // What stands on the page before the settling read can put anything right.
  // The opener is left out: a dropped stream marks it until the thread is read.
  const atRest = rowsOnPage()
    .filter((message) => message.content !== 'Start')
    .map((message) => {
      const status: unknown = message.metadata['_deliveryStatus'];
      return `${textOf(message.content)}${typeof status === 'string' ? ` ${status}` : ''}`;
    });

  // An error the person is shown before anything else puts the page right counts too.
  const refusalAtRest = page.failure === REFUSAL;

  // Everything settles: the receipts arrive, the run ends, and the page reads what it missed.
  for (const receipt of Array.from(bureau.receipts)) answer(receipt, 'accepted');
  if (bureau.going) bureau.end('finished');
  steps.push('settle');
  await waitUntil(() => !page.streaming && !page.attaching, { message: `seed ${seed} rests` });
  await page.reconnect();
  await waitUntil(() => !page.streaming && !page.attaching, { message: `seed ${seed} rests` });
  await interleave(8);
  watch();

  const onPage = rowsOnPage();
  const inThread = bureau.rows.map((row) => String(row['content']));
  return {
    steps,
    atRest,
    // A send refused before a row was drawn keeps its text in the composer, not on the page.
    sent: sent
      .filter((text) => drawn.has(text) || inThread.includes(text))
      .map((text) => {
        const shown = onPage.filter((message) => message.content === text);
        return {
          text,
          onPage: shown.length,
          inThread: inThread.filter((content) => content === text).length,
          status: shown[0]?.metadata['_deliveryStatus'],
        };
      }),
    order: onPage.map((message) => textOf(message.content)).filter((t) => inThread.includes(t)),
    threadOrder: inThread,
    refusalShown: refusalAtRest || page.failure === REFUSAL,
    refused: bureau.refused,
    // A message crosses a reply at most once. Two messages may cross twice, each moving once: one
    // moves past the other when it is taken, and the other past it when it is. A message the
    // thread never took goes to the end once its run is over, so it is not held to this.
    flipped: [...flips]
      .filter(([pair, times]) => {
        const texts = pair.split(' and ');
        return (
          times > 1 &&
          texts.filter((text) => text.startsWith('msg')).length === 1 &&
          texts.every((text) => inThread.includes(text))
        );
      })
      .map(([pair]) => pair),
  };
}

/** What a played order left wrong on the page, judged against the thread. */
function wrongIn(result: Awaited<ReturnType<typeof play>>) {
  const lost = result.sent.filter(
    (message) =>
      message.onPage !== 1 ||
      message.inThread > 1 ||
      message.status !== (message.inThread === 1 ? undefined : 'failed'),
  );
  const misplaced =
    result.order.join() !== result.threadOrder.filter((text) => result.order.includes(text)).join();
  return lost.length > 0 ||
    misplaced ||
    // A thread that could not be read leaves the send to be refused, which is not shown.
    (result.refused > 0 && !result.steps.some((step) => step.startsWith('next unread'))) ||
    result.refusalShown ||
    result.flipped.length > 0
    ? { lost, misplaced, ...result }
    : undefined;
}

function reset() {
  session?.dispose();
  session = undefined;
  restore?.();
  restore = undefined;
}

/** Orders that have each broken one rule, so that they run whatever the seeds draw. */
const FOUND: [string, string, string[]?][] = [
  [
    'not taken, the run fails while the stream is down, then a new message',
    'send ~3, accepted msg-0 ~3, drop ~3, error ~3, next ~3',
  ],
  [
    'taken, the run fails while the stream is down, then a new message',
    'send ~3, accepted msg-0 ~3, drop ~3, step ~3, error ~3, next ~3',
  ],
  [
    'not taken, rejoined from the cursor after the run ended',
    'send ~3, accepted msg-0 ~3, drop ~3, finished ~3, rejoin by replay ~3',
  ],
  [
    'taken, rejoined from the cursor while the run goes on',
    'send ~3, accepted msg-0 ~3, drop ~3, step ~3, rejoin by replay ~3',
    // The replayed delivery moves it.
    ['msg-0', 'reply-1'],
  ],
  [
    'not taken, rejoined from the cursor, then the run fails',
    'send ~3, accepted msg-0 ~3, drop ~3, rejoin by replay ~3, error ~3',
    // Sent again as a turn of its own.
    ['msg-0'],
  ],
  [
    'taken, then a new message while the thread cannot be read',
    'send ~3, accepted msg-0 ~3, drop ~3, step ~3, error ~3, next unread ~5',
  ],
  // The rest were found by drawing, and keep the number they were drawn from.
  [
    'seed 3501',
    'send ~1, lost msg-0 ~5, send ~1, step ~1, step ~2, call ~5, drop ~1, accepted msg-1 ~0, error ~5, next ~4, rejoin by replay ~1, rejoin by snapshot ~3, rejoin by replay ~0',
  ],
  [
    'seed 2528',
    'drop ~4, call ~4, rejoin by snapshot ~5, step ~0, send ~4, accepted msg-0 ~5, call ~4, error ~2, next ~5, rejoin by snapshot ~5, rejoin by snapshot ~5, rejoin by replay ~1, rejoin by replay ~4, rejoin by replay ~0',
  ],
  [
    'seed 501',
    'send ~5, drop ~5, rejoin by replay ~3, call ~4, accepted msg-0 ~1, drop ~0, rejoin by snapshot ~1, error ~2, next ~0, rejoin by snapshot ~2, rejoin by replay ~0',
  ],
  [
    'seed 222',
    'step ~5, send ~2, call ~0, step ~2, drop ~5, rejoin by replay ~3, accepted msg-0 ~1, finished ~4, rejoin by snapshot ~1, rejoin by snapshot ~1, rejoin by snapshot ~5, next ~4, rejoin by snapshot ~0',
  ],
  [
    'seed 2050',
    'step ~4, call ~0, step ~3, send ~4, lost msg-0 ~1, drop ~1, step ~5, error ~5, next ~2, rejoin by snapshot ~3, rejoin by snapshot ~1, rejoin by replay ~0',
  ],
  [
    'seed 3701',
    'call ~1, send ~5, step ~4, step ~0, lost msg-0 ~4, drop ~3, step ~3, finished ~3, next ~2, rejoin by replay ~5, rejoin by snapshot ~5, rejoin by snapshot ~3, rejoin by replay ~3, rejoin by snapshot ~1, rejoin by snapshot ~0',
  ],
];

describe('messages sent during a run, in random orders with faults', () => {
  test.each(FOUND)(
    'end right: %s', // Rest parameters, so that a row without the third value is not handed `done` for it.
    async (...[, script, atRest]) => {
      const result = await play(1, script.split(', '));
      if (atRest !== undefined) expect(result.atRest).toEqual(atRest);
      expect(wrongIn(result)).toBeUndefined();
    },
  );

  test('are never lost or drawn twice, say whether they were sent, and keep the thread’s order', async () => {
    const failures: unknown[] = [];
    for (let seed = 1; seed <= 500 && failures.length < 3; seed += 1) {
      const wrong = wrongIn(await play(seed));
      reset();
      if (wrong !== undefined) failures.push({ seed, ...wrong });
    }
    expect(failures).toEqual([]);
  });
});
