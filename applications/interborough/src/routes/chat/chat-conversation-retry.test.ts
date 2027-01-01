/**
 * What the chat page shows around Retry on a turn whose run failed (COR-3702): the button keeps its
 * place and the focus while the Bureau is asked, a retry the page watches fail is offered again and
 * says so, the line says where Retry sends the message again, and a retry being joined is never
 * called an agent that wrote nothing. What Retry asks of the Bureau is in
 * `chat-session-answer-again.svelte.test.ts`.
 */
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import { readyAgent, StubFault } from '~/src/lib/bureau-stub.test-support.ts';
import { createQueryClient } from '~/src/lib/query.ts';
import {
  AGENT,
  bureau,
  CONTEXT,
  landAt,
  typeInComposer,
} from '~/src/lib/route-component.test-support.ts';
import ChatToasts from '~/src/lib/toast-page.test-harness.svelte';
import ChatConversation from './chat-conversation.svelte';

const QUESTION = { id: 'u1', role: 'user', content: 'Please refund order 4471.' };
const PARTIAL = { id: 'run-1:step:0', role: 'assistant', content: 'Order 4471 is' };
type Row = { readonly id: string; readonly role: string; readonly content: string };

const NOTHING_WRITTEN = 'The agent finished without writing an answer';
/** The Bureau's own words for a refusal, which are for a log and never for the person. */
const WENT_ON = 'Thread "session-1" went on after run "run-1"';

let restore: (() => void) | undefined;
afterEach(() => {
  cleanup();
  restore?.();
  restore = undefined;
});

