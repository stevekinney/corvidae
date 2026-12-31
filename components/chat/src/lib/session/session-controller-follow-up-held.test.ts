import { describe, expect, test } from 'bun:test';
import { appendAssistantMessage } from '../components/chat/builders.ts';
import {
  createHarness,
  deferred,
  deliveryStatus,
  eventsOf,
  isFollowUp,
  settle,
} from './session-controller-run-input-test-support.ts';

/**
 * Rows the host is not ready to send, and rows of turns stopped before the host heard of them
 * (COR-3678).
 */

const WORDS = 'Then look up order 4476.';

function heldHarness() {
  const harness = createHarness({ retractRunInput: async () => 'retracted' });
  const status = () => deliveryStatus(harness.conversation(), WORDS);
  const rows = () =>
    Object.values(harness.conversation().messages).filter((message) => message.content === WORDS)
      .length;
  return { harness, status, rows };
}

describe('a message held until the host is ready', () => {
  test('is on the page as being sent, and nothing is sent', () => {
    const { harness, status } = heldHarness();

    const id = harness.controller.holdMessage({ role: 'user', content: WORDS }, [])!;

    expect(status()).toBe('sending');
    expect(harness.controller.isHeld(id)).toBe(true);
    expect(harness.turns).toHaveLength(0);
  });

  test('goes out as a turn of its own, drawn once', async () => {
    const { harness, rows } = heldHarness();
    const id = harness.controller.holdMessage({ role: 'user', content: WORDS }, [])!;

    const sent = harness.controller.sendHeld(id);
    await settle();

    expect(harness.turns).toHaveLength(1);
    expect(rows()).toBe(1);
    expect(harness.controller.isHeld(id)).toBe(false);
    expect(isFollowUp(harness.conversation(), WORDS)).toBe(false);
    harness.releaseRun();
    await sent;
  });

  test('goes to a turn of the person’s that began meanwhile, as input to it', async () => {
    const { harness, rows } = heldHarness();
    const id = harness.controller.holdMessage({ role: 'user', content: WORDS }, [])!;
    const run = harness.startRun();
    await settle();

    await harness.controller.sendHeld(id);

    expect(harness.calls.map((call) => call.options.messageId)).toEqual([id]);
    expect(harness.turns).toHaveLength(1);
    expect(rows()).toBe(1);
    harness.releaseRun();
    await run;
  });

  test('stays held while a hidden turn streams, and goes out once it has ended', async () => {
    const { harness, status, rows } = heldHarness();
    const id = harness.controller.holdMessage({ role: 'user', content: WORDS }, [])!;
    const hidden = harness.controller.sendHiddenMessage();
    await settle();

    const refused = await harness.controller.sendHeld(id).catch((error: unknown) => error);

    expect(String(refused)).toContain('already running');

    expect(harness.controller.isHeld(id)).toBe(true);
    expect(status()).toBe('sending');
    expect(harness.turns).toHaveLength(1);
    expect(harness.calls).toHaveLength(0);

    harness.releaseRun();
    await hidden;
    await harness.controller.sendHeld(id);

    expect(harness.turns).toHaveLength(2);
    expect(rows()).toBe(1);
    expect(harness.controller.isHeld(id)).toBe(false);
    expect(status()).toBeUndefined();
  });

  test('can still be removed after a turn refused it', async () => {
    const { harness, rows } = heldHarness();
    const id = harness.controller.holdMessage({ role: 'user', content: WORDS }, [])!;
    const hidden = harness.controller.sendHiddenMessage();
    await settle();
    await harness.controller.sendHeld(id).catch(() => undefined);

    await harness.controller.adapter.removeRunInput!(id);

    expect(rows()).toBe(0);
    harness.releaseRun();
    await hidden;
  });

  test('is not sent once removed', async () => {
    const { harness, rows } = heldHarness();
    const id = harness.controller.holdMessage({ role: 'user', content: WORDS }, [])!;

    await harness.controller.adapter.removeRunInput!(id);
    await harness.controller.sendHeld(id);

    expect(rows()).toBe(0);
    expect(harness.turns).toHaveLength(0);
  });

  test('reads as not sent once failed, with Retry sending it', async () => {
    const { harness, status } = heldHarness();
    const id = harness.controller.holdMessage({ role: 'user', content: WORDS }, [])!;

    harness.controller.failHeld(id);
    expect(status()).toBe('failed');

    const retried = harness.controller.adapter.retryMessage!(id);
    await settle();
    expect(harness.turns).toHaveLength(1);
    harness.releaseRun();
    await retried;
  });

  test('leaves no row once released', () => {
    const { harness, rows } = heldHarness();
    const id = harness.controller.holdMessage({ role: 'user', content: WORDS }, [])!;

    harness.controller.releaseHeld(id);

    expect(rows()).toBe(0);
  });
});

