/**
 * AC2: a pending approval returns only to its original turn on reconnect, and cancellation, a
 * child's exit and duplicate delivery produce one terminal outcome and release the runtime exactly
 * once. Every case runs one of the two existing runners over the fake daemon, parks it at a barrier
 * the test opens, and counts what the daemon saw.
 */
import { CodexStartError } from '@lostgradient/codex-app-server';
import { exampleAdmissionSnapshot } from '@lostgradient/model-connections/testing';
import type { ExternalTurnInput } from '@lostgradient/operative';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { awakeTurns, quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import {
  KEY_SENTINEL,
  SENTINEL,
  collectTurn,
  errorOf,
  gate,
  hostFixture,
  type Gate,
  type TurnOutcome,
} from './bound-codex.test-support.ts';
import type { CodexRefusalReason } from './codex-connection-binding.ts';
import { CodexConnectionRefusedError } from './errors.ts';
import { fakeItems } from './fake-codex-daemon.test-support.ts';

let host = hostFixture();
afterEach(() => host.daemon.dispose());
const fresh = () => {
  host.daemon.dispose();
  host = hostFixture();
  return host;
};

type Runner = ReturnType<typeof host.session>;

const turn = (runner: Runner, overrides: Parameters<typeof host.turnInput>[0] = {}) =>
  collectTurn(runner.runTurn(host.turnInput(overrides)));

/** What the runner saves to rejoin a turn, as the checkpoint of an approval it was waiting on. */
const recovery = (daemonTurn: { threadId: string; id: string }, directory = '/work/app') => ({
  threadId: daemonTurn.threadId,
  activeTurnId: daemonTurn.id,
  directory,
  model: 'model-1',
  files: [],
});

const resume = (
  runner: Runner,
  saved: ReturnType<typeof recovery>,
  overrides: Parameters<typeof host.turnInput>[0] = {},
) =>
  collectTurn(
    (runner.resumeTurn as NonNullable<Runner['resumeTurn']>)(host.turnInput(overrides), saved),
  );

const started = (count = 1) =>
  waitUntil(() => host.daemon.counters.startTurns === count, { message: `turn ${count} started` });

const asked = (count: number) =>
  waitUntil(() => host.reviews.length === count, { message: `${count} review(s) asked` });

const ask = (daemonTurn: { threadId: string; id: string }, requestId = 7) =>
  host.daemon.askCommand(
    { threadId: daemonTurn.threadId, turnId: daemonTurn.id, command: 'bun test' },
    requestId,
  );

/** Nothing the host connected may remain open, and nothing may be closed twice. */
function expectReleased(): void {
  expect(host.daemon.clients.length).toBe(host.daemon.connects.length);
  for (const client of host.daemon.clients) {
    expect(client.ended).toBe(true);
    expect(client.closes).toBeLessThanOrEqual(1);
  }
  expect(host.daemon.lifecycle.liveConnections).toBe(0);
}

function expectRefused(outcome: TurnOutcome, reason: CodexRefusalReason): void {
  expect(outcome.error).toBeInstanceOf(CodexConnectionRefusedError);
  expect((outcome.error as CodexConnectionRefusedError).reason).toBe(reason);
}

describe('AC2: an approval returns only to the turn that asked it', () => {
  it('answers the turn it names and declines another turn, another thread, and a finished turn', async () => {
    fresh();
    const running = turn(host.session());
    await started();
    const live = host.daemon.latest!;
    host.review.gate = gate();
    const right = ask(live);
    await asked(1);
    expect(
      await host.daemon.askCommand({ threadId: live.threadId, turnId: 'turn-elsewhere' }, 8),
    ).toBe('decline');
    expect(await host.daemon.askCommand({ threadId: 'thread-elsewhere', turnId: live.id }, 9)).toBe(
      'decline',
    );
    expect(host.reviews.length).toBe(1);
    host.review.gate.resolve();
    expect(await right).toBe('accept');
    live.complete('completed');
    expect(await errorOf(running)).toBeUndefined();
    // Once the turn is over its route is gone: the same ids ask nobody.
    expect(await ask(live, 10)).toBe('decline');
    expect(host.reviews.length).toBe(1);
    expect(JSON.stringify(host.reviews)).not.toContain(SENTINEL);
    expect(JSON.stringify(host.reviews)).not.toContain(KEY_SENTINEL);
  });

  it('asks a delegated child once and answers it only on its own turn', async () => {
    fresh();
    const child = host.delegation();
    const running = child.call({ task: 'fix it', directory: 'app' });
    await started();
    const live = host.daemon.latest!;
    const answer = ask(live);
    await child.approvals.requestAt(0);
    child.approvals.answer(0, 'approve');
    expect(await answer).toBe('accept');
    expect(
      await host.daemon.askCommand({ threadId: live.threadId, turnId: 'turn-elsewhere' }, 8),
    ).toBe('decline');
    expect(child.approvals.requests.length).toBe(1);
    live.complete('completed');
    await running;
    expectReleased();
  });

  it('declines an approval a person answered after the connection was replaced, and stops the turn', async () => {
    fresh();
    const running = turn(host.session());
    await started();
    const live = host.daemon.latest!;
    host.review.gate = gate();
    const answer = ask(live);
    await asked(1);
    host.replace();
    host.review.gate.resolve();
    expect(await answer).toBe('decline');
    expectRefused(await running, 'stale-revision');
    expect(host.daemon.counters.interrupts).toBe(1);
    expect(host.credentials.reads.includes('vault/key')).toBe(false);
    expectReleased();
  });

  it('declines an approval a person answered after the epoch moved, and never delivers it', async () => {
    fresh();
    const running = turn(host.session());
    await started();
    const live = host.daemon.latest!;
    host.review.gate = gate();
    const answer = ask(live);
    await asked(1);
    host.epoch.current = 2;
    host.review.gate.resolve();
    expect(await answer).toBe('decline');
    expectRefused(await running, 'epoch-changed');
    expect(host.daemon.counters.interrupts).toBe(1);
    expectReleased();
  });

  it('delivers a denial without asking the host again', async () => {
    fresh();
    host.review.answer = 'deny';
    const running = turn(host.session());
    await started();
    const live = host.daemon.latest!;
    const reads = host.credentials.reads.length;
    expect(await ask(live)).toBe('decline');
    expect(host.credentials.reads.length).toBe(reads);
    live.complete('completed');
    expect(await errorOf(running)).toBeUndefined();
  });
});

describe('AC2: a pending approval and its turn survive a lost client', () => {
  it('shares one answer between the first ask and the ask repeated after the reattach, on the original turn', async () => {
    fresh();
    const runner = host.session(host.starts());
    const first = turn(runner);
    await started();
    const live = host.daemon.latest!;
    host.review.gate = gate();
    const original = ask(live);
    await asked(1);
    host.daemon.clients[0]?.drop();
    expect(await errorOf(first)).toBeDefined();
    const second = resume(runner, recovery(live));
    await waitUntil(() => host.daemon.counters.resumes === 1, { message: 'the turn rejoined' });
    // The daemon asks the same request again on the new client: it is not asked of the person twice.
    const again = ask(live);
    expect(host.reviews.length).toBe(1);
    // A turn that is not the original one gets nothing.
    expect(await host.daemon.askCommand({ threadId: live.threadId, turnId: 'turn-other' }, 8)).toBe(
      'decline',
    );
    host.review.gate.resolve();
    expect(await original).toBe('accept');
    expect(await again).toBe('accept');
    live.complete('completed');
    expect(await errorOf(second)).toBeUndefined();
    expect(host.reviews.length).toBe(1);
    expectReleased();
  });

  it('keeps the replayed answer when the replaced client reports its request resolved late', async () => {
    fresh();
    const runner = host.session(host.starts());
    const first = turn(runner);
    await started();
    const live = host.daemon.latest!;
    host.review.gate = gate();
    const original = ask(live);
    await asked(1);
    const lost = host.daemon.clients[0]!;
    lost.drop();
    expect(await errorOf(first)).toBeDefined();
    const second = resume(runner, recovery(live));
    await waitUntil(() => host.daemon.counters.resumes === 1, { message: 'the turn rejoined' });
    const again = ask(live);
    // The old connection's late confirmation cannot clear what the new connection now owns.
    host.daemon.resolveRequest(7, lost);
    expect(host.daemon.turnsRegistry.pendingApprovals(live.threadId)).toHaveLength(1);
    host.review.gate.resolve();
    expect(await original).toBe('accept');
    expect(await again).toBe('accept');
    host.daemon.resolveRequest(7);
    expect(host.daemon.turnsRegistry.pendingApprovals(live.threadId)).toEqual([]);
    live.complete('completed');
    expect(await errorOf(second)).toBeUndefined();
    expectReleased();
  });

  it('does not rejoin a turn when the connection was replaced or the epoch moved while it was lost', async () => {
    fresh();
    const runner = host.session(host.starts());
    const first = turn(runner);
    await started();
    const live = host.daemon.latest!;
    host.daemon.clients[0]?.drop();
    await first;
    host.replace();
    expectRefused(await resume(runner, recovery(live)), 'stale-revision');
    expect(host.daemon.connects.length).toBe(1);
    expect(host.daemon.counters.resumes).toBe(0);

    fresh();
    const again = host.session(host.starts());
    const next = turn(again);
    await started();
    const lost = host.daemon.latest!;
    host.daemon.clients[0]?.drop();
    await next;
    host.epoch.current = 2;
    expectRefused(await resume(again, recovery(lost)), 'epoch-changed');
    expect(host.daemon.counters.resumes).toBe(0);
  });

  it('rejoins nothing when the connection was replaced while the reattaching client connected', async () => {
    fresh();
    const runner = host.session(host.starts());
    const first = turn(runner);
    await started();
    const live = host.daemon.latest!;
    host.daemon.clients[0]?.drop();
    await first;
    host.daemon.gates.connect = gate();
    const second = resume(runner, recovery(live));
    await waitUntil(() => host.daemon.connects.length === 2, { message: 'the reattach to park' });
    host.replace();
    host.daemon.gates.connect.resolve();
    expectRefused(await second, 'stale-revision');
    expect(host.daemon.counters.resumes).toBe(0);
    expectReleased();
  });

  it('stops a rejoined turn when the connection was replaced while it was being rejoined', async () => {
    fresh();
    const runner = host.session(host.starts());
    const first = turn(runner);
    await started();
    const live = host.daemon.latest!;
    host.daemon.clients[0]?.drop();
    await first;
    host.daemon.gates.resume = gate();
    const second = resume(runner, recovery(live));
    await waitUntil(() => host.daemon.counters.resumes === 1, { message: 'the rejoin to park' });
    host.replace();
    host.daemon.gates.resume.resolve();
    expectRefused(await second, 'stale-revision');
    expect(host.daemon.counters.interrupts).toBe(1);
    expectReleased();
  });

  it('lets each of two lost sessions rejoin only its own turn', async () => {
    fresh();
    const left = host.session(host.starts());
    const right = host.session(host.starts(), { directory: '/work/docs' });
    const leftTurn = turn(left);
    const rightTurn = turn(right);
    await started(2);
    const [turnA, turnB] = [...host.daemon.turns.values()];
    for (const client of host.daemon.clients) client.drop();
    await Promise.all([leftTurn, rightTurn]);
    const first = resume(left, recovery(turnA!));
    await waitUntil(() => host.daemon.counters.resumes === 1, { message: 'the first rejoin' });
    // The other session's turn was neither asked about nor ended, and can still be rejoined.
    expect(host.daemon.counters.resumes).toBe(1);
    expect(host.daemon.turnsRegistry.active().length).toBe(2);
    const second = resume(right, recovery(turnB!, '/work/docs'));
    await waitUntil(() => host.daemon.counters.resumes === 2, { message: 'the second rejoin' });
    turnA?.complete('completed');
    turnB?.complete('completed');
    const outcomes = await Promise.all([first, second]);
    expect(outcomes.map((outcome) => outcome.error)).toEqual([undefined, undefined]);
    expectReleased();
  });
});

describe('AC2: one terminal outcome and one release', () => {
  it('stops a cancelled direct turn once and releases its client once, whoever asks twice', async () => {
    fresh();
    const controller = new AbortController();
    const running = turn(host.session(), { signal: controller.signal });
    await started();
    controller.abort();
    controller.abort();
    const outcome = await running;
    expect(outcome.error).toBeUndefined();
    expect(host.daemon.counters.interrupts).toBe(1);
    expect(host.daemon.counters.closes).toBe(1);
    expect(host.failures.reports).toEqual([]);
    expectReleased();
  });

  it('settles a completed turn once when it is completed twice and cancelled afterwards', async () => {
    fresh();
    const controller = new AbortController();
    const child = host.delegation();
    const running = child.call({ task: 'x', directory: 'app' }, { signal: controller.signal });
    await started();
    const live = host.daemon.latest!;
    live.item(fakeItems.agentMessage('m1', 'done'));
    live.complete('completed');
    live.complete('completed');
    expect(await running).toMatchObject({ message: 'done' });
    controller.abort();
    expect(host.daemon.counters.closes).toBe(1);
    expect(host.daemon.counters.interrupts).toBe(0);
    expectReleased();
  });

  it('stops a cancelled child whose interrupt is never answered, then closes its client once', async () => {
    fresh();
    host.daemon.interruptBehavior = 'hang';
    const controller = new AbortController();
    const child = host.delegation();
    const running = child.call({ task: 'x', directory: 'app' }, { signal: controller.signal });
    const rejected = running.then(
      () => undefined,
      (error: unknown) => error,
    );
    await started();
    controller.abort();
    await waitUntil(() => host.interruptWaits.length === 1, { message: 'the interrupt wait' });
    host.interruptWaits[0]?.fire();
    expect(((await rejected) as Error).name).toBe('AbortError');
    expect(host.daemon.counters.interrupts).toBe(1);
    expect(host.daemon.counters.closes).toBe(1);
    expectReleased();
  });

  it('ends a child once when its process exits, releasing nothing twice', async () => {
    fresh();
    const child = host.delegation();
    const rejected = child.call({ task: 'x', directory: 'app' }).then(
      () => undefined,
      (error: unknown) => error,
    );
    await started();
    host.daemon.clients[0]?.drop();
    const error = await rejected;
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain(SENTINEL);
    expect(host.daemon.counters.closes).toBe(0);
    expectReleased();
  });

  it('hands the caller why Codex could not start, and records no provider failure', async () => {
    fresh();
    const refused = new CodexStartError('Codex has to restart before it can continue.');
    const bound = host.starts({
      runtime: {
        ...host.daemon.runtime,
        lifecycle: {
          ...host.daemon.runtime.lifecycle,
          connect: () => Promise.reject(refused),
        },
      },
    });

    expect(await rejectionOf(bound.start({}))).toBe(refused);
    expect(host.failures.reports).toEqual([]);
  });

  it('closes a client that connected after its call was cancelled, once, and starts no thread', async () => {
    fresh();
    host.daemon.gates.connect = gate();
    const controller = new AbortController();
    const rejected = host
      .delegation()
      .call({ task: 'x', directory: 'app' }, { signal: controller.signal })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    await waitUntil(() => host.daemon.connects.length === 1, { message: 'the connect to park' });
    controller.abort();
    host.daemon.gates.connect.resolve();
    expect(((await rejected) as Error).name).toBe('AbortError');
    expect(host.daemon.counters.startThreads).toBe(0);
    expect(host.daemon.counters.closes).toBe(1);
    expectReleased();
  });

  it('records no failure for a child cancelled while its turn is created, and stops the turn that arrives late', async () => {
    fresh();
    host.daemon.gates.startTurn = gate();
    const controller = new AbortController();
    const clock = controlledClock();
    const rejected = host
      .delegation(host.starts({}, clock.timer), clock.timer)
      .call({ task: 'x', directory: 'app' }, { signal: controller.signal })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    await waitUntil(() => host.daemon.counters.startTurnCalls === 1, { message: 'turn requested' });
    controller.abort();
    await waitUntil(() => clock.pending() === 1, { message: 'the cancel to wait' });
    host.daemon.gates.startTurn.resolve();
    expect(((await rejected) as Error).name).toBe('AbortError');
    // A plain cancel is not a provider failure: nothing spends the host's selection.
    expect(host.failures.reports).toEqual([]);
    // The turn the daemon created after the cancel is stopped while a client still exists.
    expect(host.daemon.counters.startTurns).toBe(1);
    expect(host.daemon.counters.interrupts).toBe(1);
    expect(host.daemon.latest?.finished).toBe('interrupted');
    expectReleased();
  });

  it('records no failure when the host disconnects while a turn is created, and ends the call', async () => {
    fresh();
    host.daemon.gates.startTurn = gate();
    const running = turn(host.session());
    await waitUntil(() => host.daemon.counters.startTurnCalls === 1, { message: 'turn requested' });
    await host.daemon.lifecycle.disconnect(async () => undefined);
    host.daemon.gates.startTurn.resolve();
    expect(await errorOf(running)).toBeDefined();
    expect(host.failures.reports).toEqual([]);
    expect(host.daemon.counters.startTurns).toBe(0);
    expectReleased();
  });
});

/** The person's review surface, answered by hand: each request waits until the test lets it go. */
function reviewByHand() {
  const waiting: Gate[] = [];
  /** When set, a request is answered at once instead of waiting. */
  const settings = { immediate: false };
  const approvals: ExternalTurnInput['approvals'] = {
    request: async (request) => {
      host.reviews.push(request);
      if (!settings.immediate) {
        const held = gate();
        waiting.push(held);
        await held.promise;
      }
      return 'approve';
    },
  };
  return { waiting, settings, approvals };
}

describe('AC2: an approval answered after its call is over returns nothing to the daemon', () => {
  it('declines an accept given after the call was cancelled', async () => {
    fresh();
    const controller = new AbortController();
    const hand = reviewByHand();
    const running = turn(host.session(), { signal: controller.signal, approvals: hand.approvals });
    await started();
    const answer = ask(host.daemon.latest!);
    await asked(1);
    controller.abort();
    expect(await errorOf(running)).toBeUndefined();
    hand.waiting[0]?.resolve();
    expect(await answer).toBe('decline');
    expectReleased();
  });

  it('declines an accept given after the turn finished', async () => {
    fresh();
    const hand = reviewByHand();
    const running = turn(host.session(), { approvals: hand.approvals });
    await started();
    const live = host.daemon.latest!;
    const answer = ask(live);
    await asked(1);
    live.complete('completed');
    expect(await errorOf(running)).toBeUndefined();
    hand.waiting[0]?.resolve();
    expect(await answer).toBe('decline');
    expectReleased();
  });

  /** The host refused the call while its turn would not stop, so the call is still open. */
  async function refusedWhileOpen() {
    fresh();
    host.daemon.interruptBehavior = 'hang';
    const hand = reviewByHand();
    const running = turn(host.session(), { approvals: hand.approvals });
    await started();
    const live = host.daemon.latest!;
    const refusedAnswer = ask(live, 7);
    const laterAnswer = ask(live, 8);
    await asked(2);
    host.epoch.current = 2;
    hand.waiting[0]?.resolve();
    expect(await refusedAnswer).toBe('decline');
    // The host goes back: nothing but the call's own refusal stands between a person and the daemon.
    host.epoch.current = 1;
    return { hand, running, live, laterAnswer };
  }

  async function endRefused(
    running: Promise<TurnOutcome>,
    live: { complete(s: 'completed'): void },
  ) {
    live.complete('completed');
    expectRefused(await running, 'epoch-changed');
  }

  it('asks nobody for an approval requested after the host refused the call', async () => {
    const { hand, running, live, laterAnswer } = await refusedWhileOpen();
    hand.settings.immediate = true;
    expect(await ask(live, 9)).toBe('decline');
    expect(host.reviews.length).toBe(2);
    hand.waiting[1]?.resolve();
    await laterAnswer;
    await endRefused(running, live);
  });

  it('declines an accept given after the host refused the call, without asking the host again', async () => {
    const { hand, running, live, laterAnswer } = await refusedWhileOpen();
    const reads = host.credentials.reads.length;
    hand.waiting[1]?.resolve();
    expect(await laterAnswer).toBe('decline');
    expect(host.credentials.reads.length).toBe(reads);
    await endRefused(running, live);
  });

  it('declines an accept whose authorization was being read when another answer refused the call', async () => {
    fresh();
    host.daemon.interruptBehavior = 'hang';
    let hold: Gate | undefined;
    const bound = host.starts({
      readEpoch: async () => {
        const value = host.epoch.current;
        const held = hold;
        hold = undefined;
        await held?.promise;
        return value;
      },
    });
    const hand = reviewByHand();
    const running = turn(host.session(bound), { approvals: hand.approvals });
    await started();
    const live = host.daemon.latest!;
    const slow = ask(live, 7);
    const quick = ask(live, 8);
    await asked(2);
    const held = gate();
    hold = held;
    hand.waiting[0]?.resolve();
    await waitUntil(() => hold === undefined, { message: 'the first check to start reading' });
    host.epoch.current = 2;
    hand.waiting[1]?.resolve();
    expect(await quick).toBe('decline');
    // The host goes back, so the check that was waiting finds nothing wrong: the call is refused.
    host.epoch.current = 1;
    held.resolve();
    expect(await slow).toBe('decline');
    await endRefused(running, live);
  });
});

describe('AC2: a cancelled child leaves nothing open for the host to refuse the next start', () => {
  it('lets the next child start after one was cancelled with its interrupt never answered', async () => {
    fresh();
    host.daemon.interruptBehavior = 'hang';
    const controller = new AbortController();
    const bound = host.starts();
    const cancelled = host
      .delegation(bound)
      .call({ task: 'x', directory: 'app' }, { signal: controller.signal })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    await started();
    controller.abort();
    await waitUntil(() => host.interruptWaits.length === 1, { message: 'the interrupt wait' });
    host.interruptWaits[0]?.fire();
    expect(((await cancelled) as Error).name).toBe('AbortError');
    host.daemon.interruptBehavior = 'accept';
    const next = host.delegation(bound).call({ task: 'y', directory: 'app' });
    await started(2);
    host.daemon.latest?.item(fakeItems.agentMessage('m1', 'done'));
    host.daemon.latest?.complete('completed');
    // The host's own `turns-active` refusal would end the second call before it connected.
    expect(await next).toMatchObject({ message: 'done' });
    expect(host.daemon.connects.length).toBe(2);
    expectReleased();
  });
});

describe('AC11: a bound client closed while a turn is created', () => {
  it('stops the turn that arrives during its own wait', async () => {
    fresh();
    host.daemon.gates.startTurn = gate();
    const client = await host.starts().start({});
    const thread = await client.startThread({ cwd: '/work/app' });
    const refused = rejectionOf(thread.startTurn('x'));
    await waitUntil(() => host.daemon.counters.startTurnCalls === 1, { message: 'turn requested' });
    const closing = client.close();
    await waitUntil(() => host.interruptWaits.length === 1, { message: 'the close to wait' });
    host.daemon.gates.startTurn.resolve();
    await closing;
    expect(await refused).toBeInstanceOf(Error);
    expect(host.failures.reports).toEqual([]);
    expect(host.daemon.counters.interrupts).toBe(1);
    expect(host.daemon.latest?.finished).toBe('interrupted');
    expectReleased();
  });
});

/** A clock the test moves: every bounded wait of the tool and the bound client runs on it. */
function controlledClock() {
  let now = 0;
  const waits = new Set<{ readonly due: number; readonly end: () => void }>();
  const timer = (milliseconds: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const wait = { due: now + milliseconds, end: resolve };
      waits.add(wait);
      signal.addEventListener(
        'abort',
        () => {
          waits.delete(wait);
          resolve();
        },
        { once: true },
      );
    });
  /** Moves to the earliest wait still running and ends those due then. */
  const next = (): void => {
    const due = Math.min(...[...waits].map((wait) => wait.due));
    if (!Number.isFinite(due)) return;
    now = due;
    for (const wait of waits) {
      if (wait.due > now) continue;
      waits.delete(wait);
      wait.end();
    }
  };
  return {
    timer,
    next,
    pass: (milliseconds: number): void => void (now += milliseconds),
    now: (): number => now,
    pending: (): number => waits.size,
  };
}

