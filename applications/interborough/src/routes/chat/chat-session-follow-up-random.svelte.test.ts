/**
 * Messages sent during a run, in random orders of send, receipt (or its loss), delivery, dropped
 * stream, rejoin, run end and run error (COR-3678). A rejoin takes either shape the Bureau sends:
 * the events after the page's cursor with no snapshot, or, for a cursor it no longer holds, the
 * thread as a snapshot. The session and its controller are real; the Bureau is a model of the
 * thread, so the page is judged against what the thread holds and never against what the
 * controller believes. After every step, each message sent is on the page, and each is in the thread
 * once, on its way, or marked as not sent. No row reads not sent while the run answering it works,
 * none reads as being sent with no run and no request left, and none the person took away reaches
 * the thread afterwards. A failure names its seed and the steps it took, which can be replayed by
 * name.
 */
import { awakeTurns, waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, test } from 'bun:test';
import { CHAT_COPY } from '~/src/application/copy/chat.ts';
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
  /** Whether reads of the thread, or starts, wait to be answered. */
  holdsReads = false;
  holdsStarts = false;
  /** Whether the answer to the next start is lost, its rows stored. */
  losesStarts = false;
  reads: ((ok: boolean) => void)[] = [];
  starts: ((ok: boolean) => void)[] = [];
  /** Whether rejoins of the run wait to be answered. */
  holdsRejoins = false;
  rejoins: ((ok: boolean) => void)[] = [];
  /** The messages a start failed to bring to the thread: it never arrived, or found the run busy. */
  unstarted = new Set<string>();
  /** Whether the next read of the thread is answered as a thread the Bureau has no record of. */
  unknown = false;
  /** Whether a start on a thread that already holds rows runs on, as a first one does. */
  lingers = false;
  /** Whether the next start is turned away before it reaches the thread. */
  turnsAway = false;
  /** The messages a start the Bureau took brought, whose run the page was told of. */
  brought = new Set<string>();
  /** Messages whose input is refused because the run has ended. */
  ended = new Set<string>();
  /** Rejoins of the run asked for. */
  joins = 0;
  /** Starts refused for adding nothing. */
  refused = 0;

  /** The signal of the request a stream answers. */
  signal: AbortSignal | undefined;

  missed(body: string) {
    for (const row of (JSON.parse(body) as { messages: Row[] }).messages)
      this.unstarted.add(String(row['content']));
  }

  open(): Response {
    let opened: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        opened = controller;
        this.stream = controller;
        // Giving the request up errors its body, as it does in a browser.
        this.signal?.addEventListener(
          'abort',
          () => {
            if (this.stream !== opened) return;
            this.stream = undefined;
            controller.error(new DOMException('Aborted', 'AbortError'));
          },
          { once: true },
        );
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
      // The Bureau names the row a call belongs to, so a replay finds the one already there.
      {
        type: 'TOOL_CALL_START',
        toolCallId: this.call,
        toolCallName: 'read',
        parentMessageId: this.call,
      },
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
    // The Bureau closes the step it was in before it says the run finished.
    if (how === 'finished')
      this.write({ type: 'STEP_FINISHED', stepName: `step-${this.step}` }, finished);
    else this.write({ type: 'RUN_ERROR', code: 'RUN_FAILED', message: 'Failed', metadata });
    this.stream?.close();
    this.stream = undefined;
  }

  /** A start: the thread gains the rows it lacks, and the run of a resent message ends at once. */
  start(messages: Row[]): Response {
    const held = new Set(this.rows.map((row) => row.id));
    // The page's copy of a call or a result the thread holds comes under its own row id.
    const calls = (row: Row) => [
      ...((row['toolCalls'] as { id: string }[] | undefined) ?? []).map((call) => call.id),
      ...(typeof row['toolCallId'] === 'string' ? [`${row['toolCallId']}-result`] : []),
    ];
    const heldCalls = new Set(this.rows.flatMap(calls));
    const added = messages.filter(
      (row) => !held.has(row.id) && !calls(row).some((id) => heldCalls.has(id)),
    );
    // What the Bureau refuses: a start that adds no message of the person's, last.
    if (added.at(-1)?.role !== 'user') {
      this.refused += 1;
      return sse({ type: 'RUN_ERROR', code: 'INVALID_INPUT', message: REFUSAL });
    }
    this.rows.push(...added);
    for (const row of messages) if (row.role === 'user') this.brought.add(textOf(row['content']));
    const runId = `run-${this.rows.length}`;
    const own = { runId, metadata: { '@lostgradient/bureau': { runId, sessionId: THREAD } } };
    if (this.rows.length > added.length && !this.lingers)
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
async function play(seed: number, script?: readonly string[], drawn = 24) {
  const next = random(seed);
  const bureau = new Bureau();
  const steps: string[] = [];
  restore = installFetchImplementation(async (_input, init) => {
    const body = typeof init?.body === 'string' ? init.body : '';
    const admitted = (result: unknown) => Response.json({ jsonrpc: '2.0', id: 1, result });
    if (body.includes('bureau.contexts.retract')) {
      const { params } = JSON.parse(body) as { params: { inputId: string } };
      const taken = bureau.rows.some((row) => row.id === params.inputId);
      bureau.held = bureau.held.filter((row) => row.id !== params.inputId);
      return admitted({ outcome: taken ? 'delivered' : 'retracted' });
    }
    // The run records say nothing of how a run ended, and can be read.
    if (body.includes('bureau.tasks.list')) return admitted({ tasks: [], nextOffset: null });
    if (body.includes('bureau.contexts.input')) {
      const sentText = /msg-\d+/.exec(body)![0];
      const answer = Promise.withResolvers<boolean>();
      bureau.receipts.push({ text: sentText, answer: answer.resolve });
      const arrived = await answer.promise;
      if (bureau.ended.has(sentText)) {
        const data = { reason: 'session-terminal', weftCode: 'Conflict' };
        const error = { code: -32_000, message: 'This context has ended', data };
        return Response.json(
          { jsonrpc: '2.0', id: (JSON.parse(body) as { id: unknown }).id, error },
          { status: 409 },
        );
      }
      if (!arrived) throw new TypeError('offline');
    }
    return admitted({ outcome: 'admitted', receipt: { id: 'row', state: 'accepted' }, tasks: [] });
  });
  const load = () =>
    new ChatSessionState({
      sessionId: THREAD,
      agentName: () => 'assistant',
      fetch: async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.endsWith('/messages')) {
          if (bureau.unknown) {
            bureau.unknown = false;
            return Response.json({ error: 'not found' }, { status: 404 });
          }
          if (bureau.unreadable) {
            bureau.unreadable = false;
            throw new TypeError('unreadable');
          }
          // What the thread held when it was asked, however late the answer comes.
          const messages = [...bureau.rows];
          if (bureau.holdsReads) {
            const answer = Promise.withResolvers<boolean>();
            bureau.reads.push(answer.resolve);
            if (!(await answer.promise)) throw new TypeError('unreadable');
          }
          return Response.json({ threadId: THREAD, messages });
        }
        if (url.endsWith('/cancel')) {
          if (bureau.going) bureau.end('error');
          return sse(started, finished);
        }
        if (init?.method === 'POST') {
          const body = typeof init.body === 'string' ? init.body : '';
          if (bureau.holdsStarts) {
            const answer = Promise.withResolvers<boolean>();
            bureau.starts.push(answer.resolve);
            const through = await answer.promise;
            // A request the page gave up before it got through never reached the Bureau.
            if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
            if (!through) {
              if (!body.includes('bureau.tasks.list')) bureau.missed(body);
              throw new TypeError('offline');
            }
          }
          // The read of the last run's record, which names no run: a record that can be read and
          // says nothing, so that only a failed read leaves the page not knowing.
          if (body.includes('bureau.tasks.list'))
            return Response.json({
              jsonrpc: '2.0',
              id: (JSON.parse(body) as { id: unknown }).id,
              result: { tasks: [], nextOffset: null },
            });
          if (bureau.going) {
            bureau.missed(body);
            return sse({ type: 'RUN_ERROR', code: 'THREAD_BUSY', message: 'Busy' });
          }
          if (bureau.turnsAway) {
            bureau.turnsAway = false;
            bureau.missed(body);
            return Response.json({ error: 'unavailable' }, { status: 503 });
          }
          bureau.signal = init.signal ?? undefined;
          const answered = bureau.start((JSON.parse(body) as { messages: Row[] }).messages);
          if (!bureau.losesStarts) return answered;
          // Stored by the Bureau, and the answer lost on the way back.
          bureau.losesStarts = false;
          throw new TypeError('lost');
        }
        bureau.joins += 1;
        if (bureau.holdsRejoins) {
          const answer = Promise.withResolvers<boolean>();
          bureau.rejoins.push(answer.resolve);
          if (!(await answer.promise)) throw new TypeError('unreachable');
        }
        if (!bureau.going)
          return sse({ type: 'RUN_ERROR', code: 'RUN_NOT_FOUND', message: 'None' });
        bureau.signal = init?.signal ?? undefined;
        return bureau.rejoin(new Headers(init?.headers).get('Last-Event-ID'));
      },
    });
  let page = load();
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
  const watch = () => {
    const now = rowsOnPage().map((message) => textOf(message.content));
    const common = before.filter((text) => now.includes(text));
    for (const [index, first] of common.entries())
      for (const second of common.slice(index + 1))
        if (now.indexOf(first) > now.indexOf(second)) {
          const pair = [first, second].sort().join(' and ');
          flips.set(pair, (flips.get(pair) ?? 0) + 1);
        }
    before = now;
  };
  /** Sent messages that have been removed, which nothing is owed for. */
  const removed = new Set<string>();
  /** The messages Remove was pressed on, whether or not it has finished. */
  const pressed = new Set<string>();
  // The page stops its one run, whichever row the button is under.
  const stop = () => page.adapter.stopGenerating?.('');
  /** The first step after which one of the two rules did not hold. */
  let broken: string | undefined;
  /** What had been removed while the thread did not hold it. */
  const takenAway = new Set<string>();
  const check = (earlier: readonly string[], turns: number) => {
    const drawn = rowsOnPage();
    for (const row of bureau.rows)
      if (takenAway.has(textOf(row['content'])))
        broken ??= `after ${steps.join(', ')}: ${textOf(row['content'])} was removed and is in the thread`;
    const nothingOut =
      !bureau.going &&
      !page.streaming &&
      !page.attaching &&
      // A page that lost its stream is still going to read the run again.
      !page.runDropped &&
      page.reconnectAttempt === 0 &&
      !page.disconnected &&
      bureau.receipts.length + bureau.starts.length + bureau.reads.length === 0 &&
      bureau.rejoins.length === 0;
    for (const message of turns >= 5 ? drawn : []) {
      const content = textOf(message.content);
      const status: unknown = message.metadata['_deliveryStatus'];
      if (status === 'failed' && bureau.brought.has(content) && bureau.going && page.streaming)
        broken ??= `after ${steps.join(', ')}: ${content} reads not sent while its run works`;
      if (status === 'sending' && nothingOut)
        broken ??= `after ${steps.join(', ')}: ${content} is queued with nothing left to send it`;
    }
    // A reply drawn under a message the thread holds says so: that row may not read as not sent.
    const stored = bureau.rows.map((row) => String(row['content']));
    for (const [index, message] of drawn.entries()) {
      const at = stored.indexOf(textOf(message.content));
      if (message.metadata['_deliveryStatus'] !== 'failed' || at === -1) continue;
      const answer = drawn
        .slice(index + 1)
        .find((later) => later.role === 'assistant' && stored.indexOf(textOf(later.content)) > at);
      if (answer !== undefined)
        broken ??= `after ${steps.join(', ')}: ${textOf(message.content)} reads not sent above its answer`;
    }
    const rows = drawn.filter((message) => textOf(message.content).startsWith('msg'));
    // A page just loaded has nothing on it until it has read the thread.
    if (page.attaching || !page.historySettled || page.readFailed) return;
    for (const sentText of earlier) {
      const shown = rows.filter((message) => message.content === sentText);
      if (removed.has(sentText) || (pressed.has(sentText) && shown.length === 0)) continue;
      const stored = bureau.rows.filter((row) => row['content'] === sentText).length;
      const status: unknown = shown[0]?.metadata['_deliveryStatus'];
      const onItsWay = status === 'sending' || page.streaming || page.attaching;
      if (shown.length !== 1 || stored > 1 || (status === undefined && stored === 0 && !onItsWay))
        broken ??= `after ${steps.join(', ')}: ${sentText} drawn ${shown.length}, stored ${stored}, ${String(status)}`;
    }
  };

  void page.adapter.sendMessage({ role: 'user', content: 'Start' }, []).catch(() => undefined);
  await waitUntil(() => bureau.stream !== undefined, { message: 'the run starts' });
  // The opening snapshot is this stream’s alone: a rejoin from a cursor does not repeat it.
  bureau.write(started);
  bureau.send(bureau.snapshot(), 0);
  bureau.send(running);
  bureau.write({ type: 'STEP_STARTED', stepName: 'step-0' });
  await interleave(script === undefined ? next(6) : 3);
  await waitUntil(() => page.streaming, { message: 'the run is read' });

  const sent: string[] = [];
  const answer = (receipt: Receipt, how: 'accepted' | 'lost' | 'offline') => {
    const accepted = how !== 'offline' && bureau.going;
    if (accepted) {
      const id = page.conversation.ids.find(
        (candidate) => page.conversation.messages[candidate]?.content === receipt.text,
      );
      // The Bureau holds one input for one id, however often it is sent.
      if (id !== undefined && !bureau.rows.concat(bureau.held).some((row) => row.id === id))
        bureau.held.push({ id, role: 'user', content: receipt.text });
    }
    bureau.receipts.splice(bureau.receipts.indexOf(receipt), 1);
    receipt.answer(accepted && how === 'accepted');
  };

  for (let count = 0; count < (script?.length ?? drawn); count += 1) {
    const choices: [string, () => unknown][] = [];
    const followUps = sent.filter((sentText) => Number(sentText.slice(4)) < 5);
    if (
      followUps.length < 3 &&
      page.streaming &&
      !page.attaching &&
      page.adapter.sendRunInput !== undefined
    )
      choices.push([
        'send',
        () => {
          const text = `msg-${followUps.length}`;
          sent.push(text);
          void page.adapter.sendRunInput!(THREAD, { role: 'user', content: text }, []).catch(
            () => undefined,
          );
        },
      ]);
    // New messages once no run is going: after one lost or failed, before any rejoin, and more
    // than one while a read, a start or a rejoin is out. The composer stays open during a rejoin.
    const openers = sent.length - followUps.length;
    const rejoining = page.attaching && !page.streaming && !page.disconnected;
    if (openers < 3 && (rejoining || (!bureau.going && !page.streaming && !page.attaching))) {
      const sendNext = () => {
        const content = `msg-${9 - openers}`;
        sent.push(content);
        // The composer's own send.
        void page.adapter.sendMessage({ role: 'user', content }, []).catch(() => undefined);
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
    if (!bureau.holdsReads) choices.push(['hold reads', () => (bureau.holdsReads = true)]);
    if (!bureau.holdsStarts) choices.push(['hold starts', () => (bureau.holdsStarts = true)]);
    if (bureau.reads.length > 0) {
      choices.push(['answer read', () => bureau.reads.shift()!(true)]);
      choices.push(['fail read', () => bureau.reads.shift()!(false)]);
    }
    if (bureau.starts.length > 0) {
      choices.push(['answer start', () => bureau.starts.shift()!(true)]);
      choices.push(['fail start', () => bureau.starts.shift()!(false)]);
    }
    if (!bureau.holdsRejoins) choices.push(['hold rejoins', () => (bureau.holdsRejoins = true)]);
    if (bureau.rejoins.length > 0) {
      choices.push(['answer rejoin', () => bureau.rejoins.shift()!(true)]);
      choices.push(['fail rejoin', () => bureau.rejoins.shift()!(false)]);
    }
    if (page.streaming && !page.attaching) choices.push(['stop', stop]);
    // What the person presses on a row. A drawn order presses Retry wherever a row reads not sent;
    // a written one presses it where it says.
    const rowOf = (content: string) =>
      rowsOnPage().find((message) => message.content === content)!.id;
    const retried =
      script === undefined
        ? rowsOnPage()
            .filter((message) => message.metadata['_deliveryStatus'] === 'failed')
            .map((message) => textOf(message.content))
        : ['Start', 'msg-0', 'msg-9', 'msg-8'];
    const press = (text: string) =>
      void page.adapter.retryMessage?.(rowOf(text))?.catch(() => undefined);
    for (const text of retried) choices.push([`retry ${text}`, () => press(text)]);
    if (script === undefined && retried.length > 1)
      choices.push(['retry two', () => retried.slice(-2).forEach(press)]);
    const remove = (text: string) => () => {
      const id = rowOf(text);
      const held = bureau.rows.some((row) => row['content'] === text);
      pressed.add(text);
      return page.adapter.removeRunInput?.(id).then(
        () => {
          if (page.conversation.messages[id] !== undefined) return;
          removed.add(text);
          if (!held && !bureau.brought.has(text)) takenAway.add(text);
        },
        () => undefined,
      );
    };
    if (script === undefined) {
      // Remove is offered on a row that reads not sent, or as being sent.
      for (const message of rowsOnPage())
        if (message.metadata['_deliveryStatus'] !== undefined)
          choices.push([`remove ${textOf(message.content)}`, remove(textOf(message.content))]);
      choices.push(['lose starts', () => (bureau.losesStarts = true)]);
      choices.push(['turn starts away', () => (bureau.turnsAway = true)]);
      for (const receipt of bureau.receipts)
        choices.push([
          `ended ${receipt.text}`,
          () => {
            bureau.ended.add(receipt.text);
            answer(receipt, 'offline');
          },
        ]);
      // A reload keeps what the thread holds and nothing else.
      if (count > 12 && !rowsOnPage().some((row) => row.metadata['_deliveryStatus'] === 'sending'))
        choices.push([
          'reload',
          async () => {
            for (const sentText of sent)
              if (!bureau.rows.some((row) => row['content'] === sentText)) removed.add(sentText);
            page.dispose();
            bureau.stream = undefined;
            page = load();
            session = page;
            before = [];
            flips.clear();
            await page.attach();
          },
        ]);
    }
    // Written orders only.
    if (script !== undefined) {
      choices.push(['lose starts', () => (bureau.losesStarts = true)]);
      choices.push(['turn starts away', () => (bureau.turnsAway = true)]);
      choices.push(['free starts', () => (bureau.holdsStarts = false)]);
      choices.push(['long runs', () => (bureau.lingers = true)]);
      choices.push(['unknown thread', () => (bureau.unknown = true)]);
      for (const text of ['msg-0', 'msg-1', 'msg-9'])
        choices.push([`remove ${text}`, remove(text)]);
    }
    for (const receipt of bureau.receipts)
      for (const how of ['accepted', 'lost', 'offline'] as const)
        choices.push([`${how} ${receipt.text}`, () => answer(receipt, how)]);
    // Written orders only: the input finds its run ended.
    if (script !== undefined)
      for (const receipt of bureau.receipts)
        choices.push([
          `ended ${receipt.text}`,
          () => {
            bureau.ended.add(receipt.text);
            answer(receipt, 'offline');
          },
        ]);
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
    const earlier = [...sent];
    steps.push(`${chosen[0]} ~${turns}`);
    void chosen[1]();
    await interleave(turns);
    watch();
    check(earlier, turns);
  }

  // What stands on the page before the settling read can put anything right.
  // The written expectations name the sent messages; the opener is judged by `wrongIn`.
  const atRest = rowsOnPage()
    .filter((message) => message.content !== 'Start')
    .map((message) => {
      const status: unknown = message.metadata['_deliveryStatus'];
      return `${textOf(message.content)}${typeof status === 'string' ? ` ${status}` : ''}`;
    });

  // An error the person is shown before anything else puts the page right counts too.
  const refusalAtRest = page.failure === REFUSAL;
  // Read before the settle, whose reconnect clears whatever the page was saying.
  const failureAtRest = page.failure;
  const uncheckedAtRest = page.uncheckedRetries.size > 0;

  const threadAtRest = bureau.rows.map((row) => String(row['content']));
  const joinsAtRest = bureau.joins;
  const readsOutAtRest = bureau.reads.length;

  // Everything settles: the receipts arrive, the run ends, and the page reads what it missed.
  bureau.holdsReads = false;
  bureau.holdsStarts = false;
  bureau.holdsRejoins = false;
  for (const release of bureau.starts.splice(0)) release(true);
  for (const release of bureau.reads.splice(0)) release(true);
  for (const release of bureau.rejoins.splice(0)) release(true);
  await interleave(8);
  // One at a time: the page hands the next follow-up over once the one before it is answered.
  while (bureau.receipts.length > 0) {
    answer(bureau.receipts[0]!, 'accepted');
    await interleave(4);
  }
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
    threadAtRest,
    joinsAtRest,
    readsOutAtRest,
    broken,
    sent: ['Start', ...sent]
      // A message the thread holds is on the page, whether or not the person removed it.
      .filter((text) => !removed.has(text) || inThread.includes(text))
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
    failureAtRest,
    uncheckedAtRest,
    // An alert about a send with no row left marked not sent. The agent's own failure stays.
    strayAlert:
      page.failure !== undefined &&
      page.failure !== 'Failed' &&
      page.failure !== CHAT_COPY.stopReasons.failed &&
      !onPage.some((message) => message.metadata['_deliveryStatus'] === 'failed')
        ? page.failure
        : undefined,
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
  return result.broken !== undefined ||
    lost.length > 0 ||
    misplaced ||
    // A refusal the page could not check against the thread is shown.
    (result.refusalShown && !result.steps.some((step) => /^(next unread|fail read)/.test(step))) ||
    result.flipped.length > 0 ||
    result.strayAlert !== undefined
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
    'an input that finds its run ended goes out as the next turn',
    'send ~3, ended msg-0 ~3, finished ~5',
    ['msg-0'],
  ],
  [
    'a follow-up the run took while the receipt of its Retry was still owed reads as sent',
    'send ~3, lost msg-0 ~3, retry msg-0 ~3, step ~3, lost msg-0 ~3',
    ['msg-0'],
  ],
  [
    'the message that opened a run reads as sent once its answer is drawn after a drop, and Retry leaves it',
    'drop ~3, rejoin by replay ~5, step ~5, retry Start ~8',
  ],
  [
    'Retry on the last of two unsent messages and then on the first sends neither twice',
    'error ~5, hold starts ~0, next ~3, fail start ~5, next ~3, fail start ~5, retry msg-8 ~5, answer start ~8, retry msg-9 ~8',
  ],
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
  // Input to a turn still going, which `reconnect` must not wait on.
  [
    'seed 111',
    'send ~0, hold reads ~4, drop ~0, call ~4, step ~0, lost msg-0 ~5, step ~4, rejoin by replay ~2, call ~1, hold starts ~4, finished ~3, hold rejoins ~5, rejoin by snapshot ~0, answer rejoin ~5, answer read ~2, fail start ~5, next ~5, next ~2, next ~4, fail start ~5, fail start ~3, rejoin by snapshot ~0, offline msg-8 ~2',
  ],
  // A follow-up sent as a turn of its own, with a stream left from a rejoin.
  [
    'seed 873',
    'step ~4, call ~4, send ~4, hold rejoins ~2, send ~3, step ~5, drop ~3, hold starts ~0, step ~0, accepted msg-0 ~5, lost msg-1 ~1, call ~2, step ~1, call ~4, rejoin by snapshot ~2, step ~4, hold reads ~3, next ~5, next ~2, fail rejoin ~2, step ~2, send ~3, rejoin by snapshot ~1, rejoin by replay ~0',
  ],
  [
    'seed 3701',
    'call ~1, send ~5, step ~4, step ~0, lost msg-0 ~4, drop ~3, step ~3, finished ~3, next ~2, rejoin by replay ~5, rejoin by snapshot ~5, rejoin by snapshot ~3, rejoin by replay ~3, rejoin by snapshot ~1, rejoin by snapshot ~0',
  ],
];

