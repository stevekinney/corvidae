import { describe, expect, test } from 'bun:test';
import {
  createHarness,
  deferred,
  settle,
  type HarnessOptions,
} from './session-controller-run-input-test-support.ts';
import type { ChatStreamEvent } from './stream-event-codec.ts';

/** A frame as the test writes it, before the stream numbers it. */
type Frame = ChatStreamEvent extends infer Event
  ? Event extends ChatStreamEvent
    ? Omit<Event, 'wireVersion' | 'sequence'>
    : never
  : never;

/** A turn's stream the test writes to frame by frame, as a run does. */
function liveStream() {
  const queued: ChatStreamEvent[] = [];
  let wake = deferred();
  let closed = false;
  let sequence = 0;
  const events = async function* (): AsyncGenerator<ChatStreamEvent> {
    for (;;) {
      const next = queued.shift();
      if (next !== undefined) yield next;
      else if (closed) return;
      else await wake.promise;
    }
  };
  const signal = () => {
    wake.resolve();
    wake = deferred();
  };
  return {
    events,
    async write(...frames: Frame[]): Promise<void> {
      // Step frames are part of the versioned envelope, which numbers every frame.
      queued.push(
        ...frames.map(
          (frame) =>
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the envelope is what a frame lacks
            ({ ...frame, wireVersion: 2, sequence: sequence++ }) as ChatStreamEvent,
        ),
      );
      signal();
      await settle();
    },
    async close(): Promise<void> {
      closed = true;
      signal();
      await settle();
    },
  };
}

const step = (index: number, text?: string): Frame[] => [
  { type: 'assistant.step.started', step: index, messageId: `reply-${index}` },
  ...(text === undefined
    ? []
    : ([
        { type: 'text', text },
        { type: 'assistant.step.completed', step: index, messageId: `reply-${index}` },
      ] satisfies Frame[])),
];
const call: Frame = { type: 'tool_call', id: 'call', name: 'read', arguments: {} };
const result: Frame = {
  type: 'tool_result',
  callId: 'call',
  outcome: 'success',
  content: 'read',
};

async function openRun(options: HarnessOptions = {}) {
  const stream = liveStream();
  const harness = createHarness({
    // A Bureau holds an accepted follow-up until the run takes it, and can take it back.
    retractRunInput: async () => 'retracted',
    turns: [() => stream.events()],
    ...options,
  });
  const run = harness.startRun();
  await settle();
  /** Every row as one word, in the order the transcript draws them. */
  const drawn = () =>
    harness.rows().map((row) => {
      if (row.toolCall) return 'call';
      if (row.toolResult) return 'result';
      return typeof row.content === 'string' ? row.content : '';
    });
  const send = async (content: string) => {
    void harness.controller.adapter.sendRunInput?.('run-input', { role: 'user', content }, []);
    await settle();
  };
  /** The Bureau's word that the run's step took these follow-ups. */
  const deliver = (...contents: string[]) =>
    harness.controller.markFollowUpsDelivered(
      contents.map((content) => harness.rowNamed(content)!.id),
    );
  const end = async () => {
    // A versioned stream ends with a terminal frame; this one carries no history.
    await stream.write({ type: 'run.aborted' });
    await stream.close();
    await run;
    await settle();
  };
  return { ...harness, stream, run, drawn, send, deliver, end };
}