/** Runs the clock out until the call ends, and says how long that took on it. */
async function timeToEnd(
  clock: ReturnType<typeof controlledClock>,
  call: Promise<unknown>,
): Promise<{ milliseconds: number; error: unknown }> {
  let ended: { milliseconds: number; error: unknown } | undefined;
  void call.then(
    () => (ended = { milliseconds: clock.now(), error: undefined }),
    (error: unknown) => (ended = { milliseconds: clock.now(), error }),
  );
  for await (const _ of awakeTurns()) {
    if (ended !== undefined) break;
    clock.next();
  }
  return ended!;
}

describe('AC11: a cancel waits five seconds in all', () => {
  const cancelWhileStarting = async (kind: 'child' | 'session') => {
    fresh();
    host.daemon.gates.startTurn = gate();
    host.daemon.interruptBehavior = 'hang';
    const clock = controlledClock();
    const bound = host.starts({}, clock.timer);
    const controller = new AbortController();
    const call =
      kind === 'child'
        ? host
            .delegation(bound, clock.timer)
            .call({ task: 'x', directory: 'app' }, { signal: controller.signal })
        : turn(host.session(bound), { signal: controller.signal }).then(({ error }) => {
            if (error !== undefined) throw error;
          });
    await waitUntil(() => host.daemon.counters.startTurnCalls === 1, { message: 'turn requested' });
    controller.abort();
    return { clock, call };
  };

  it('for a child whose turn start is never answered', async () => {
    const { clock, call } = await cancelWhileStarting('child');
    const ended = await timeToEnd(clock, call);
    expect(ended.milliseconds).toBe(5000);
    expect((ended.error as Error).name).toBe('AbortError');
    expect(host.failures.reports).toEqual([]);
    expectReleased();
  });

  it('and still interrupts a turn that starts late in them', async () => {
    const { clock, call } = await cancelWhileStarting('child');
    await waitUntil(() => clock.pending() > 0, { message: 'the cancel to wait' });
    clock.pass(4999);
    host.daemon.gates.startTurn!.resolve();
    await waitUntil(() => host.daemon.counters.interrupts === 1, { message: 'the interrupt' });
    const ended = await timeToEnd(clock, call);
    expect(ended.milliseconds).toBe(5000);
    expectReleased();
  });

  it('and not at all for a chat, whose cancel ends the request and spends nothing', async () => {
    const { clock, call } = await cancelWhileStarting('session');
    const ended = await timeToEnd(clock, call);
    expect(ended.milliseconds).toBe(0);
    expect((ended.error as Error).name).toBe('AbortError');
    expect(host.failures.reports).toEqual([]);
    expectReleased();
  });
});