/**
 * A follow-up the run takes as the person stops it, its receipt lost: the read after the turn finds
 * it in the thread. That read is held back.
 */
const READ_OUT = 'send ~3, lost msg-0 ~3, hold reads ~0, step ~0, stop ~5';
const UNREAD = ['msg-0 failed', 'msg-9', 'msg-8'];

/** Orders around a read of the thread, and what stands on the page before anything settles. */
const AROUND_A_READ: [string, string, string[]][] = [
  ['two new messages, the read never answering', `${READ_OUT}, next ~3, next ~3`, UNREAD],
  [
    'the read answered early',
    `${READ_OUT}, answer read ~5, next ~3, next ~3`,
    ['msg-0', 'msg-9', 'msg-8'],
  ],
  ['the read answered late', `${READ_OUT}, next ~3, next ~3, answer read ~5`, UNREAD],
  ['the read failing', `${READ_OUT}, next ~3, next ~3, fail read ~5`, UNREAD],
  [
    'a follow-up the run never got, with two new messages before the read answers',
    'send ~3, offline msg-0 ~3, hold reads ~0, stop ~5, next ~3, next ~3, answer read ~5',
    UNREAD,
  ],
  [
    'a new message while the read is out is on the page and sent at once',
    'send ~3, accepted msg-0 ~3, drop ~3, step ~3, error ~3, hold reads ~0, next ~5',
    ['msg-9', 'msg-0 failed'],
  ],
  [
    'a rejoin while the read is out',
    'send ~3, lost msg-0 ~3, drop ~3, step ~3, error ~3, hold reads ~0, rejoin by snapshot ~3',
    ['msg-0 failed'],
  ],
  [
    'a follow-up the run took without the page hearing of it reads as sent after a Stop',
    'send ~3, lost msg-0 ~3, step ~0, stop ~5',
    ['msg-0'],
  ],
  [
    'Remove on a follow-up that says not sent but was taken keeps it, as sent',
    'send ~3, lost msg-0 ~3, drop ~3, step ~3, remove msg-0 ~5',
    ['msg-0'],
  ],
  [
    'a new message after a rejoin given up starts its own run, not the one left unread',
    'step ~4, send ~3, drop ~1, hold starts ~3, rejoin by snapshot ~0, hold reads ~5, call ~4, step ~5, error ~0, lost msg-0 ~1, answer start ~3, answer start ~3, next ~8',
    ['msg-0 failed', 'msg-9'],
  ],
  [
    'Remove on a follow-up the host never got takes it away',
    'send ~3, offline msg-0 ~3, remove msg-0 ~5',
    [],
  ],
];

