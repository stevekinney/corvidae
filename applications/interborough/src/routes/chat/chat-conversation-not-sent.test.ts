/**
 * A message that did not go out, and one that has to wait for the run (COR-3678): what the page
 * says of each, and what Retry and Remove do.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { cleanup, fireEvent } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import { readyAgent } from '~/src/lib/bureau-stub.test-support.ts';
import { AGENT, CONTEXT, typeInComposer } from '~/src/lib/route-component.test-support.ts';
import {
  type Answers,
  callsTo,
  mount,
  restoreBureau,
  serve,
  TURNS,
} from './chat-more-menu.test-support.ts';

afterEach(() => {
  cleanup();
  restoreBureau();
});

const WORDS = 'Then check order 4476.';
const metadata = { '@lostgradient/bureau': { runId: 'run', sessionId: 'session-1' } };
const started = { type: 'RUN_STARTED', threadId: 'session-1', runId: 'run', metadata };
const finished = {
  type: 'RUN_FINISHED',
  threadId: 'session-1',
  runId: 'run',
  outcome: { type: 'success' },
  metadata,
};
const snapshot = { type: 'MESSAGES_SNAPSHOT', messages: TURNS };
const running = { type: 'STATE_SNAPSHOT', snapshot: {} };

const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;

/** A stream of the run's events that stays open until it is ended or dropped. */
/** With `cursors`, each frame has an id the page can rejoin from. */
function liveRun(cursors = false) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let written = 0;
  const body = new ReadableStream<Uint8Array>({
    start: (opened) => {
      controller = opened;
    },
  });
  const write = (...events: unknown[]) => {
    for (const event of events) {
      const id = cursors ? `id: ${(written += 1)}\n` : '';
      controller.enqueue(new TextEncoder().encode(id + frame(event)));
    }
  };
  return {
    response: new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
    write,
    drop: () => controller.error(new TypeError('Failed to fetch')),
    finish: () => {
      write(finished);
      controller.close();
    },
  };
}

const page = () => document.body.textContent ?? '';
const alert = () => page().includes(CHAT_COPY.failureTitle);
/** What is on screen: a live region keeps the last thing it announced. */
const seen = () => {
  const copy = document.body.cloneNode(true) as HTMLElement;
  for (const element of copy.querySelectorAll('.cinder-sr-only')) element.remove();
  return copy.textContent ?? '';
};
const rows = () =>
  [...document.querySelectorAll('article[data-message-id]')].filter((row) =>
    row.textContent?.includes(WORDS),
  ).length;

/** Sends `WORDS` from the composer of a chat whose next start goes as `start` says. */
async function send(start: () => Response, stored: () => readonly unknown[] = () => []) {
  const served = serve(TURNS, {}, start);
  const messages = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith('/messages'))
        return Response.json({ threadId: 'session-1', messages: [...TURNS, ...stored()] });
      return messages(input, init);
    },
    { preconnect: messages.preconnect },
  );
  const view = mount();
  await view.findByText('Second answer');
  const box = await typeInComposer(view.container, WORDS);
  await fireEvent.keyDown(box, { key: 'Enter' });
  return { served, view };
}

const lost = () => {
  throw new TypeError('Failed to fetch');
};
const busy = () =>
  new Response(
    frame({ type: 'RUN_ERROR', code: 'THREAD_BUSY', message: 'Thread session-1 is busy.' }),
    { headers: { 'content-type': 'text/event-stream' } },
  );

const openNotSent = async (view: ReturnType<typeof mount>) => {
  const icon = await view.findByRole('button', { name: 'Not sent: details' });
  await fireEvent.click(icon);
  await view.findByRole('button', { name: 'Remove' });
};