/** A chat whose last run failed. The run a Retry starts is joined, and goes until `fail` settles. */
function open(
  rows: readonly Row[],
  options: {
    readonly finishReason?: string;
    readonly codex?: boolean;
    /** How the runs before the first press ended, oldest first. */
    readonly ended?: readonly ('failed' | 'completed')[];
  } = {},
) {
  const served = {
    refuses: false,
    /** The Bureau holds no such chat for Retry, and so reads of it say, unless they fail. */
    notFound: false,
    reads: 'as Retry' as 'as Retry' | 'still there' | 'fail',
    /** Which reads fail once the Bureau has answered a Retry, and how many have. */
    drops: undefined as 'every read' | 'only the read of its run' | undefined,
    dropped: 0,
    /** How often Retry asked the Bureau to go on, and how often a message was sent. */
    resumed: 0,
    sent: 0,
    /** What another tab's Retry added to the chat, by the time this one sends the message again. */
    wentOn: undefined as readonly Row[] | undefined,
    asked: Promise.withResolvers<void>(),
    answer: Promise.withResolvers<void>(),
    fail: Promise.withResolvers<void>(),
    runs: (options.ended ?? ['failed']).map((status, index) => ({
      id: `run-${index + 1}`,
      status: status as string,
    })),
  };
  const before = served.runs.length;
  const task = (run: { readonly id: string; readonly status: string }) => ({
    id: run.id,
    contextId: 'session-1',
    agentName: 'assistant',
    owner: 'owner',
    actor: null,
    kind: 'chat',
    origin: { kind: 'chat' },
    status: run.status,
    finishReason: run.status === 'failed' ? (options.finishReason ?? 'error') : null,
    statusMessage: run.status === 'failed' ? 'The model provider dropped the connection.' : null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:01.000Z',
    cleanup: null,
    openWaits: [],
  });
  const stub = bureau(
    {
      'bureau.contexts.get': () => {
        if (!served.notFound || served.reads === 'still there') return CONTEXT;
        if (served.reads === 'fail') throw new StubFault('Unavailable', 503, 'not now');
        throw new StubFault('NotFound', 404, 'No such context.', { resource: 'context' });
      },
      'bureau.agents.list': () => ({
        agents: [options.codex === true ? { ...AGENT, kind: 'file' } : AGENT],
      }),
      'bureau.agents.definitions.get': () => {
        const agent = readyAgent({ id: 'assistant' });
        return options.codex === true
          ? { ...agent, definition: { ...agent.definition, codex: { workingDirectory: '/work' } } }
          : agent;
      },
      'bureau.tasks.list': () => ({
        tasks: served.runs.toReversed().map(task),
        nextPageToken: null,
      }),
      'bureau.tasks.get': ({ taskId }: { taskId: string }) => ({
        task: task(served.runs.find((run) => run.id === taskId) ?? served.runs[0]!),
      }),
      'bureau.contexts.resumeturn': async () => {
        served.resumed += 1;
        served.asked.resolve();
        await served.answer.promise;
        if (served.notFound) {
          throw new StubFault('NotFound', 404, 'No such context.', { resource: 'context' });
        }
        if (served.refuses) {
          throw new StubFault('Unavailable', 503, 'not now', { reason: 'shutting-down' });
        }
        if (served.wentOn !== undefined) {
          throw new StubFault('Conflict', 409, 'no', { reason: 'run-not-resumable' });
        }
        const resumedRunId = served.runs.at(-1)!.id;
        const runId = `run-${served.runs.length + 1}`;
        served.runs.push({ id: runId, status: 'running' });
        return { contextId: 'session-1', runId, resumedRunId };
      },
    } as never,
    (url) => {
      if (url.includes('/runs/')) return new Response(null, { status: 404 });
      if (
        served.drops !== undefined &&
        served.runs.length > before &&
        url.includes('/threads/') &&
        (served.drops === 'every read' || url.endsWith('/run'))
      ) {
        served.dropped += 1;
        throw new TypeError('The network connection was lost.');
      }
      // A message sent again: its run has not begun.
      if (url.endsWith('/run') && url.includes('/agents/')) {
        served.sent += 1;
        served.asked.resolve();
        if (served.wentOn !== undefined) {
          served.runs.push({ id: `run-${served.runs.length + 1}`, status: 'completed' });
          const refused = { type: 'RUN_ERROR', message: WENT_ON, code: 'THREAD_ADVANCED' };
          return new Response(`data: ${JSON.stringify(refused)}\n\n`, {
            headers: { 'content-type': 'text/event-stream' },
          });
        }
        return new Response(new ReadableStream(), {
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      const going = served.runs.find((run) => run.status === 'running');
      // The run the Retry started has begun its reply and written nothing yet.
      const messages =
        going === undefined
          ? [...rows, ...(served.runs.length > before ? (served.wentOn ?? []) : [])]
          : [...rows, { id: `${going.id}:step:0`, role: 'assistant', content: '' }];
      if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages });
      if (!url.includes('/threads/')) return undefined;
      const metadata = {
        '@lostgradient/bureau': { runId: going?.id, sessionId: 'session-1', durable: false },
      };
      const line = (event: object) =>
        new TextEncoder().encode(`data: ${JSON.stringify({ ...event, metadata })}\n\n`);
      const headers = { 'content-type': 'text/event-stream' };
      if (going === undefined) {
        const none = { type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' };
        return new Response(`data: ${JSON.stringify(none)}\n\n`, { headers });
      }
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(line({ type: 'RUN_STARTED', threadId: 'session-1', runId: going.id }));
          controller.enqueue(line({ type: 'MESSAGES_SNAPSHOT', messages }));
          await served.fail.promise;
          going.status = 'failed';
          controller.enqueue(
            line({ type: 'RUN_ERROR', message: 'The model provider dropped the connection.' }),
          );
          controller.close();
        },
      });
      return new Response(body, { headers });
    },
  );
  restore = stub.restore;
  landAt('/chats/session-1');
  const client = createQueryClient();
  const view = render(ChatToasts, {
    props: {
      client,
      page: ChatConversation,
      pageProps: { sessionId: 'session-1', title: 'Refund', agentName: 'assistant' },
    },
  } as never);
  return { served, view: { ...view, client } };
}

const TURNS: [string, readonly Row[]][] = [
  ['before the first words', [QUESTION]],
  ['after part of a reply', [QUESTION, PARTIAL]],
];