/** A rejoin of a run that goes on, its answer held back, and a message sent while it is out. */
const REJOIN_OUT = 'step ~3, drop ~3, hold rejoins ~0, rejoin by replay ~3, next ~3';

const AROUND_A_REJOIN: [string, string, string[]][] = [
  ['a message is on the page while the rejoin never answers', REJOIN_OUT, ['msg-9 sending']],
  [
    'two messages are on the page while the rejoin never answers',
    `${REJOIN_OUT}, next ~3`,
    ['msg-9 sending', 'msg-8 sending'],
  ],
  ['the rejoin answered early', `${REJOIN_OUT}, answer rejoin ~8`, ['msg-9 failed']],
  [
    'the rejoin answered late, after the run ended',
    `${REJOIN_OUT}, step ~3, finished ~3, answer rejoin ~8`,
    ['msg-9'],
  ],
  ['the rejoin failing', `${REJOIN_OUT}, fail rejoin ~8`, ['msg-9 failed']],
  [
    'the rejoin failing with no run left, the message goes out',
    `${REJOIN_OUT}, finished ~3, fail rejoin ~8`,
    ['msg-9'],
  ],
  [
    'Remove on a message waiting for the rejoin takes it away, and it is never sent',
    `${REJOIN_OUT}, remove msg-9 ~3, answer rejoin ~8`,
    [],
  ],
];