describe('a turn of its own that did not go out', () => {
  async function failedTurn(answer: 'retracted' | 'delivered') {
    const harness = createHarness({
      retractRunInput: async () => answer,
      turns: [
        () => {
          throw new TypeError('offline');
        },
      ],
    });
    await harness.controller.adapter
      .sendMessage({ role: 'user', content: WORDS }, [])
      .catch(() => undefined);
    const id = harness
      .conversation()
      .ids.find((candidate) => harness.conversation().messages[candidate]?.content === WORDS)!;
    expect(deliveryStatus(harness.conversation(), WORDS)).toBe('failed');
    await harness.controller.adapter.removeRunInput!(id);
    return harness;
  }

  test('is removed', async () => {
    const harness = await failedTurn('retracted');

    expect(harness.rowNamed(WORDS)).toBeUndefined();
  });

  test('stays, as sent, when the host says it has it', async () => {
    const harness = await failedTurn('delivered');

    expect(harness.rowNamed(WORDS)).toBeDefined();
    expect(deliveryStatus(harness.conversation(), WORDS)).toBeUndefined();
  });
});

describe('a removal that is still being asked', () => {
  test('is refused once a request has taken the message along', async () => {
    let answer!: (taken: 'retracted') => void;
    const harness = createHarness({
      retractRunInput: () => new Promise<'retracted'>((resolve) => void (answer = resolve)),
      turns: [
        () => {
          throw new TypeError('offline');
        },
      ],
    });
    await harness.controller.adapter
      .sendMessage({ role: 'user', content: WORDS }, [])
      .catch(() => undefined);
    const id = harness
      .conversation()
      .ids.find((candidate) => harness.conversation().messages[candidate]?.content === WORDS)!;

    const removal = Promise.resolve(harness.controller.adapter.removeRunInput!(id)).catch(
      (error: unknown) => String(error),
    );
    harness.controller.markCarried([id]);
    answer('retracted');

    expect(await removal).toContain('This follow-up is being sent');
    expect(harness.rowNamed(WORDS)).toBeDefined();
  });
});

describe('a turn whose request was never answered', () => {
  test('leaves a waiting message as not sent, and sends nothing unasked', async () => {
    const release = deferred();
    const harness = createHarness({
      retractRunInput: async () => 'retracted',
      turns: [
        (request) => {
          harness.controller.markCarried([request.conversation.ids.at(-1)!]);
          return (async function* (): AsyncGenerator<never> {
            await release.promise;
            throw new TypeError('offline');
          })();
        },
      ],
    });
    const turn = harness.startRun().catch(() => undefined);
    await settle();
    await harness.controller.adapter.sendRunInput!(
      harness.conversation().id,
      { role: 'user', content: WORDS },
      [],
    );

    release.resolve();
    await turn;
    await settle();

    expect(deliveryStatus(harness.conversation(), WORDS)).toBe('failed');
    expect(harness.turns).toHaveLength(1);
  });
});

