/**
 * A message that did not go out, and one that has to wait for the run (COR-3678): what the page
 * says of each, and what Retry and Remove do.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { cleanup, fireEvent } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import { typeInComposer } from '~/src/lib/route-component.test-support.ts';
import { mount, restoreBureau, serve, TURNS } from './chat-more-menu.test-support.ts';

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
function liveRun() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start: (opened) => {
      controller = opened;
    },
  });
  const write = (...events: unknown[]) => {
    for (const event of events) controller.enqueue(new TextEncoder().encode(frame(event)));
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
    const { view } = await send(lost, () => (kept ? [{ id, role: 'user', content: WORDS }] : []));
    await openNotSent(view);
    id = [...document.querySelectorAll('article[data-message-id]')]
      .find((row) => row.textContent?.includes(WORDS))!
      .getAttribute('data-message-id')!;
    kept = true;

    await fireEvent.click(view.getByRole('button', { name: 'Remove' }));

    await view.findByText('Already sent');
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

    await waitUntil(() => reads.length === 2, { message: 'the run is joined again' });
    await view.findByRole('button', { name: /stop/i });
    expect(served.runs).toHaveLength(0);
    expect(page()).toContain('Up next');

    reads[1]!.finish();
    await waitUntil(() => served.runs.length === 1, { message: 'the message goes out' });
    await waitUntil(() => !page().includes('Up next'), { message: 'the queue is empty' });
    expect(served.runs).toHaveLength(1);
    expect(page()).not.toContain('Not sent');
  });
});
