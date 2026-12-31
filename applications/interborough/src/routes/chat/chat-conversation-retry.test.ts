/**
 * What the chat page shows around Retry on a turn whose run failed (COR-3702): the button keeps its
 * place and the focus while the Bureau is asked, a retry the page watches fail is offered again and
 * says so, the line says where Retry sends the message again, and a retry being joined is never
 * called an agent that wrote nothing. What Retry asks of the Bureau is in
 * `chat-session-answer-again.svelte.test.ts`.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import { readyAgent, StubFault } from '~/src/lib/bureau-stub.test-support.ts';
import { AGENT, bureau, CONTEXT, landAt } from '~/src/lib/route-component.test-support.ts';
import ChatToasts from '~/src/lib/toast-page.test-harness.svelte';
import ChatConversation from './chat-conversation.svelte';

const QUESTION = { id: 'u1', role: 'user', content: 'Please refund order 4471.' };
const PARTIAL = { id: 'run-1:step:0', role: 'assistant', content: 'Order 4471 is' };
type Row = { readonly id: string; readonly role: string; readonly content: string };

const NOTHING_WRITTEN = 'The agent finished without writing an answer';

let restore: (() => void) | undefined;
afterEach(() => {
  cleanup();
  restore?.();
  restore = undefined;
});

/** A chat whose last run failed. The run a Retry starts is joined, and goes until `fail` settles. */
function open(
  rows: readonly Row[],
  options: { readonly finishReason?: string; readonly codex?: boolean } = {},
) {
  const served = {
    refuses: false,
    asked: Promise.withResolvers<void>(),
    answer: Promise.withResolvers<void>(),
    fail: Promise.withResolvers<void>(),
    runs: [{ id: 'run-1', status: 'failed' }],
  };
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
      'bureau.contexts.get': () => CONTEXT,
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
        served.asked.resolve();
        await served.answer.promise;
        if (served.refuses) {
          throw new StubFault('Unavailable', 503, 'not now', { reason: 'shutting-down' });
        }
        served.runs.push({ id: 'run-2', status: 'running' });
        return { contextId: 'session-1', runId: 'run-2', resumedRunId: 'run-1' };
      },
    } as never,
    (url) => {
      if (url.includes('/runs/')) return new Response(null, { status: 404 });
      const going = served.runs.find((run) => run.status === 'running');
      // The run the Retry started has begun its reply and written nothing yet.
      const messages =
        going === undefined
          ? rows
          : [...rows, { id: 'run-2:step:0', role: 'assistant', content: '' }];
      if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages });
      if (!url.includes('/threads/')) return undefined;
      const metadata = {
        '@lostgradient/bureau': { runId: 'run-2', sessionId: 'session-1', durable: false },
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
          controller.enqueue(line({ type: 'RUN_STARTED', threadId: 'session-1', runId: 'run-2' }));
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
  const view = render(ChatToasts, {
    props: {
      page: ChatConversation,
      pageProps: { sessionId: 'session-1', title: 'Refund', agentName: 'assistant' },
    },
  } as never);
  return { served, view };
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

  test.each(TURNS)('has the retry icon and is held while offline, %s', async (_label, rows) => {
    const { view } = open(rows);
    const retry = await view.findByRole('button', { name: 'Retry' });

    expect(retry.querySelector('svg')).not.toBeNull();
    // The shell holds every control so marked while the server does not answer.
    expect(retry.hasAttribute('data-changes')).toBe(true);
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