describe('AC2: a saved turn is rejoined only while the host still authorizes it', () => {
  for (const change of ['replace', 'revoke'] as const) {
    it(`resumes no thread when the connection was ${change}d after the client connected`, async () => {
      fresh();
      const runner = host.session();
      const first = turn(runner);
      await started();
      const live = host.daemon.latest!;
      live.complete('completed');
      expect(await errorOf(first)).toBeUndefined();
      host.daemon.gates.connect = gate();
      const second = turn(runner, { state: { threadId: live.threadId } });
      await waitUntil(() => host.daemon.connects.length === 2, { message: 'the connect to park' });
      host[change]();
      host.daemon.gates.connect.resolve();
      const outcome = await second;
      expectRefused(outcome, change === 'replace' ? 'stale-revision' : 'not-a-member');
      expect(host.daemon.counters.resumedThreads).toBe(0);
      expect(host.daemon.counters.startTurnCalls).toBe(1);
      expectReleased();
    });
  }
});

describe('AC2: the rejoin paths the registry does not decide', () => {
  const clientOptions = { codexHome: '/work/home' };

  it('rejoins a turn directly when the host restarted and its registry holds no record of it', async () => {
    fresh();
    const runner = host.session(host.starts());
    const first = turn(runner);
    await started();
    const live = host.daemon.latest!;
    host.daemon.clients[0]?.drop();
    await first;
    host.daemon.turnsRegistry.abandon();
    const second = resume(runner, recovery(live));
    await waitUntil(() => host.daemon.counters.resumes === 1, { message: 'the turn rejoined' });
    live.complete('completed');
    expect(await errorOf(second)).toBeUndefined();
    expect(host.daemon.counters.resumes).toBe(1);
    expectReleased();
  });

  it('frees the thread at once when the turn cannot be rejoined', async () => {
    fresh();
    const bound = host.starts();
    const first = turn(host.session(bound));
    await started();
    const live = host.daemon.latest!;
    host.daemon.clients[0]?.drop();
    await first;
    // The turn finished while its client was gone: there is nothing left to rejoin.
    live.complete('completed');
    const client = await bound.reconnect(clientOptions);
    expect(await client.resumeActiveTurn(live.threadId, live.id)).toBeUndefined();
    const route = host.daemon.runtime.approvals.register(live.threadId, {});
    expect(route).toBeDefined();
    route?.release();
    await client.close();
    expectReleased();
  });

  it('asks neither kind of approval of a runner once the host refused its call', async () => {
    fresh();
    host.daemon.interruptBehavior = 'hang';
    const asked: string[] = [];
    const client = await host.starts().start({
      ...clientOptions,
      approvals: {
        commandExecution: async () => {
          asked.push('command');
          return 'accept' as const;
        },
        fileChange: async () => {
          asked.push('file');
          return 'accept' as const;
        },
      },
    });
    const thread = await client.startThread({});
    const created = await thread.startTurn('go');
    const live = host.daemon.latest!;
    host.epoch.current = 2;
    expect(await ask(live, 7)).toBe('decline');
    // The host going back changes nothing: the call stays refused and nobody is asked.
    host.epoch.current = 1;
    expect(await ask(live, 8)).toBe('decline');
    expect(await host.daemon.askFileChange({ threadId: live.threadId, turnId: live.id }, 9)).toBe(
      'decline',
    );
    expect(asked).toEqual(['command']);
    live.complete('completed');
    expect(((await rejectionOf(created.result)) as CodexConnectionRefusedError).reason).toBe(
      'epoch-changed',
    );
    await client.close();
    expectReleased();
  });

  it('tells the runner when the daemon stops waiting on a request that runner took', async () => {
    fresh();
    const heard: unknown[] = [];
    const client = await host.starts().start({
      ...clientOptions,
      approvals: {
        commandExecution: async () => 'accept' as const,
        resolved: (requestId) => void heard.push(requestId),
      },
    });
    const thread = await client.startThread({});
    const created = await thread.startTurn('go');
    const live = host.daemon.latest!;
    expect(await ask(live, 7)).toBe('accept');
    host.daemon.resolveRequest(7);
    expect(heard).toEqual([7]);
    // A request this runner never took is not announced to it.
    host.daemon.resolveRequest(8);
    expect(heard).toEqual([7]);
    live.complete('completed');
    await created.result;
    await client.close();
    expectReleased();
  });
});

