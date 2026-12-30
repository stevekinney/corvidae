/**
 * A message that did not go out, and one that has to wait for the run (COR-3678): what the page
 * says of each, and what Retry and Remove do.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { cleanup, fireEvent } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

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