describe('the Retry button while the Bureau is asked', () => {
  test.each(TURNS)('keeps the focus when no run was started, %s', async (_label, rows) => {
    const { served, view } = open(rows);
    served.refuses = true;
    const retry = await view.findByRole('button', { name: 'Retry' });
    await waitFor(() => expect(retry.hasAttribute('disabled')).toBe(false));
    retry.focus();
    await fireEvent.click(retry);
    await served.asked.promise;
    /** Every moment the button was gone, off, or without the focus. */
    const lost: string[] = [];
    const observer = new MutationObserver(() => {
      if (document.activeElement !== retry || retry.hasAttribute('disabled')) {
        lost.push(document.activeElement?.tagName ?? 'nothing');
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true });

    served.answer.resolve();

    await view.findByText(CHAT_COPY.stopLine.retryNotStarted);
    await waitFor(() => expect(retry.getAttribute('aria-busy')).not.toBe('true'));
    observer.disconnect();
    expect(lost).toEqual([]);
    expect(retry.isConnected).toBe(true);
    expect(document.activeElement === retry).toBe(true);
  });

  test.each(
    (['every read', 'only the read of its run'] as const).flatMap((drops) =>
      TURNS.map(([label, rows]) => [drops, label, rows] as const),
    ),
  )(
    'keeps the focus and the turn when the Bureau took the Retry and then %s fails, %s',
    async (drops, _label, rows) => {
      const { served, view } = open(rows);
      served.drops = drops;
      const retry = await view.findByRole('button', { name: 'Retry' });
      await waitFor(() => expect(retry.hasAttribute('disabled')).toBe(false));
      retry.focus();
      const lost: string[] = [];
      const observer = new MutationObserver(() => {
        // A browser takes the focus from a button that is disabled; this DOM leaves it there.
        if (retry.hasAttribute('disabled')) lost.push('disabled');
        else if (document.activeElement !== retry) lost.push('focus elsewhere');
        // Nothing is known of the run yet, so nothing says how it ended.
        if (document.body.textContent?.includes(NOTHING_WRITTEN)) lost.push(NOTHING_WRITTEN);
        if (header()?.includes('Done')) lost.push('Done');
      });
      const header = () =>
        view.container.querySelector('[data-testid="chat-header"]')?.textContent ?? undefined;
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      await fireEvent.click(retry);
      served.answer.resolve();

      // The read after the answer, the one it is tried with again, and the page's own reconnect.
      await waitUntil(() => served.dropped >= 3, { message: 'a reconnect to run' });
      await waitFor(() => expect(retry.hasAttribute('disabled')).toBe(false));
      // A press now is the same Retry: it reads the chat again, and sends nothing.
      const read = served.dropped;
      await fireEvent.click(retry);
      await waitUntil(() => served.dropped > read, { message: 'the press to read the chat' });

      observer.disconnect();
      expect(lost).toEqual([]);
      expect(retry.isConnected).toBe(true);
      expect(document.activeElement === retry).toBe(true);

      served.drops = undefined;
      await fireEvent.click(retry);
      await waitFor(() => expect(view.queryAllByRole('button', { name: 'Retry' })).toHaveLength(0));
      expect(served.resumed).toBe(1);
      expect(served.sent).toBe(0);
    },
  );

  test.each(
    (['every read', 'only the read of its run'] as const).flatMap((drops) =>
      TURNS.map(([label, rows]) => [drops, label, rows] as const),
    ),
  )(
    'keeps a follow-up queued when the Bureau took the Retry and then %s fails, %s',
    async (drops, _label, rows) => {
      const { served, view } = open(rows);
      served.drops = drops;
      served.answer.resolve();
      const retry = await view.findByRole('button', { name: 'Retry' });
      await fireEvent.click(retry);
      await waitUntil(() => served.dropped >= 1, { message: 'the run to be out of reach' });
      const setAside: string[] = [];
      const observer = new MutationObserver(() => {
        const drawer = document.querySelector('[data-chat-follow-up-discard]');
        if (drawer !== null) setAside.push(drawer.textContent ?? '');
      });
      observer.observe(document.body, { subtree: true, childList: true });
      const editor = await typeInComposer(view.container, 'And tell the customer.');
      await fireEvent.keyDown(editor, { key: 'Enter' });
      await waitFor(() => expect(document.querySelector('[data-chat-follow-up]')).not.toBeNull());

      // Each press reads the chat: once in vain, and once with the run in reach.
      const before = served.dropped;
      await fireEvent.click(retry);
      await waitUntil(() => served.dropped > before, { message: 'another read to fail' });
      await waitFor(() => expect(retry.hasAttribute('disabled')).toBe(false));
      expect(setAside).toEqual([]);
      served.drops = undefined;
      await fireEvent.click(retry);
      await waitFor(() => expect(view.queryAllByRole('button', { name: 'Retry' })).toHaveLength(0));

      // The run is joined and still going, so the follow-up waits for it.
      await quietFor(50);
      expect(setAside).toEqual([]);
      expect(document.querySelector('[data-chat-follow-up]')).not.toBeNull();
      observer.disconnect();
      expect(served.sent).toBe(0);
    },
  );

  test.each(TURNS)('has the retry icon and is held while offline, %s', async (_label, rows) => {
    const { view } = open(rows);
    const retry = await view.findByRole('button', { name: 'Retry' });

    expect(retry.querySelector('svg')).not.toBeNull();
    // The shell holds every control so marked while the server does not answer.
    expect(retry.hasAttribute('data-changes')).toBe(true);
  });
});

describe('Retry in a chat that was deleted elsewhere', () => {
  const { retryNotStarted } = CHAT_COPY.stopLine;
  /** Presses Retry, and notes each time the page says that the message is still in the chat. */
  async function press({ served, view }: ReturnType<typeof open>) {
    const untrue: string[] = [];
    const observer = new MutationObserver(() => {
      if (document.body.textContent?.includes(retryNotStarted)) untrue.push(retryNotStarted);
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    const retry = await view.findByRole('button', { name: 'Retry' });
    await waitFor(() => expect(retry.hasAttribute('disabled')).toBe(false));
    await fireEvent.click(retry);
    await served.asked.promise;
    return { retry, untrue };
  }
  const deletedState = () => document.querySelector('[data-chat-availability="deleted"]');
  const alerts = () =>
    [...document.querySelectorAll('[data-testid="chat-alerts"]')]
      .map((element) => element.textContent?.trim())
      .join('');

  test.each(TURNS)('says only that it was deleted, before the press, %s', async (_label, rows) => {
    const opened = open(rows);
    await opened.view.findByRole('button', { name: 'Retry' });
    opened.served.notFound = true;
    opened.served.answer.resolve();
    const { untrue } = await press(opened);

    await waitFor(() => expect(deletedState()).not.toBeNull());
    await quietFor(50);
    expect(alerts()).toBe('');
    expect(untrue).toEqual([]);
    expect(opened.served.sent).toBe(0);
  });

  test.each(TURNS)(
    'says only that it was deleted, while Retry asks and the page hears of it, %s',
    async (_label, rows) => {
      const opened = open(rows);
      const { untrue } = await press(opened);
      opened.served.notFound = true;
      await opened.view.client.invalidateQueries({ queryKey: ['contexts'] });
      await waitFor(() => expect(deletedState()).not.toBeNull());
      opened.served.answer.resolve();

      await quietFor(50);
      expect(deletedState()).not.toBeNull();
      expect(alerts()).toBe('');
      expect(untrue).toEqual([]);
      expect(opened.served.sent).toBe(0);
    },
  );

  test.each(TURNS)(
    'says so above the chat when nothing else told the page, %s',
    async (_label, rows) => {
      const opened = open(rows);
      await opened.view.findByRole('button', { name: 'Retry' });
      opened.served.notFound = true;
      opened.served.reads = 'fail';
      opened.served.answer.resolve();
      const { untrue } = await press(opened);

      await waitFor(() => expect(alerts()).toContain(CHAT_COPY.gone.title));
      expect(alerts()).toContain(CHAT_COPY.gone.description);
      expect(untrue).toEqual([]);

      // Once the page hears of it, it says so in the chat's place, and not twice.
      opened.served.reads = 'as Retry';
      await opened.view.client.invalidateQueries({ queryKey: ['contexts'] });
      await waitFor(() => expect(deletedState()).not.toBeNull());
      expect(alerts()).toBe('');
      expect(opened.served.sent).toBe(0);
    },
  );

  test('takes back what an earlier Retry said of the message, once the chat is deleted', async () => {
    const opened = open([QUESTION]);
    opened.served.refuses = true;
    opened.served.answer.resolve();
    await press(opened);
    await opened.view.findByText(retryNotStarted);

    opened.served.notFound = true;
    await opened.view.client.invalidateQueries({ queryKey: ['contexts'] });

    await waitFor(() => expect(deletedState()).not.toBeNull());
    expect(alerts()).toBe('');
  });

  // The Bureau answers the same to a caller who may read the chat and not go on with it.
  test('says that Retry did not start when the chat is still there', async () => {
    const opened = open([QUESTION]);
    opened.served.notFound = true;
    opened.served.reads = 'still there';
    opened.served.answer.resolve();
    await press(opened);

    await opened.view.findByText(retryNotStarted);
    expect(deletedState()).toBeNull();
    expect(alerts()).not.toContain(CHAT_COPY.gone.title);
  });
});

describe('a message another tab sent again first', () => {
  test.each(TURNS)('shows how the chat went on, and no refusal, %s', async (_label, rows) => {
    const { served, view } = open(rows);
    served.wentOn = [
      { ...QUESTION, id: 'u2' },
      { id: 'run-2:step:0', role: 'assistant', content: 'The refund is on its way.' },
    ];
    const seen: string[] = [];
    const observer = new MutationObserver(() => {
      const text = document.body.textContent ?? '';
      for (const words of [WENT_ON, 'Not sent']) if (text.includes(words)) seen.push(words);
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    const retry = await view.findByRole('button', { name: 'Retry' });
    await waitFor(() => expect(retry.hasAttribute('disabled')).toBe(false));
    served.answer.resolve();
    await fireEvent.click(retry);

    await view.findByText('The refund is on its way.');
    await waitFor(() => expect(view.queryAllByRole('button', { name: 'Retry' })).toHaveLength(0));
    observer.disconnect();
    expect(seen).toEqual([]);
    const messages = view.getByRole('log', { name: 'Messages' });
    expect(messages.textContent?.split(QUESTION.content)).toHaveLength(3);
    const alerts = view.queryAllByRole('alert').map((alert) => alert.textContent?.trim());
    expect(alerts.join('')).toBe('');
  });
});

describe('a retry the page watches', () => {
  test.each(TURNS)(
    'that fails says it failed again, once, and offers Retry, %s',
    async (_label, rows) => {
      const { served, view } = open(rows);
      const said: string[] = [];
      const observer = new MutationObserver(() => {
        if (document.body.textContent?.includes(NOTHING_WRITTEN)) said.push(NOTHING_WRITTEN);
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      await fireEvent.click(await view.findByRole('button', { name: 'Retry' }));
      served.answer.resolve();
      await waitUntil(() => served.runs.length === 2, { message: 'the retry to start' });
      await waitFor(() => expect(view.queryAllByRole('button', { name: 'Retry' }).length).toBe(0));
      expect(document.body.textContent).not.toContain('Failed again');

      served.fail.resolve();

      await view.findByRole('button', { name: 'Retry' });
      await view.findByText(/Failed again: The/u);
      observer.disconnect();
      // Joining the run is never called an agent that wrote nothing.
      expect(said).toEqual([]);
      const why = await view.findByRole('link', { name: 'Why it failed' });
      expect(why.getAttribute('href')).toBe('/runs/run-2#failure-explanation');
      const header = view.container.querySelector('[data-testid="chat-header"]');
      expect(header?.textContent).toContain('Failed');
      expect(header?.textContent).not.toContain('Done');
      // The line says why it failed, so no alert says it a second time.
      expect(view.getByTestId('chat-alerts').textContent?.trim()).toBe('');
    },
  );
});

describe('what is announced while a retry goes out', () => {
  test.each(TURNS)(
    'keeps "Failed again" on the line until the next retry is joined, %s',
    async (_label, rows) => {
      const { served, view } = open(rows);
      await fireEvent.click(await view.findByRole('button', { name: 'Retry' }));
      served.answer.resolve();
      await waitUntil(() => served.runs.length === 2, { message: 'the retry to start' });
      served.fail.resolve();
      await view.findByText(/Failed again: The/u);
      const retry = await view.findByRole('button', { name: 'Retry' });
      await waitFor(() => expect(retry.hasAttribute('disabled')).toBe(false));
      served.fail = Promise.withResolvers<void>();
      const without: string[] = [];
      const observer = new MutationObserver(() => {
        const text = document.body.textContent ?? '';
        if (text.includes('dropped the connection') && !text.includes('Failed again: ')) {
          without.push(text);
        }
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });

      await fireEvent.click(retry);

      await waitUntil(() => served.runs.length === 3, { message: 'the second retry to start' });
      await waitFor(() => expect(view.queryAllByRole('button', { name: 'Retry' }).length).toBe(0));
      observer.disconnect();
      expect(without).toHaveLength(0);
    },
  );

  test('says a turn with no answer once, and not again when Try again is pressed', async () => {
    const { served, view } = open(
      [QUESTION, { id: 'run-1:step:0', role: 'assistant', content: '' }],
      { ended: ['completed'] },
    );
    const tryAgain = await view.findByRole('button', { name: 'Try again' });
    expect(document.body.textContent).toContain(NOTHING_WRITTEN);
    let told = 0;
    const observer = new MutationObserver((records) => {
      for (const { addedNodes } of records) {
        for (const node of addedNodes) if (node.textContent?.includes(NOTHING_WRITTEN)) told += 1;
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });

    await fireEvent.click(tryAgain);
    await served.asked.promise;

    observer.disconnect();
    expect(told).toBe(0);
  });
});

describe('the line of a turn Retry sends again', () => {
  for (const [label, rows] of TURNS) {
    test.each([
      ['after a step limit', { finishReason: 'maximum-steps' }],
      ['after a cost limit', { finishReason: 'budget-exceeded' }],
      ['for a Codex agent', { codex: true }],
    ])(`says so %s, ${label}`, async (_cause, options) => {
      const { view } = open(rows, options);

      await view.findByText(/Retry sends your message again\./u);
      expect(document.body.textContent).not.toContain('Retry keeps');
    });
  }

  test('says what Retry keeps when the Bureau goes on with it', async () => {
    const { view } = open([QUESTION, PARTIAL]);

    await view.findByText(/Retry keeps what was written so far\./u);
    expect(document.body.textContent).not.toContain('Retry sends your message again');
  });
});
