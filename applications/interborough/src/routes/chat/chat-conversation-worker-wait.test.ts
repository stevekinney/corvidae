/**
 * A chat whose run waits for its paired Worker (COR-3671): the run's own sentence is under the
 * message it answers while it waits, and nowhere once it doesn't.
 */
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, describe, expect, jest, test } from 'bun:test';

import { replaceTextIn } from '@lostgradient/testing/content-editable';
import { taskFixture } from '~/src/lib/bureau-fixtures.test-support.ts';
import type { TaskView } from '~/src/lib/bureau-tasks.ts';
import { settle, until } from '~/src/lib/fake-timers.test-support.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import {
  AGENT,
  bureau,
  CONTEXT,
  landAt,
  loadedComposer,
  type Call,
} from '~/src/lib/route-component.test-support.ts';
import { WORKER_WAIT_READ_MILLISECONDS } from '~/src/lib/worker-wait.ts';
import ChatConversation from './chat-conversation.svelte';

let restore: (() => void) | undefined;
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  restore?.();
  restore = undefined;
});

const WORKER_NAME = 'W'.repeat(128);
const OFFLINE = `Waiting for ${WORKER_NAME}. Start the Worker on Interborough's computer. Nothing has been sent.`;
const BUSY = `Waiting for ${WORKER_NAME} to finish other work. Nothing has been sent.`;

const run = (extra: Partial<TaskView>): TaskView =>
  taskFixture({ id: 'run-1', contextId: 'session-1', status: 'working', ...extra });

type Served = {
  /** The chat's last run, as the next read of it answers. `undefined` fails the read. */
  task: TaskView | undefined;
  calls: Call[];
  /** Ends the run's stream as the Bureau does for a run that finished. */
  finish: () => void;
};

/** Sends a message to an agent whose run starts and says nothing more until `finish`. */
async function send(agent: Record<string, unknown>, task: TaskView) {
  const served: Served = { task, calls: [], finish: () => {} };
  const line = (event: Record<string, unknown>) =>
    new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
  const stub = bureau(
    {
      'bureau.contexts.get': () => CONTEXT,
      'bureau.reviews.list': () => ({ reviews: [] }),
      'bureau.agents.list': () => ({ agents: [{ ...AGENT, media: null, ...agent }] }),
      'bureau.tasks.list': () => {
        if (served.task === undefined) throw new Error('the run can’t be read');
        return { tasks: [served.task], nextPageToken: null };
      },
    },
    (url, init) => {
      if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages: [] });
      if (url.includes('/threads/')) {
        return new Response(
          line({ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }).slice(),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      }
      if (!url.includes('/agents/')) return undefined;
      const { runId }: { runId: string } = JSON.parse(
        typeof init?.body === 'string' ? init.body : '{}',
      );
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(line({ type: 'RUN_STARTED', threadId: 'session-1', runId }));
            served.finish = () => {
              const outcome = { type: 'success' };
              controller.enqueue(
                line({ type: 'RUN_FINISHED', threadId: 'session-1', runId, outcome }),
              );
              controller.close();
            };
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  );
  restore = stub.restore;
  served.calls = stub.calls;
  landAt('/chats/session-1');
  jest.useFakeTimers();
  const { container } = render(QueryPage, {
    props: {
      page: ChatConversation,
      pageProps: { sessionId: 'session-1', title: 'Plan the week', agentName: 'assistant' },
    },
  } as never);
  await replaceTextIn(await loadedComposer(container), 'Plan my week');
  await fireEvent.keyDown(container.querySelector('.ProseMirror')!, { key: 'Enter' });
  await until(() => expect(container.querySelector('article')).not.toBeNull());
  await settle();
  return { container, served };
}

/** Lets the page read the run again, as it does on its own clock. */
async function nextRead(): Promise<void> {
  jest.advanceTimersByTime(WORKER_WAIT_READ_MILLISECONDS);
  await settle();
}

/** How often the chat's runs were asked for. */
const reads = (served: Served) =>
  served.calls.filter((call) => call.method === 'bureau.tasks.list').length;

/** The line under the message, in place of the dots that say an answer is being written. */
const wait = (container: HTMLElement) => container.querySelector('.chat-typing-status');
const dots = (container: HTMLElement) => container.querySelector('.chat-typing-dot');

describe('a chat whose run waits for its Worker', () => {
  test('AC11: says the run’s own sentence once, under the message being answered, until it stops waiting', async () => {
    const { container, served } = await send(
      { worker: true },
      run({ waiting: { reason: 'worker-offline', message: OFFLINE } }),
    );

    await until(() => expect(wait(container)?.textContent).toBe(OFFLINE));
    const message = container.querySelector('article')!;
    expect(message.textContent).toContain('Plan my week');
    // Under the message, and no part of it: nobody wrote it there.
    expect(message.contains(wait(container))).toBe(false);
    expect(message.compareDocumentPosition(wait(container)!)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(dots(container)).toBeNull();
    expect(container.textContent?.split(OFFLINE)).toHaveLength(2);

    served.task = run({ waiting: { reason: 'worker-busy', message: BUSY } });
    await nextRead();
    await until(() => expect(wait(container)?.textContent).toBe(BUSY));

    // The Worker took the step: nothing says that nothing was sent any more.
    served.task = run({});
    await nextRead();
    await until(() => expect(wait(container)).toBeNull());
    expect(dots(container)).not.toBeNull();
    expect(container.textContent).not.toContain('Nothing has been sent');
  });

  test('a wait that can’t be read again is no longer said', async () => {
    const { container, served } = await send(
      { worker: true },
      run({ waiting: { reason: 'worker-offline', message: OFFLINE } }),
    );
    await until(() => expect(wait(container)).not.toBeNull());

    served.task = undefined;
    await nextRead();

    await until(() => expect(wait(container)).toBeNull());
  });

  test('a run that ended says no wait, and is read no more', async () => {
    const { container, served } = await send(
      { worker: true },
      run({ waiting: { reason: 'worker-offline', message: OFFLINE } }),
    );
    await until(() => expect(wait(container)).not.toBeNull());

    served.finish();

    await until(() => expect(wait(container)).toBeNull());
    await settle();
    const after = reads(served);
    await nextRead();
    await nextRead();
    expect(reads(served)).toBe(after);
  });

  test('a run of an agent on this host’s own models isn’t read for a wait', async () => {
    const { container, served } = await send({}, run({}));
    const before = reads(served);
    await nextRead();
    await nextRead();

    expect(wait(container)).toBeNull();
    expect(reads(served)).toBe(before);
  });
});