describe('a conversation written from before a removal', () => {
  test('does not bring the message back', async () => {
    const harness = createHarness({
      retractRunInput: async () => 'retracted',
      turns: [
        () => {
          throw new TypeError('offline');
        },
      ],
    });
    await harness.controller.adapter
      .sendMessage({ role: 'user', content: WORDS }, [])
      .catch(() => undefined);
    const before = harness.conversation();
    const id = before.ids.find((candidate) => before.messages[candidate]?.content === WORDS)!;
    await harness.controller.adapter.removeRunInput!(id);

    const token = harness.controller.captureHistoryToken();
    expect(harness.controller.adoptHistory(before, token)).toBe(true);

    expect(harness.rowNamed(WORDS)).toBeUndefined();
  });
});

describe('Retry on an earlier message that never went out', () => {
  const offline = () => {
    throw new TypeError('offline');
  };
  const contents = (harness: ReturnType<typeof createHarness>) =>
    harness
      .rows()
      .filter((row) => !row.hidden)
      .map((row) => row.content);

  test('sends the first of two, and moves it to where the thread gets it', async () => {
    const harness = createHarness({ turns: [offline, offline] });
    for (const words of ['one', 'two'])
      await harness.controller.adapter
        .sendMessage({ role: 'user', content: words }, [])
        .catch(() => undefined);
    const first = harness.rowNamed('one')!.id;

    await harness.controller.adapter.retryMessage!(first);

    expect(harness.turns).toHaveLength(3);
    expect(deliveryStatus(harness.conversation(), 'one')).toBeUndefined();
    expect(contents(harness)).toEqual(['two', 'one', 'reply']);
  });

  test('moves past a reply the host read in before the refusal landed', async () => {
    const harness = createHarness({ turns: [offline] });
    await harness.controller.adapter
      .sendMessage({ role: 'user', content: 'next' }, [])
      .catch(() => undefined);
    // The run the page rejoins brings its own reply, which this turn did not write.
    harness.setConversation(appendAssistantMessage(harness.conversation(), 'First.'));

    await harness.controller.adapter.retryMessage!(harness.rowNamed('next')!.id);

    expect(contents(harness)).toEqual(['First.', 'next', 'reply']);
  });

  test('stands after a reply that arrived while it was unsent', async () => {
    const harness = createHarness({
      turns: [offline, () => eventsOf([{ type: 'text', text: 'First.' }])],
    });
    await harness.controller.adapter
      .sendMessage({ role: 'user', content: 'next' }, [])
      .catch(() => undefined);
    await harness.controller.sendHiddenMessage();
    const id = harness.rowNamed('next')!.id;

    await harness.controller.adapter.retryMessage!(id);

    expect(contents(harness)).toEqual(['First.', 'next', 'reply']);
  });
});

describe('a turn stopped before the host heard of it', () => {
  async function stopped() {
    const page = heldHarness();
    const run = page.harness.controller.adapter.sendMessage({ role: 'user', content: WORDS }, []);
    await settle();
    const id = page.harness
      .conversation()
      .ids.find((candidate) => page.harness.conversation().messages[candidate]?.content === WORDS)!;
    page.harness.controller.markUnsent(id);
    await page.harness.controller.stop();
    await run.catch(() => undefined);
    return { ...page, id };
  }

  test('reads as not sent, once, with Retry and Remove', async () => {
    const { harness, status, rows, id } = await stopped();

    expect(status()).toBe('failed');
    expect(isFollowUp(harness.conversation(), WORDS)).toBe(true);
    await harness.controller.adapter.removeRunInput!(id);
    expect(rows()).toBe(0);
  });

  test('reads as sent when the host took it after all', async () => {
    const { harness, status, rows, id } = await stopped();

    harness.controller.markSent(id);

    expect(status()).toBeUndefined();
    expect(rows()).toBe(1);
  });
});