describe('AC1: a follow-up message reaches the connection only while the host authorizes it', () => {
  type Deliver = (message: string) => Promise<boolean>;

  /** A direct turn whose follow-up deliveries the test makes by hand. */
  async function steerable() {
    const claimed = Promise.withResolvers<Deliver>();
    const finish = gate();
    const running = turn(host.session(), {
      claimInput: async (deliver) => {
        if (deliver !== undefined) claimed.resolve(deliver);
        await finish.promise;
        return [];
      },
    });
    await started();
    const live = host.daemon.latest!;
    const deliver = await claimed.promise;
    const steered = () => [...live.views].flatMap((view) => view.steered);
    return { running, live, deliver, steered, finish };
  }

  it('forwards a message while authorized, and refuses one after the epoch moved, stopping the turn', async () => {
    fresh();
    const { running, deliver, steered, finish } = await steerable();
    expect(await deliver('first')).toBe(true);
    expect(steered().length).toBe(1);
    host.epoch.current = 2;
    const error = await rejectionOf(deliver('second'));
    expect(error).toBeInstanceOf(CodexConnectionRefusedError);
    expect((error as CodexConnectionRefusedError).reason).toBe('epoch-changed');
    expect(steered().length).toBe(1);
    expect(host.daemon.counters.interrupts).toBe(1);
    finish.resolve();
    expectRefused(await running, 'epoch-changed');
    expectReleased();
  });

  it('refuses a message after the connection was replaced, and one after it was revoked', async () => {
    for (const [change, reason] of [
      ['replace', 'stale-revision'],
      ['revoke', 'not-a-member'],
    ] as const) {
      fresh();
      const { running, deliver, steered, finish } = await steerable();
      host[change]();
      const error = await rejectionOf(deliver('late'));
      expect((error as CodexConnectionRefusedError).reason).toBe(reason);
      expect(steered()).toEqual([]);
      finish.resolve();
      expectRefused(await running, reason);
    }
  });

  it('keeps a refused call refused when the host goes back', async () => {
    fresh();
    host.daemon.interruptBehavior = 'hang';
    const { running, live, deliver, steered, finish } = await steerable();
    host.epoch.current = 2;
    await rejectionOf(deliver('first'));
    host.epoch.current = 1;
    const error = await rejectionOf(deliver('second'));
    expect((error as CodexConnectionRefusedError).reason).toBe('epoch-changed');
    expect(steered()).toEqual([]);
    finish.resolve();
    live.complete('completed');
    expectRefused(await running, 'epoch-changed');
  });
});