describe('a message that reads Not sent', () => {
  test('says it on its row alone when a busy thread refused it', async () => {
    const { view } = await send(busy);
    await view.findByRole('button', { name: 'Not sent: details' });

    expect(alert()).toBe(false);
    expect(page()).not.toContain('session-1 is busy');
    await openNotSent(view);
    await fireEvent.click(view.getByRole('button', { name: 'Remove' }));
    await waitUntil(() => rows() === 0, { message: 'the row is gone' });
  });

  test('has Remove before Retry, opens on Retry, and goes, leaving focus in the composer', async () => {
    const { view } = await send(lost);
    await openNotSent(view);
    const remove = view.getByRole('button', { name: 'Remove' });
    const retry = view.getByRole('button', { name: 'Retry' });
    expect(remove.compareDocumentPosition(retry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitUntil(() => document.activeElement === retry, { message: 'Retry has focus' });

    // Remove is a button, so Enter and Space press it.
    expect(remove.tagName).toBe('BUTTON');
    remove.focus();
    await fireEvent.click(remove);

    await waitUntil(() => rows() === 0, { message: 'the row is gone' });
    await view.findByText('Message removed');
    await waitUntil(
      () => document.activeElement?.closest('[data-chat-composer], .chat-input') !== null,
      { message: 'focus is in the composer' },
    );
    expect(alert()).toBe(false);
  });

  test('stays, marked sent, and says so when the server has it after all', async () => {
    let id = '';
    let kept = false;
    const answer = { id: 'a9', role: 'assistant', content: 'Order 4476 has shipped.' };
    const { view } = await send(lost, () =>
      kept ? [{ id, role: 'user', content: WORDS }, answer] : [],
    );
    await openNotSent(view);
    id = [...document.querySelectorAll('article[data-message-id]')]
      .find((row) => row.textContent?.includes(WORDS))!
      .getAttribute('data-message-id')!;
    kept = true;

    await fireEvent.click(view.getByRole('button', { name: 'Remove' }));

    await view.findByText('Already sent');
    // It arrived, so its answer is read too.
    await view.findByText(answer.content);
    expect(rows()).toBe(1);
    expect(view.queryByRole('button', { name: 'Not sent: details' }) === null).toBe(true);
    expect(alert()).toBe(false);
  });

  test('takes its alert with it when a Retry delivers it', async () => {
    let attempts = 0;
    const { view } = await send(() => {
      attempts += 1;
      if (attempts === 1)
        return new Response(
          frame({ type: 'RUN_ERROR', code: 'RUN_FAILED', message: 'The run could not start.' }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      return new Response([started, finished].map(frame).join(''), {
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    await view.findByText('The run could not start.');
    await openNotSent(view);

    await fireEvent.click(view.getByRole('button', { name: 'Retry' }));

    await waitUntil(() => view.queryByRole('button', { name: 'Not sent: details' }) === null, {
      message: 'the row reads as sent',
    });
    expect(alert()).toBe(false);
    expect(page()).not.toContain('The run could not start.');
  });

  test('keeps the alert of a run that failed of itself', async () => {
    const { view } = await send(
      () =>
        new Response(
          [
            started,
            { type: 'RUN_ERROR', code: 'RUN_FAILED', message: 'The model is gone.', metadata },
          ]
            .map(frame)
            .join(''),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    );

    await view.findByText('The model is gone.');
    expect(alert()).toBe(true);
  });
});

describe('a message sent while the run’s stream is down', () => {
  test('waits under Up next until the run ends, and goes out once', async () => {
    const reads: ReturnType<typeof liveRun>[] = [];
    const served = serve(TURNS, {}, undefined, () => {
      const read = liveRun();
      read.write(started, snapshot, running);
      reads.push(read);
      return read.response;
    });
    const view = mount();
    await view.findByRole('button', { name: /stop/i });

    reads[0]!.drop();
    await waitUntil(() => page().includes('Reconnecting'), { message: 'the page says it is down' });
    const box = await typeInComposer(view.container, WORDS);
    await fireEvent.keyDown(box, { key: 'Enter' });
    await view.findByText('Up next');
    // Nothing can be handed to a run the page cannot read, and only the reconnect is said.
    expect(view.queryByRole('button', { name: 'Send now instead' }) === null).toBe(true);
    expect(alert()).toBe(false);

    await waitUntil(() => reads.length === 2, { message: 'the run is joined again' });
    await view.findByRole('button', { name: 'Send now instead' });
    expect(served.runs).toHaveLength(0);
    expect(page()).toContain('Up next');
    expect(alert()).toBe(false);
    expect(seen()).not.toContain('Reconnecting');

    reads[1]!.finish();
    await waitUntil(() => served.runs.length === 1, { message: 'the message goes out' });
    await waitUntil(() => !page().includes('Up next'), { message: 'the queue is empty' });
    expect(served.runs).toHaveLength(1);
    expect(page()).not.toContain('Not sent');
  });

  test('waits under Up next for a Codex agent too, and is not sent as input', async () => {
    const reads: ReturnType<typeof liveRun>[] = [];
    const served = serve(
      TURNS,
      {
        'bureau.agents.list': () => ({ agents: [{ ...AGENT, kind: 'file' }] }),
        'bureau.agents.definitions.get': () =>
          readyAgent({
            definition: { ...readyAgent().definition!, codex: { workingDirectory: '/work' } },
          }),
        'bureau.contexts.get': () => ({ ...CONTEXT, activity: 'running' }),
        'bureau.contexts.input': () => ({
          outcome: 'admitted',
          receipt: { id: 'row', state: 'accepted' },
          tasks: [],
        }),
      },
      undefined,
      () => {
        const read = liveRun();
        read.write(started, snapshot, running);
        reads.push(read);
        return read.response;
      },
    );
    const view = mount();
    await view.findByRole('button', { name: /stop/i });
    // A Codex agent takes a message as input at once while its run is read.
    const first = await typeInComposer(view.container, 'Before the drop.');
    await fireEvent.keyDown(first, { key: 'Enter' });
    await waitUntil(() => callsTo(served, 'bureau.contexts.input').length === 1, {
      message: 'it goes live',
    });

    reads[0]!.drop();
    await waitUntil(() => page().includes('Reconnecting'), { message: 'the page says it is down' });
    const box = await typeInComposer(view.container, WORDS);
    await fireEvent.keyDown(box, { key: 'Enter' });
    await view.findByText('Up next');

    await waitUntil(() => reads.length === 2, { message: 'the run is joined again' });
    await view.findByRole('button', { name: 'Send now instead' });
    expect(served.runs).toHaveLength(0);
    expect(callsTo(served, 'bureau.contexts.input')).toHaveLength(1);

    // Rejoined: a message sent now still waits behind the one under Up next, and the hint says so.
    expect(page()).not.toContain('while it works.');
    const taken = callsTo(served, 'bureau.contexts.input')[0]!.params['input'] as { id: string };
    reads[1]!.write({
      type: 'CUSTOM',
      name: 'bureau.inputs-delivered',
      value: { runId: 'run', inputIds: [taken.id] },
    });
    reads[1]!.finish();
    await waitUntil(() => served.runs.length === 1, { message: 'the message goes out' });
    await waitUntil(() => !page().includes('Up next'), { message: 'the queue is empty' });
    expect(callsTo(served, 'bureau.contexts.input')).toHaveLength(1);
  });
});

describe('a run that ends while its stream is down', () => {
  const unanswered = [...TURNS, { id: 'u3', role: 'user', content: 'Third question' }];

  /** Joins a run whose stream then drops; the join after it finds no run going. */
  async function dropAndFail(answers: Answers = {}, thread: readonly unknown[] = unanswered) {
    const read = liveRun();
    read.write(started, { type: 'MESSAGES_SNAPSHOT', messages: thread }, running);
    let joins = 0;
    const served = serve(thread, answers, undefined, () => {
      joins += 1;
      if (joins === 1) return read.response;
      return new Response(frame({ type: 'RUN_ERROR', code: 'RUN_NOT_FOUND', message: 'none' }), {
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    const view = mount();
    await view.findByRole('button', { name: /stop/i });
    read.drop();
    await waitUntil(() => page().includes('Reconnecting'), { message: 'the page says it is down' });
    expect(alert()).toBe(false);
    await waitUntil(() => joins === 2, { message: 'the run is found over' });
    return { view, served };
  }

  const count = (text: string) => page().split(text).length - 1;

  test('says the agent did not answer, once', async () => {
    await dropAndFail();

    await waitUntil(alert, { message: 'the page says so' });
    expect(seen()).not.toContain('Reconnecting');
    expect(count(CHAT_COPY.failureTitle)).toBe(1);
    expect(count(CHAT_COPY.stopReasons.failed)).toBe(1);
    expect(page()).not.toContain('Failed to fetch');
  });

  const record = (status: string, statusMessage: string) => ({
    'bureau.tasks.list': () => ({
      tasks: [
        {
          id: 'run',
          status,
          finishReason: status === 'failed' ? 'error' : 'aborted',
          statusMessage,
          updatedAt: '2026-10-01T00:00:00.000Z',
        },
      ],
      nextOffset: null,
    }),
  });

  test('says it on the turn alone, with Retry, where the run’s record can be read', async () => {
    const { view } = await dropAndFail(record('failed', 'The model is gone.'));

    await view.findByText('The model is gone.');
    expect(count('The model is gone.')).toBe(1);
    expect(alert()).toBe(false);
    expect(view.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  const partway = [...unanswered, { id: 'a3', role: 'assistant', content: 'Half of an answer' }];

  test('says a failure after part of a reply on the turn alone', async () => {
    const { view } = await dropAndFail(record('failed', 'The model is gone.'), partway);

    // The line words the record's reason as the end of its own sentence.
    await waitUntil(() => page().includes('model is gone'), { message: 'the turn says it' });
    expect(view.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(count('model is gone')).toBe(1);
    expect(alert()).toBe(false);
  });

  test('says once that it can’t tell how a reply ended, where no record can be read', async () => {
    const unreadable = () => {
      throw new Error('unreadable');
    };
    await dropAndFail({ 'bureau.tasks.list': unreadable }, partway);

    await waitUntil(() => page().includes(CHAT_COPY.unknownEnding.reason), {
      message: 'the page says so',
    });
    expect(count(CHAT_COPY.unknownEnding.title)).toBe(1);
    expect(count(CHAT_COPY.unknownEnding.reason)).toBe(1);
    expect(page()).not.toContain(CHAT_COPY.failureTitle);
  });

  test('keeps telling a failure it can’t read once a waiting message goes out', async () => {
    const unreadable = () => {
      throw new Error('unreadable');
    };
    const read = liveRun();
    read.write(started, { type: 'MESSAGES_SNAPSHOT', messages: partway }, running);
    let joins = 0;
    const served = serve(partway, { 'bureau.tasks.list': unreadable }, undefined, () => {
      joins += 1;
      if (joins === 1) return read.response;
      return new Response(frame({ type: 'RUN_ERROR', code: 'RUN_NOT_FOUND', message: 'none' }), {
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    const view = mount();
    await view.findByRole('button', { name: /stop/i });
    read.drop();
    await waitUntil(() => page().includes('Reconnecting'), { message: 'the page says it is down' });
    const box = await typeInComposer(view.container, WORDS);
    await fireEvent.keyDown(box, { key: 'Enter' });
    await waitUntil(() => served.runs.length === 1, { message: 'the waiting message goes out' });
    await waitUntil(() => !page().includes('Up next'), { message: 'the queue is empty' });

    expect(count(CHAT_COPY.unknownEnding.reason)).toBe(1);
  });

  test('does not call a run stopped elsewhere unanswered', async () => {
    const { view } = await dropAndFail(record('canceled', 'Stopped in another window.'));

    await view.findByText('Stopped in another window.');
    expect(alert()).toBe(false);
  });
});

describe('Retry on a message the page cannot check', () => {
  test('says why in the row’s own popover, and raises no alert', async () => {
    const served = serve(TURNS, {}, lost);
    const real = globalThis.fetch;
    let unreadable = false;
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (unreadable && url.endsWith('/messages')) throw new TypeError('Failed to fetch');
        return real(input, init);
      },
      { preconnect: real.preconnect },
    );
    const view = mount();
    await view.findByText('Second answer');
    const box = await typeInComposer(view.container, WORDS);
    await fireEvent.keyDown(box, { key: 'Enter' });
    await openNotSent(view);
    unreadable = true;
    const sent = served.runs.length;
    await fireEvent.click(view.getByRole('button', { name: 'Retry' }));

    await waitUntil(() => page().includes(CHAT_COPY.notSent.unchecked), {
      message: 'the row says why',
    });
    expect(view.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(served.runs).toHaveLength(sent);
  });
});

const OTHER = 'And order 4477.';
const codex = {
  'bureau.agents.list': () => ({ agents: [{ ...AGENT, kind: 'file' }] }),
  'bureau.agents.definitions.get': () =>
    readyAgent({
      definition: { ...readyAgent().definition!, codex: { workingDirectory: '/work' } },
    }),
};
const idOf = (text: string) =>
  [...document.querySelectorAll('article[data-message-id]')]
    .find((row) => row.textContent?.includes(text))
    ?.getAttribute('data-message-id') ?? undefined;
const sendAlso = async (view: ReturnType<typeof mount>, text: string) => {
  const box = await typeInComposer(view.container, text);
  await fireEvent.keyDown(box, { key: 'Enter' });
};
const unsentIcons = (view: ReturnType<typeof mount>) =>
  view.queryAllByRole('button', { name: 'Not sent: details' });

/** A chat whose thread can be made to answer late, or not at all. */
function flakyThread() {
  const thread = {
    mode: 'readable' as 'readable' | 'unreadable' | 'late',
    stored: [] as readonly unknown[],
    reads: [] as Array<() => void>,
  };
  const served = serve(TURNS, {}, lost);
  const real = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.endsWith('/messages')) return real(input, init);
      if (thread.mode === 'unreadable') throw new TypeError('Failed to fetch');
      if (thread.mode === 'late')
        await new Promise<void>((resolve) => void thread.reads.push(resolve));
      return Response.json({ threadId: 'session-1', messages: [...TURNS, ...thread.stored] });
    },
    { preconnect: real.preconnect },
  );
  return { served, thread };
}

describe('a message the person removes', () => {
  test('is not taken by a turn that starts while the removal is asked', async () => {
    const { served, thread } = flakyThread();
    const view = mount();
    await view.findByText('Second answer');
    await sendAlso(view, WORDS);
    await openNotSent(view);
    const removed = idOf(WORDS)!;
    thread.mode = 'late';
    await fireEvent.click(view.getByRole('button', { name: 'Remove' }));
    await waitUntil(() => thread.reads.length === 1, { message: 'the removal asks the thread' });

    await sendAlso(view, OTHER);
    await waitUntil(() => served.runs.length === 2, { message: 'the next turn starts' });
    expect(JSON.stringify(served.runs[1]!['messages'])).not.toContain(removed);

    thread.mode = 'readable';
    thread.reads[0]!();
    await waitUntil(() => rows() === 0, { message: 'the row is gone' });
  });

  test('is not sent by a Retry that was still reading the thread', async () => {
    const { served, thread } = flakyThread();
    const view = mount();
    await view.findByText('Second answer');
    await sendAlso(view, WORDS);
    await openNotSent(view);
    thread.mode = 'late';
    await fireEvent.click(view.getByRole('button', { name: 'Retry' }));
    await waitUntil(() => thread.reads.length === 1, { message: 'Retry asks the thread' });
    await fireEvent.click(view.getByRole('button', { name: 'Remove' }));
    await waitUntil(() => thread.reads.length === 2, { message: 'the removal asks the thread' });

    thread.mode = 'readable';
    thread.reads[0]!();
    thread.reads[1]!();

    await waitUntil(() => rows() === 0, { message: 'the row is gone' });
    expect(served.runs).toHaveLength(1);
  });

  test.each(['the next rejoin', 'a snapshot on the open stream'])(
    'comes back with %s when the run turns out to have taken it',
    async (how) => {
      const reads: ReturnType<typeof liveRun>[] = [];
      const resumed: (string | null)[] = [];
      let taken = '';
      let release: (() => void) | undefined;
      const offline = () => {
        throw new TypeError('Failed to fetch');
      };
      const served = serve(
        TURNS,
        {
          // A Codex agent takes a message as input at once while its run is read.
          ...codex,
          'bureau.contexts.get': () => ({ ...CONTEXT, activity: 'running' }),
          'bureau.contexts.input': offline,
          'bureau.contexts.retract': offline,
        },
        undefined,
        () => {
          const read = liveRun(true);
          // A first join, and one that asks for no cursor, gets the thread as it stands.
          const stored = taken === '' ? [] : [{ id: taken, role: 'user', content: WORDS }];
          const whole = reads.length === 0 || resumed.at(-1) === null;
          read.write(started);
          if (whole) read.write({ ...snapshot, messages: [...TURNS, ...stored] });
          read.write(running);
          reads.push(read);
          return read.response;
        },
      );
      let unreadable = false;
      const real = globalThis.fetch;
      globalThis.fetch = Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input instanceof Request ? input.url : input);
          if (url.endsWith('/messages') && unreadable) throw new TypeError('Failed to fetch');
          if (url.includes('/threads/')) {
            resumed.push(new Headers(init?.headers).get('Last-Event-ID'));
            if (reads.length > 0) await new Promise<void>((resolve) => void (release = resolve));
          }
          return real(input, init);
        },
        { preconnect: real.preconnect },
      );
      const view = mount();
      await view.findByRole('button', { name: /stop/i });
      reads[0]!.write({ type: 'STEP_STARTED', stepName: 'step-0' });
      await sendAlso(view, WORDS);
      await waitUntil(() => unsentIcons(view).length === 1, { message: 'the input is lost' });
      taken = idOf(WORDS)!;
      unreadable = true;
      if (how === 'the next rejoin') reads[0]!.drop();
      await openNotSent(view);
      await fireEvent.click(view.getByRole('button', { name: 'Remove' }));
      await waitUntil(() => rows() === 0, { message: 'the row is gone' });
      expect(callsTo(served, 'bureau.contexts.input')).toHaveLength(1);

      if (how === 'the next rejoin') {
        await waitUntil(() => release !== undefined, { message: 'the page asks to rejoin' });
        release!();
      } else {
        const messages = [...TURNS, { id: taken, role: 'user', content: WORDS }];
        reads[0]!.write({ ...snapshot, messages });
      }

      await waitUntil(() => rows() === 1, { message: 'the row is back' });
      expect(idOf(WORDS)).toBe(taken);
    },
  );

  test('comes back at the end of the next turn, with no rejoin', async () => {
    let attempts = 0;
    let taken = '';
    let unreadable = false;
    const answer = { id: 'a9', role: 'assistant', content: 'Order 4476 has shipped.' };
    serve(TURNS, {}, () => {
      attempts += 1;
      if (attempts === 1) return lost();
      return new Response([started, finished].map(frame).join(''), {
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    const real = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (!url.endsWith('/messages')) return real(input, init);
        if (unreadable) throw new TypeError('Failed to fetch');
        const stored = taken === '' ? [] : [{ id: taken, role: 'user', content: WORDS }, answer];
        return Response.json({ threadId: 'session-1', messages: [...TURNS, ...stored] });
      },
      { preconnect: real.preconnect },
    );
    const view = mount();
    await view.findByText('Second answer');
    await sendAlso(view, WORDS);
    await openNotSent(view);
    // The thread took it and answered; only the answer to the request was lost.
    taken = idOf(WORDS)!;
    unreadable = true;
    await fireEvent.click(view.getByRole('button', { name: 'Remove' }));
    await waitUntil(() => rows() === 0, { message: 'the row is gone' });

    unreadable = false;
    await sendAlso(view, OTHER);

    await view.findByText(answer.content);
    expect(idOf(WORDS)).toBe(taken);
    expect(rows()).toBe(1);
  });

  test('comes back in its place when the thread turns out to hold it', async () => {
    const { thread } = flakyThread();
    const view = mount();
    await view.findByText('Second answer');
    await sendAlso(view, WORDS);
    await openNotSent(view);
    const removed = idOf(WORDS)!;
    thread.mode = 'unreadable';
    await fireEvent.click(view.getByRole('button', { name: 'Remove' }));
    await waitUntil(() => rows() === 0, { message: 'the row is gone' });

    await sendAlso(view, OTHER);
    await waitUntil(() => unsentIcons(view).length === 1, { message: 'the next one is lost' });
    thread.mode = 'readable';
    thread.stored = [
      { id: removed, role: 'user', content: WORDS },
      { id: 'a9', role: 'assistant', content: 'Order 4476 has shipped.' },
    ];
    await fireEvent.click(unsentIcons(view)[0]!);
    await fireEvent.click(await view.findByRole('button', { name: 'Retry' }));

    await view.findByText('Already sent');
    expect(rows()).toBe(1);
    expect(idOf(WORDS)).toBe(removed);
    expect(page().indexOf(WORDS)).toBeLessThan(page().indexOf('Order 4476 has shipped.'));
  });
});

describe('a Codex turn stopped before its start is answered', () => {
  test('does not say its message was sent while the agent worked', async () => {
    const start = liveRun();
    const served = serve(TURNS, codex, () => start.response);
    const view = mount();
    await view.findByText('Second answer');
    await sendAlso(view, WORDS);
    await waitUntil(() => served.runs.length === 1, { message: 'the start goes out' });

    await fireEvent.click(await view.findByRole('button', { name: /stop/i }));
    start.write(started);

    await waitUntil(() => view.queryByRole('button', { name: /stop/i }) === null, {
      message: 'the turn is stopped',
    });
    await waitUntil(() => unsentIcons(view).length === 0, { message: 'the start is taken' });
    expect(rows()).toBe(1);
    expect(seen()).not.toContain('was working');
  });
});

describe('why a row was not sent again', () => {
  const summaries = () =>
    [...document.querySelectorAll('.chat-message-not-sent-summary [role="status"]')].map(
      (element) => element.textContent?.trim(),
    );

  test.each([
    ['Retry', 'lacks'],
    ['Remove', 'holds'],
  ])('is dropped once %s on the other row reads a thread that %s it', async (press, answer) => {
    const { served, thread } = flakyThread();
    const view = mount();
    await view.findByText('Second answer');
    await sendAlso(view, WORDS);
    await waitUntil(() => unsentIcons(view).length === 1, { message: 'the first is lost' });
    await sendAlso(view, OTHER);
    await waitUntil(() => unsentIcons(view).length === 2, { message: 'the second is lost' });
    const first = idOf(WORDS)!;

    await fireEvent.click(unsentIcons(view)[0]!);
    thread.mode = 'unreadable';
    await fireEvent.click(await view.findByRole('button', { name: 'Retry' }));
    await waitUntil(() => summaries().includes(CHAT_COPY.notSent.unchecked), {
      message: 'the row says why',
    });

    thread.mode = 'readable';
    const second = idOf(OTHER)!;
    if (answer === 'holds') thread.stored = [{ id: second, role: 'user', content: OTHER }];
    await fireEvent.click(unsentIcons(view)[1]!);
    // The button in the second row's popover, which says nothing of a check.
    const popover = [...document.querySelectorAll('.chat-message-not-sent-summary')].find(
      (summary) => summary.textContent?.includes(CHAT_COPY.notSent.online),
    )!;
    await fireEvent.click(
      popover.parentElement!.querySelector(
        `.chat-message-${press === 'Retry' ? 'retry' : 'remove-not-sent'}`,
      )!,
    );

    await waitUntil(
      () => (answer === 'holds' ? unsentIcons(view).length === 1 : served.runs.length === 3),
      { message: 'the other row is settled' },
    );
    await waitUntil(() => unsentIcons(view).length > 0, { message: 'the first is still unsent' });

    // The row whose check failed, opened again.
    const icon = () =>
      document
        .querySelector(`article[data-message-id="${first}"]`)!
        .closest('.chat-message-wrapper')!
        .querySelector<HTMLElement>('.chat-message-not-sent-icon')!;
    const opened = () => icon().getAttribute('aria-expanded') === 'true';
    if (!opened()) await fireEvent.click(icon());
    await waitUntil(opened, { message: 'its popover is open' });
    expect(summaries()).not.toContain(CHAT_COPY.notSent.unchecked);
  });

  test('is not said while Retry asks again', async () => {
    const { thread } = flakyThread();
    const view = mount();
    await view.findByText('Second answer');
    await sendAlso(view, WORDS);
    await openNotSent(view);
    thread.mode = 'unreadable';
    await fireEvent.click(view.getByRole('button', { name: 'Retry' }));
    await waitUntil(() => summaries().includes(CHAT_COPY.notSent.unchecked), {
      message: 'the row says why',
    });

    thread.mode = 'late';
    await fireEvent.click(view.getByRole('button', { name: 'Retry' }));
    await waitUntil(() => thread.reads.length === 1, { message: 'Retry asks the thread again' });

    expect(summaries()).toEqual([CHAT_COPY.notSent.online]);
  });

  test('is dropped once another start has carried the row', async () => {
    const { served, thread } = flakyThread();
    const view = mount();
    await view.findByText('Second answer');
    await sendAlso(view, WORDS);
    await openNotSent(view);
    thread.mode = 'unreadable';
    await fireEvent.click(view.getByRole('button', { name: 'Retry' }));
    await waitUntil(() => summaries().includes(CHAT_COPY.notSent.unchecked), {
      message: 'the row says why',
    });
    const first = idOf(WORDS)!;

    // The next message's start takes the first along, and is lost too.
    await sendAlso(view, OTHER);
    await waitUntil(() => served.runs.length === 2, { message: 'the next start goes out' });
    expect(JSON.stringify(served.runs[1]!['messages'])).toContain(first);
    await waitUntil(() => unsentIcons(view).length === 2, { message: 'both are lost' });

    const icon = document
      .querySelector(`article[data-message-id="${first}"]`)!
      .closest('.chat-message-wrapper')!
      .querySelector<HTMLElement>('.chat-message-not-sent-icon')!;
    if (icon.getAttribute('aria-expanded') !== 'true') await fireEvent.click(icon);
    await waitUntil(() => icon.getAttribute('aria-expanded') === 'true', { message: 'it is open' });
    await waitUntil(() => summaries().length > 0, { message: 'its popover is drawn' });
    expect(summaries()).not.toContain(CHAT_COPY.notSent.unchecked);
  });

  test('is said of the row that was retried, and announced', async () => {
    const { thread } = flakyThread();
    const view = mount();
    await view.findByText('Second answer');
    await sendAlso(view, WORDS);
    await waitUntil(() => unsentIcons(view).length === 1, { message: 'the first is lost' });
    await sendAlso(view, OTHER);
    await waitUntil(() => unsentIcons(view).length === 2, { message: 'the second is lost' });
    const summaries = () =>
      [...document.querySelectorAll('.chat-message-not-sent-summary [role="status"]')].map(
        (element) => element.textContent?.trim(),
      );

    await fireEvent.click(unsentIcons(view)[0]!);
    thread.mode = 'unreadable';
    await fireEvent.click(await view.findByRole('button', { name: 'Retry' }));
    await waitUntil(() => summaries().includes(CHAT_COPY.notSent.unchecked), {
      message: 'the row says why',
    });

    await fireEvent.click(unsentIcons(view)[1]!);
    await waitUntil(() => summaries().includes(CHAT_COPY.notSent.online), {
      message: 'the other row says nothing of a check it never had',
    });
    expect(summaries()).toEqual([CHAT_COPY.notSent.unchecked, CHAT_COPY.notSent.online]);
  });
});

describe('two messages that did not go out', () => {
  test('lets the first be retried, and it moves after the second', async () => {
    let online = false;
    const { view, served } = await send(() =>
      online
        ? new Response([started, finished].map(frame).join(''), {
            headers: { 'content-type': 'text/event-stream' },
          })
        : lost(),
    );
    await view.findByRole('button', { name: 'Not sent: details' });
    const box = await typeInComposer(view.container, 'And order 4477.');
    await fireEvent.keyDown(box, { key: 'Enter' });
    await waitUntil(
      () => view.queryAllByRole('button', { name: 'Not sent: details' }).length === 2,
      { message: 'both read Not sent' },
    );
    online = true;

    await fireEvent.click(view.getAllByRole('button', { name: 'Not sent: details' })[0]!);
    await fireEvent.click(await view.findByRole('button', { name: 'Retry' }));

    await waitUntil(() => page().indexOf(WORDS) > page().indexOf('And order 4477.'), {
      message: 'the first went out, after the second',
    });
    expect(served.runs).toHaveLength(3);
    // The start carried the second into the thread with the first, so neither reads Not sent.
    await waitUntil(
      () => view.queryAllByRole('button', { name: 'Not sent: details' }).length === 0,
      { message: 'both read as sent' },
    );
  });
});
