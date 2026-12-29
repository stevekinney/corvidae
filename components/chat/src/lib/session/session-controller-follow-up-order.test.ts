import { describe, expect, test } from 'bun:test';
import {
  createHarness,
  deferred,
  deliveryStatus,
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
  let dropped = false;
  let sequence = 0;
  const events = async function* (): AsyncGenerator<ChatStreamEvent> {
    for (;;) {
      const next = queued.shift();
      if (next !== undefined) yield next;
      else if (dropped) throw new TypeError('drop');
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
    /** The stream breaks without the run saying how it ended. */
    async drop(): Promise<void> {
      dropped = true;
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
    // A send that fails also reports through the session's error hook, which the harness keeps.
    harness.controller.adapter
      .sendRunInput?.('run-input', { role: 'user', content }, [])
      ?.catch(() => undefined);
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

    // The one not taken stays where it was sent until it is taken in turn.
    expect(page.drawn()).toEqual(['start', 'first', 'call', 'again', 'result', 'also', 'second']);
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

  test('once each, when two sent during one tool are taken while the first receipt is owed', async () => {
    const owed = deferred();
    let sends = 0;
    const page = await openRun({
      sendRunInput: async () => {
        sends += 1;
        if (sends === 1) await owed.promise;
      },
    });
    await page.stream.write(...step(0, 'first'), call);
    await page.send('also');
    await page.send('again');
    await page.stream.write(result);
    page.deliver('also');
    // `again` waits behind the first receipt, so it has not moved.
    expect(page.drawn()).toEqual(['start', 'first', 'call', 'again', 'result', 'also']);
    await page.stream.write(...step(1, 'second'));
    owed.resolve();
    await settle();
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

describe('a message sent during a run that does not end well', () => {
  /** A tool is running when `also` is sent, and the next step takes it. */
  async function taken(options: HarnessOptions = {}) {
    const page = await openRun(options);
    // The turn's own promise rejects with what ended it.
    const ended = page.run.catch((error: unknown) => error);
    await page.stream.write(...step(0, 'first'), call);
    await page.send('also');
    await page.stream.write(result);
    page.deliver('also');
    return { ...page, ended };
  }
  // The rollback drops the text of the step that was under way; the message stays after its tool.
  const expected = ['start', 'call', 'result', 'also'];

  test('keeps its place when the stream drops after it was taken, and is not sent again', async () => {
    const page = await taken();
    await page.stream.drop();
    await page.ended;
    await settle();

    expect(page.drawn()).toEqual(expected);
    expect(page.turns).toHaveLength(1);
  });

  test('keeps its place when the run fails after it was taken', async () => {
    const page = await taken();
    await page.stream.write({
      type: 'run.error',
      error: {
        name: 'AgentRunError',
        message: 'Failed',
        kind: 'generate',
        code: 'UNKNOWN',
        retryable: true,
      },
    });
    await page.ended;

    expect(page.drawn()).toEqual(expected);
  });

  test('is not sent as a turn of its own while its dropped run may still take it', async () => {
    const page = await openRun();
    const ended = page.run.catch((error: unknown) => error);
    await page.send('also');
    await page.stream.drop();
    await ended;
    await settle();

    expect(page.turns).toHaveLength(1);
    expect(deliveryStatus(page.conversation(), 'also')).toBe('sending');
  });

  test('reads as sent when the run took it and its receipt was lost', async () => {
    const owed = deferred();
    const page = await openRun({
      sendRunInput: async () => {
        await owed.promise;
        throw new TypeError('lost');
      },
    });
    await page.stream.write(...step(0, 'first'), call);
    await page.send('also');
    owed.resolve();
    await settle();
    expect(deliveryStatus(page.conversation(), 'also')).toBe('failed');
    await page.stream.write(result);
    page.deliver('also');

    expect(deliveryStatus(page.conversation(), 'also')).toBeUndefined();
    expect(page.drawn()).toEqual(['start', 'first', ...expected.slice(1)]);
  });

  test('moves once when the delivery is announced again before its receipt', async () => {
    const owed = deferred();
    const page = await openRun({ sendRunInput: () => owed.promise });
    await page.stream.write(...step(0, 'first'));
    await page.send('also');
    page.deliver('also');
    await page.stream.write(call, result);
    const before = page.drawn();
    page.deliver('also');

    expect(page.drawn()).toEqual(before);
    owed.resolve();
    await page.end();
  });

  test('stays put when a delivery names nothing this page holds', async () => {
    const page = await openRun();
    await page.stream.write(...step(0, 'first'));
    await page.send('also');
    await page.stream.write(...step(1).slice(0, 1));
    const before = page.drawn();
    page.controller.markFollowUpsDelivered(['from-another-window']);

    expect(page.drawn()).toEqual(before);
    await page.end();
  });

  test('goes last, ahead of its reply, when it is retried as a turn of its own', async () => {
    let attempts = 0;
    const page = await openRun({
      sendRunInput: async () => {
        attempts += 1;
        throw new TypeError('offline');
      },
    });
    await page.stream.write(...step(0, 'first'));
    await page.send('also');
    await page.stream.write(...step(1, 'second'));
    await page.end();
    expect(page.drawn()).toEqual(['start', 'first', 'also', 'second']);
    await page.controller.adapter.retryMessage?.(page.rowNamed('also')!.id);
    await settle();

    expect(attempts).toBe(1);
    expect(page.drawn()).toEqual(['start', 'first', 'second', 'also', 'reply']);
  });

  test('keeps the rows the run drew after it below it when the run fails', async () => {
    const page = await taken();
    await page.stream.write(...step(1), { ...call, id: 'next' }, { ...result, callId: 'next' });
    await page.stream.write({
      type: 'run.error',
      error: {
        name: 'AgentRunError',
        message: 'Failed',
        kind: 'generate',
        code: 'UNKNOWN',
        retryable: true,
      },
    });
    await page.ended;

    expect(page.drawn().slice(-3)).toEqual(['also', 'call', 'result']);
  });
});