describe('where a message sent during a reply stands', () => {
  test('after the reply it arrived during, when that reply had not drawn yet', async () => {
    const page = await openRun();
    await page.send('also');
    await page.stream.write(...step(0, 'first'));
    await page.stream.write(...step(1).slice(0, 1));
    page.deliver('also');
    await page.stream.write({ type: 'text', text: 'second' });

    expect(page.drawn()).toEqual(['start', 'first', 'also', 'second']);
    await page.end();
    expect(page.drawn()).toEqual(['start', 'first', 'also', 'second']);
  });

  test('after the result of the tool that was running when it was sent', async () => {
    const page = await openRun();
    await page.stream.write(...step(0, 'first'), call);
    await page.send('also');
    await page.stream.write(result);
    page.deliver('also');
    await page.stream.write(...step(1, 'second'));

    expect(page.drawn()).toEqual(['start', 'first', 'call', 'result', 'also', 'second']);
    await page.end();
    expect(page.drawn()).toEqual(['start', 'first', 'call', 'result', 'also', 'second']);
  });

  test('before the answer, when the reply it arrived during only called a tool', async () => {
    const page = await openRun();
    await page.stream.write(call);
    await page.send('also');
    await page.stream.write(result);
    page.deliver('also');
    // The first step said nothing, so the answer is the first step the stream numbers.
    await page.stream.write(...step(0, 'second'));

    expect(page.drawn()).toEqual(['start', 'call', 'result', 'also', 'second']);
    await page.end();
    expect(page.drawn()).toEqual(['start', 'call', 'result', 'also', 'second']);
  });

  test('after the reply that was being written when it was sent, one step before delivery', async () => {
    const page = await openRun();
    await page.stream.write(...step(0, 'first'));
    // The second step is being generated, so nothing of it is drawn yet; this message missed it.
    await page.send('also');
    await page.stream.write(...step(1, 'second'));
    await page.stream.write(...step(2).slice(0, 1));
    page.deliver('also');
    await page.stream.write({ type: 'text', text: 'third' });

    expect(page.drawn()).toEqual(['start', 'first', 'second', 'also', 'third']);
  });

  test('before the answer when the send receipt comes after the delivery event', async () => {
    const receipt = deferred();
    const page = await openRun({ sendRunInput: () => receipt.promise });
    await page.stream.write(...step(0, 'first'), call);
    await page.send('also');
    await page.stream.write(result);
    page.deliver('also');
    await page.stream.write(...step(1, 'second'));
    const atFirstDraw = page.drawn();
    receipt.resolve();
    await settle();

    expect(atFirstDraw).toEqual(['start', 'first', 'call', 'result', 'also', 'second']);
    expect(page.drawn()).toEqual(atFirstDraw);
  });

  test.each(['between the delivery event and the answer', 'after the answer'])(
    'the same when the send receipt comes %s',
    async (when) => {
      const receipt = deferred();
      const page = await openRun({ sendRunInput: () => receipt.promise });
      await page.stream.write(...step(0, 'first'), call);
      await page.send('also');
      await page.stream.write(result);
      page.deliver('also');
      if (when.startsWith('between')) {
        receipt.resolve();
        await settle();
      }
      await page.stream.write(...step(1, 'second'));
      receipt.resolve();
      await settle();

      expect(page.drawn()).toEqual(['start', 'first', 'call', 'result', 'also', 'second']);
    },
  );

  test('where the final history puts it when the send receipt comes after the run ended', async () => {
    const receipt = deferred();
    const page = await openRun({ sendRunInput: () => receipt.promise });
    await page.stream.write(...step(0, 'first'), call);
    await page.send('also');
    await page.stream.write(result);
    page.deliver('also');
    await page.stream.write(...step(1, 'second'));
    await page.end();
    receipt.resolve();
    await settle();

    expect(page.drawn()).toEqual(['start', 'first', 'call', 'result', 'also', 'second']);
  });

  test('in the order sent, for two messages one step took', async () => {
    const page = await openRun();
    await page.stream.write(...step(0, 'first'), call);
    await page.send('also');
    await page.send('again');
    await page.stream.write(result);
    page.deliver('also', 'again');
    await page.stream.write(...step(1, 'second'));

    expect(page.drawn()).toEqual(['start', 'first', 'call', 'result', 'also', 'again', 'second']);
  });

  test('each before its own answer, for two messages two steps took', async () => {
    const page = await openRun();
    await page.stream.write(...step(0, 'first'), call);
    await page.send('also');
    await page.stream.write(result);
    page.deliver('also');
    await page.send('again');
    await page.stream.write(...step(1, 'second'));
    await page.stream.write(...step(2).slice(0, 1));
    page.deliver('again');
    await page.stream.write({ type: 'text', text: 'third' });

    expect(page.drawn()).toEqual([
      'start',
      'first',
      'call',
      'result',
      'also',
      'second',
      'again',
      'third',
    ]);
  });

  test('ahead of a message the step did not take, which moves once when one does', async () => {
    const page = await openRun();
    await page.stream.write(...step(0, 'first'), call);
    await page.send('also');
    await page.send('again');
    await page.stream.write(result);
    page.deliver('also');
    await page.stream.write(...step(1, 'second'));

    expect(page.drawn()).toEqual(['start', 'first', 'call', 'result', 'also', 'again', 'second']);
    await page.stream.write(...step(2).slice(0, 1));
    page.deliver('again');
    await page.stream.write({ type: 'text', text: 'third' });
    expect(page.drawn()).toEqual([
      'start',
      'first',
      'call',
      'result',
      'also',
      'second',
      'again',
      'third',
    ]);
  });

  test('where it was, when the delivery is announced after the answer began', async () => {
    const page = await openRun();
    await page.stream.write(...step(0, 'first'), call);
    await page.send('also');
    await page.stream.write(result, ...step(1).slice(0, 1), { type: 'text', text: 'second' });
    const before = page.drawn();
    page.deliver('also');

    expect(page.drawn()).toEqual(before);
  });

  test('does not move again when the delivery is announced again', async () => {
    const page = await openRun();
    await page.stream.write(...step(0, 'first'), call);
    await page.send('also');
    await page.stream.write(result);
    page.deliver('also');
    await page.stream.write(...step(1, 'second'));
    page.deliver('also');

    expect(page.drawn()).toEqual(['start', 'first', 'call', 'result', 'also', 'second']);
  });
});
