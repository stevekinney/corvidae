/**
 * Messages sent during a run, in random orders of send, receipt (or its loss), delivery, dropped
 * stream, rejoin (by snapshot or by replay), run end and run error (COR-3678). The session and its
 * controller are real; the Bureau is a model of the thread, so the page is judged against what the
 * thread holds and never against what the controller believes. A failure names its seed and the
 * steps it took.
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

type Row = Record<string, unknown> & { id: string; role: string };
type Receipt = { text: string; answer: (ok: boolean) => void };

const metadata = { '@lostgradient/bureau': { runId: 'run', sessionId: THREAD } };
const headers = { 'content-type': 'text/event-stream' };
const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
const sse = (...events: unknown[]) => new Response(events.map(frame).join(''), { headers });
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
  /** What the run announced while the page was not reading, which a resumed stream replays. */
  missed: unknown[] = [];
  /** The rows the thread held when the page stopped reading. */
  heldAtDrop = 0;
  receipts: Receipt[] = [];

  open(): Response {
    let opened: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        opened = controller;
        this.stream = controller;
      },
      // A page that stops reading loses the stream as it would to a drop.
      cancel: () => {
        if (this.stream !== opened) return;
        this.stream = undefined;
        this.missed = [];
        this.heldAtDrop = this.rows.length;
      },
    });
    return new Response(body, { headers });
  }

  write(...events: unknown[]) {
    if (this.stream === undefined) this.missed.push(...events);
    else for (const event of events) this.stream.enqueue(new TextEncoder().encode(frame(event)));
  }

  snapshot(rows = this.rows) {
    return { type: 'MESSAGES_SNAPSHOT', messages: rows };
  }

  drop() {
    this.stream?.error(new TypeError('drop'));
    this.stream = undefined;
    this.missed = [];
    this.heldAtDrop = this.rows.length;
  }

  rejoin(by: 'snapshot' | 'replay'): Response {
    const missed = this.missed.splice(0);
    const held = by === 'replay' ? this.rows.slice(0, this.heldAtDrop) : this.rows;
    const response = this.open();
    this.write(started, this.snapshot(held), running, ...(by === 'replay' ? missed : []));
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
    if (how === 'finished') this.write(this.snapshot(), finished);
    else this.write({ type: 'RUN_ERROR', code: 'RUN_FAILED', message: 'Failed', metadata });
    this.stream?.close();
    this.stream = undefined;
  }

  /** A start: the thread gains the rows it lacks, and the run of a resent message ends at once. */
  start(messages: Row[]): Response {
    const held = new Set(this.rows.map((row) => row.id));
    const added = messages.filter((row) => !held.has(row.id));
    this.rows.push(...added);
    const runId = `run-${this.rows.length}`;
    if (this.rows.length > added.length) return sse({ ...started, runId }, { ...finished, runId });
    this.going = true;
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

async function play(seed: number) {
  const next = random(seed);
  const bureau = new Bureau();
  const steps: string[] = [];
  const by = () => (next(2) === 0 ? 'snapshot' : 'replay');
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
      if (url.endsWith('/messages'))
        return Response.json({ threadId: THREAD, messages: bureau.rows });
      if (init?.method === 'POST') {
        const body = typeof init.body === 'string' ? init.body : '';
        if (bureau.going) return sse({ type: 'RUN_ERROR', code: 'THREAD_BUSY', message: 'Busy' });
        return bureau.start((JSON.parse(body) as { messages: Row[] }).messages);
      }
      if (!bureau.going) return sse({ type: 'RUN_ERROR', code: 'RUN_NOT_FOUND', message: 'None' });
      return bureau.rejoin(by());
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

  void page.controller.adapter
    .sendMessage({ role: 'user', content: 'Start' }, [])
    .catch(() => undefined);
  await waitUntil(() => bureau.stream !== undefined, { message: 'the run starts' });
  bureau.write(started, bureau.snapshot(), running);
  await interleave(next(6));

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

  for (let count = 0; count < 24; count += 1) {
    const choices: [string, () => unknown][] = [];
    if (
      sent.length < 3 &&
      page.streaming &&
      !page.attaching &&
      page.adapter.sendRunInput !== undefined
    )
      choices.push([
        'send',
        () => {
          const text = `msg-${sent.length}`;
          sent.push(text);
          void page.adapter.sendRunInput!(THREAD, { role: 'user', content: text }, []).catch(
            () => undefined,
          );
        },
      ]);
    for (const receipt of bureau.receipts)
      for (const how of ['accepted', 'lost', 'offline'] as const)
        choices.push([`${how} ${receipt.text}`, () => answer(receipt, how)]);
    if (bureau.going) {
      if (bureau.call === undefined) choices.push(['call', () => bureau.callTool()]);
      choices.push(['step', () => bureau.nextStep()], ['step', () => bureau.nextStep()]);
      if (bureau.stream !== undefined) choices.push(['drop', () => bureau.drop()]);
      if (count > 6) choices.push(['finished', () => bureau.end('finished')]);
      if (count > 6) choices.push(['error', () => bureau.end('error')]);
    }
    if (bureau.stream === undefined && !page.attaching)
      choices.push(['rejoin', () => page.reconnect()]);
    if (choices.length === 0) break;
    const [name, act] = choices[next(choices.length)]!;
    steps.push(name);
    void act();
    await interleave(next(6));
    watch();
  }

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

describe('messages sent during a run, in random orders with faults', () => {
  test('are never lost or drawn twice, say whether they were sent, and keep the thread’s order', async () => {
    const failures: unknown[] = [];
    for (let seed = 1; seed <= 500 && failures.length < 3; seed += 1) {
      const result = await play(seed);
      session?.dispose();
      session = undefined;
      restore?.();
      restore = undefined;
      const lost = result.sent.filter(
        (message) =>
          message.onPage !== 1 ||
          message.inThread > 1 ||
          message.status !== (message.inThread === 1 ? undefined : 'failed'),
      );
      const misplaced =
        result.order.join() !==
        result.threadOrder.filter((text) => result.order.includes(text)).join();
      if (lost.length > 0 || misplaced || result.flipped.length > 0)
        failures.push({ seed, lost, misplaced: misplaced ? result : undefined, ...result });
    }
    expect(failures).toEqual([]);
  });
});