const AROUND_A_STOP: [string, string, string[]][] = [
  ['a Stop after the start has left reads as sent', 'error ~5, next ~0, stop ~5', ['msg-9']],
  [
    'a Stop while the start is out, the start lost',
    'error ~5, hold starts ~0, next ~3, stop ~3, fail start ~5',
    ['msg-9 failed'],
  ],
  [
    'a Stop while the start is out, the start taken after all',
    'error ~5, hold starts ~0, next ~3, stop ~3, answer start ~5',
    ['msg-9'],
  ],
  [
    'Retry on a stopped message that was not sent sends it',
    'error ~5, hold starts ~0, next ~3, stop ~3, fail start ~5, retry msg-9 ~3, answer start ~5',
    ['msg-9'],
  ],
  [
    'Remove on a stopped message that was not sent takes it away',
    'error ~5, hold starts ~0, next ~3, stop ~3, fail start ~5, remove msg-9 ~5',
    [],
  ],
  [
    'Remove on a stopped message the thread took keeps it, as sent',
    'error ~5, hold starts ~0, lose starts ~0, next ~3, stop ~3, answer start ~5, remove msg-9 ~5',
    ['msg-9'],
  ],
  [
    'a stopped start taken after all reads as sent before the thread is read',
    'error ~5, hold starts ~0, next ~3, stop ~3, hold reads ~0, answer start ~5',
    ['msg-9'],
  ],
  [
    // The request is still out and may be taken: no Retry or Remove until it is answered.
    'a Stop while the start is out, the start never answering',
    'error ~5, hold starts ~0, next ~3, stop ~3',
    ['msg-9'],
  ],
  [
    'Remove is not offered while a stopped start is still out, and the message is not lost',
    'error ~5, hold starts ~0, next ~3, stop ~3, remove msg-9 ~3, answer start ~5',
    ['msg-9'],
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

  test.each(AROUND_A_READ)('end right: %s', async (_name, script, atRest) => {
    const result = await play(1, script.split(', '));
    expect(result.atRest.filter((row) => row.startsWith('msg'))).toEqual(atRest);
    expect(wrongIn(result)).toBeUndefined();
  });

  test.each(AROUND_A_REJOIN)('end right: %s', async (_name, script, atRest) => {
    const result = await play(1, script.split(', '));
    expect(result.atRest.filter((row) => row.startsWith('msg'))).toEqual(atRest);
    expect(wrongIn(result)).toBeUndefined();
  });

  test.each(AROUND_A_STOP)('end right: %s', async (_name, script, atRest) => {
    const result = await play(1, script.split(', '));
    expect(result.atRest.filter((row) => row.startsWith('msg'))).toEqual(atRest);
    expect(wrongIn(result)).toBeUndefined();
  });

  test('raise the alert of a lost receipt while its row reads not sent', async () => {
    const result = await play(1, 'send ~3, lost msg-0 ~3'.split(', '));
    expect(result.failureAtRest).toBeDefined();
  });

  test.each([
    ['the run takes it', 'send ~3, lost msg-0 ~3, step ~3'],
    ['Retry sends it again', 'send ~3, lost msg-0 ~3, retry msg-0 ~3'],
    ['Remove takes it away', 'send ~3, offline msg-0 ~3, remove msg-0 ~3'],
  ])('take the alert of a lost receipt down once %s', async (_name, script) => {
    const result = await play(1, script.split(', '));
    expect(result.failureAtRest).toBeUndefined();
  });

  test('remove a message held through a rejoin that found the run still going', async () => {
    const script = `${REJOIN_OUT}, next ~3, answer rejoin ~40, remove msg-9 ~5`;
    const result = await play(1, script.split(', '));
    expect(result.atRest.join()).not.toContain('msg-9');
    expect(result.threadAtRest).not.toContain('msg-9');
    expect(wrongIn(result)).toBeUndefined();
  });

  test('rejoin without waiting on input handed to a turn still going', async () => {
    // Two messages wait for a rejoin: the first opens a turn, and the second is input to it, its
    // receipt still owed.
    const script = `${REJOIN_OUT}, next ~3, finished ~3, answer rejoin ~40`;
    const before = await play(1, script.split(', '));
    reset();
    const after = await play(1, `${script}, rejoin by snapshot ~5`.split(', '));
    expect(after.joinsAtRest).toBe(before.joinsAtRest + 1);
    expect(wrongIn(after)).toBeUndefined();
  });

  test('hand a new message to the Bureau without waiting on the read, so leaving keeps it', async () => {
    const result = await play(1, `${READ_OUT}, next ~3`.split(', '));
    expect(result.threadAtRest).toContain('msg-9');
  });

  test('offer nothing to send again for the message that opened a failed run', async () => {
    const result = await play(1, ['error ~5', 'retry Start ~5']);
    expect(result.refused).toBe(0);
    expect(wrongIn(result)).toBeUndefined();
  });

  test('ask the thread on Retry, and send nothing it holds, after an answer that was lost', async () => {
    const script = ['error ~5', 'lose starts ~0', 'next ~5', 'retry msg-9 ~8'];
    const result = await play(1, script);
    expect(result.atRest).toEqual(['msg-9']);
    expect(result.refused).toBe(0);
    expect(wrongIn(result)).toBeUndefined();
  });

  test.each([
    [
      'a message that failed, carried by the next one, while the run works',
      'error ~5, hold starts ~0, next ~3, fail start ~5, free starts ~0, long runs ~0, next ~8, step ~8',
    ],
    [
      'Retry on the last of two unsent messages carries the first, while the run works',
      'error ~5, hold starts ~0, next ~3, fail start ~5, next ~3, fail start ~5, free starts ~0, long runs ~0, retry msg-8 ~8, step ~8',
    ],
  ])('read %s as sent', async (_name, script) => {
    const result = await play(1, script.split(', '));
    expect(result.broken).toBeUndefined();
    expect(result.atRest.filter((row) => row.startsWith('msg'))).toEqual(['msg-9', 'msg-8']);
  });

  test.each([
    ['is lost', 'ended msg-0 ~3, fail start ~8'],
    ['is lost after it took the second', 'accepted msg-0 ~3, fail start ~8'],
  ])('queue nothing behind a start that %s', async (_name, end) => {
    const script = `error ~5, hold starts ~0, next ~3, send ~3, ${end}`;
    const result = await play(1, script.split(', '));
    expect(result.broken).toBeUndefined();
    expect(result.atRest.join()).not.toContain('sending');
  });

  test('keep both rows sendable after two Retries on one slow read, the start refused', async () => {
    const script = [
      'error ~5',
      'hold starts ~0',
      'next ~3',
      'fail start ~5',
      'next ~3',
      'fail start ~5',
      'hold reads ~0',
      'retry msg-9 ~1',
      'retry msg-8 ~1',
      'answer read ~3',
      'answer read ~3',
      'fail start ~8',
    ];
    const result = await play(1, script);
    expect(result.broken).toBeUndefined();
    expect(result.atRest.join()).not.toContain('sending');
    expect(wrongIn(result)).toBeUndefined();
  });

  test('ask the thread once however often Retry is pressed while it is asked', async () => {
    const script = [
      'error ~5',
      'hold starts ~0',
      'next ~3',
      'fail start ~5',
      'hold reads ~0',
      'retry msg-9 ~3',
      'retry msg-9 ~3',
    ];
    const result = await play(1, script);
    expect(result.readsOutAtRest).toBe(1);
  });

  test('send on Retry where the Bureau has no record of the thread', async () => {
    const script = [
      'error ~5',
      'hold starts ~0',
      'next ~3',
      'fail start ~5',
      'free starts ~0',
      'unknown thread ~0',
      'retry msg-9 ~8',
    ];
    const result = await play(1, script);
    expect(result.atRest).toEqual(['msg-9']);
    expect(result.threadAtRest).toContain('msg-9');
  });

  test('take back a message removed while its Retry waits behind another input', async () => {
    const result = await play(1, [
      'send ~3',
      'lost msg-0 ~3',
      'send ~3',
      'retry msg-0 ~3',
      'remove msg-0 ~3',
      'step ~3',
    ]);
    expect(result.threadAtRest).not.toContain('msg-0');
    expect(wrongIn(result)).toBeUndefined();
  });

  // A drawn order kept by its seed: the refusal needs two Retries on reads taken at different times.
  test('tell no refusal of a Retry sent on a read the thread has moved past', async () => {
    expect(wrongIn(await play(31654))).toBeUndefined();
  });

  // Seeds 70437, 73603 and 84868 of the drawn test, cut down to the two ways into a removed
  // message the thread holds, which was hidden.
  test.each([
    [
      'a start sent while a Remove is asked leaves the row behind',
      'send ~3, offline msg-0 ~5, finished ~5, hold reads ~0, remove msg-0 ~1, hold starts ~0, next ~3, answer read ~5, answer start ~5',
      'msg-9',
    ],
    [
      'a row removed offline after a lost start comes back with a snapshot',
      'error ~5, lose starts ~0, next ~5, hold reads ~0, remove msg-9 ~1, fail read ~5, rejoin by snapshot ~8, answer read ~5',
      'msg-9',
    ],
    [
      'a row removed offline after a lost start comes back with a rejoin',
      'error ~5, lose starts ~0, next ~5, hold reads ~0, remove msg-9 ~1, fail read ~5, rejoin by replay ~8, answer read ~5',
      'msg-9',
    ],
  ])('keep what the thread holds: %s', async (_name, script, onPage) => {
    const result = await play(1, script.split(', '));
    // Back on the page with the rejoin itself, before anything else reads the thread.
    expect(result.atRest).toContain(onPage);
    expect(wrongIn(result)).toBeUndefined();
  });

  // Seed 79836, cut down: the rejoined stream answered a Retry, and no request was made.
  test('send a Retry whose start was out when the run was rejoined', async () => {
    const script =
      'send ~3, lost msg-0 ~5, drop ~3, retry msg-0 ~0, rejoin by replay ~0, lose starts ~4, retry msg-0 ~5';
    const result = await play(1, script.split(', '));
    expect(wrongIn(result)).toBeUndefined();
    // The stream the start did not take went unread, so the run is joined again after that turn.
    expect(result.joinsAtRest).toBe(2);
  });

  test('leave a row Retry could not check, and say so', async () => {
    const script = [
      'error ~5',
      'hold starts ~0',
      'next ~3',
      'fail start ~5',
      'hold reads ~0',
      'retry msg-9 ~3',
      'fail read ~8',
    ];
    const result = await play(1, script);
    expect(result.atRest).toEqual(['msg-9 failed']);
    // The row's own popover says why, and no alert does.
    expect(result.uncheckedAtRest).toBe(true);
  });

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