describe('AC2: a rejoined turn is cleaned up by the call that rejoined it', () => {
  it('lets the next start through after a rejoined turn was cancelled with its interrupt never answered', async () => {
    fresh();
    const runner = host.session(host.starts());
    const first = turn(runner);
    await started();
    const live = host.daemon.latest!;
    host.daemon.clients[0]?.drop();
    await first;
    host.daemon.interruptBehavior = 'hang';
    const controller = new AbortController();
    const rejoined = resume(runner, recovery(live), { signal: controller.signal });
    await waitUntil(() => host.daemon.counters.resumes === 1, { message: 'the turn rejoined' });
    controller.abort();
    await waitUntil(() => host.daemon.counters.interrupts === 1, { message: 'the interrupt' });
    // Every wait a stop gave an interrupt ends now, as its bound would.
    for (const wait of host.interruptWaits) wait.fire();
    await rejoined;
    expect(host.daemon.turnsRegistry.active()).toEqual([]);
    // The registry's own `turns-active` refusal would end this start before it connected.
    host.daemon.interruptBehavior = 'accept';
    const next = turn(runner);
    await started(2);
    host.daemon.latest?.complete('completed');
    expect(await errorOf(next)).toBeUndefined();
    expectReleased();
  });
});

describe('AC1: a failure after the turn started reaches the host before the call settles', () => {
  const reported = () => host.failures.reports.map((report) => report.code);

  it('records an uncertain completion, and spends the selection', async () => {
    fresh();
    const runner = host.session();
    const running = turn(runner);
    await started();
    host.daemon.latest?.complete('failed', { message: 'the model failed' });
    expect(await errorOf(running)).toBeDefined();
    // The record exists by the time the runner has its outcome.
    expect(reported()).toEqual(['uncertain-completion']);
    expect(host.failures.reports[0]?.selectionId).toBe(host.bindingOptions().request.selectionId);
    // The host's own failure record now blocks the selection, in a fresh snapshot.
    host.policy.set(
      host.connection.id,
      exampleAdmissionSnapshot(host.connection, {
        blockedThroughGeneration: host.failures.blockedThrough('user-1', 'workspace-1'),
      }),
    );
    expectRefused(await turn(runner, { message: 'again' }), 'selection-blocked');
  });

  it('records a rejected credential as a request to reauthorize', async () => {
    fresh();
    const running = turn(host.session());
    await started();
    host.daemon.latest?.complete('failed', { message: 'denied', codexErrorInfo: 'unauthorized' });
    await running;
    expect(reported()).toEqual(['reauthorize']);
    expect(JSON.stringify(host.failures.reports)).not.toContain(SENTINEL);
  });

  it('records the code a failed result carries, and any other failure as uncertain', async () => {
    fresh();
    const coded = turn(host.session());
    await started();
    host.daemon.latest?.fail(Object.assign(new Error('limit'), { code: 'quota-exhausted' }));
    await coded;
    expect(reported()).toEqual(['quota-exhausted']);

    fresh();
    const plain = turn(host.session());
    await started();
    host.daemon.latest?.fail(new Error('boom'));
    await plain;
    expect(reported()).toEqual(['uncertain-completion']);
  });

  it('records a turn something else stopped as transient, and a delegated child the same way', async () => {
    fresh();
    const running = turn(host.session());
    await started();
    host.daemon.latest?.complete('interrupted');
    await running;
    expect(reported()).toEqual(['transient']);

    fresh();
    const child = host.delegation().call({ task: 'x', directory: 'app' });
    const rejected = child.then(
      () => undefined,
      (error: unknown) => error,
    );
    await started();
    host.daemon.latest?.complete('failed', { message: 'failed' });
    await rejected;
    expect(reported()).toEqual(['uncertain-completion']);
  });

  it('records a turn rejoined after a lost client when it fails later', async () => {
    fresh();
    const runner = host.session(host.starts());
    const first = turn(runner);
    await started();
    const live = host.daemon.latest!;
    host.daemon.clients[0]?.drop();
    await first;
    expect(reported()).toEqual([]);
    const second = resume(runner, recovery(live));
    await waitUntil(() => host.daemon.counters.resumes === 1, { message: 'the turn rejoined' });
    live.complete('failed', { message: 'failed' });
    await second;
    expect(reported()).toEqual(['uncertain-completion']);
  });

  /** The host's record is slow: the failure is reported, but the host has not stored it yet. */
  function slowRecord() {
    const release = gate();
    const recorder = host.failures.recorder;
    const record = recorder.recordFailure.bind(recorder);
    recorder.recordFailure = async (report) => {
      await release.promise;
      await record(report);
    };
    return release;
  }

  /** Whether `outcome` has settled by the time the host has been waited on for a quiet moment. */
  async function settledWhileWaiting(outcome: Promise<unknown>): Promise<boolean> {
    let settled = false;
    void outcome.then(() => {
      settled = true;
    });
    await quietFor(20);
    return settled;
  }

  it('does not settle a failed turn for the runner until the host has stored the failure', async () => {
    fresh();
    const release = slowRecord();
    const running = turn(host.session());
    await started();
    host.daemon.latest?.complete('failed', { message: 'failed' });
    expect(await settledWhileWaiting(running)).toBe(false);
    expect(reported()).toEqual([]);
    release.resolve();
    expect(await errorOf(running)).toBeDefined();
    expect(reported()).toEqual(['uncertain-completion']);
  });

  it('does not settle a turn whose result failed until the host has stored the failure', async () => {
    fresh();
    const release = slowRecord();
    const running = turn(host.session());
    await started();
    host.daemon.latest?.fail(new Error('boom'));
    expect(await settledWhileWaiting(running)).toBe(false);
    release.resolve();
    expect(await errorOf(running)).toBeDefined();
    expect(reported()).toEqual(['uncertain-completion']);
  });

  it('does not settle a turn whose stream ended cleanly but whose result failed until the host has stored it', async () => {
    fresh();
    const release = slowRecord();
    const running = turn(host.session());
    await started();
    host.daemon.latest?.failResultAfterStream(new Error('boom'));
    expect(await settledWhileWaiting(running)).toBe(false);
    release.resolve();
    expect(await errorOf(running)).toBeDefined();
    expect(reported()).toEqual(['uncertain-completion']);
  });

  it('does not settle a delegated child until the host has stored the failure', async () => {
    fresh();
    const release = slowRecord();
    const child = host
      .delegation()
      .call({ task: 'x', directory: 'app' })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    await started();
    host.daemon.latest?.complete('failed', { message: 'failed' });
    expect(await settledWhileWaiting(child)).toBe(false);
    release.resolve();
    await child;
    expect(reported()).toEqual(['uncertain-completion']);
  });

  it('records nothing for a cancel, a lost client, a refusal or a turn that finished', async () => {
    fresh();
    const controller = new AbortController();
    const cancelled = turn(host.session(), { signal: controller.signal });
    await started();
    controller.abort();
    await cancelled;
    expect(reported()).toEqual([]);

    fresh();
    const lost = turn(host.session());
    await started();
    host.daemon.clients[0]?.drop();
    await lost;
    expect(reported()).toEqual([]);

    fresh();
    const refused = turn(host.session());
    await started();
    host.epoch.current = 2;
    // An approval answered now makes the host find the epoch moved: the call is refused.
    expect(await ask(host.daemon.latest!)).toBe('decline');
    host.daemon.latest?.complete('failed', { message: 'after the refusal' });
    await refused;
    expect(reported()).toEqual([]);

    fresh();
    const finished = turn(host.session());
    await started();
    host.daemon.latest?.complete('completed');
    expect(await errorOf(finished)).toBeUndefined();
    expect(reported()).toEqual([]);
  });
});
