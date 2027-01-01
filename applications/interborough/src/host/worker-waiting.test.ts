/**
 * COR-3671: a run that waits for its Worker, at a real host. It says what it waits for, it stops
 * after ten minutes of the Worker's absence, and nothing of it is sent after that. A test lets the
 * ten minutes pass turn by turn, and counts every call the Worker is given.
 */
import { ANONYMOUS_LOCAL_OWNER, modelWorkflowId } from '@lostgradient/bureau';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { decode, taskLedgerKey } from '@lostgradient/weft';
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';

import { barrier, type Peer } from './worker-enrollment.test-support.ts';
import { PAST_A_LEASE, withTicks } from './worker-hosts.test-support.ts';
import {
  completed,
  modelWorker,
  modelWorld,
  taskIn,
  tasksOf,
  type Call,
  type ModelWorld,
} from './worker-model-step.test-support.ts';
import { pairedPeer } from './worker-presence.test-support.ts';
import {
  ask,
  createTurns,
  MOST,
  RENEWAL,
  shown,
  TURNS,
  waitingFor,
} from './worker-waiting.test-support.ts';
import { failureText, type WorkerFailureCode } from './worker-words.ts';

const LABEL = 'Studio desktop';
const OFFLINE = `Waiting for ${LABEL}. Start the Worker on Interborough's computer. Nothing has been sent.`;
const BUSY = `Waiting for ${LABEL} to finish other work. Nothing has been sent.`;
const DISCONNECTED = `${LABEL} disconnected during this step. The request may have been sent.`;
const DISCONNECTED_OFFLINE = `${DISCONNECTED} Start the Worker on Interborough's computer.`;
const EXPIRED = "Its Worker didn't connect within 10 minutes. Nothing was sent.";
const KEY_RUN = "An API key can't use a paired Worker. Start this from Interborough.";
const LOST =
  'The provider may have answered this, but the answer was lost. Trying again may be charged again.';

type Ticking = ModelWorld & { readonly tick: (every: number) => void };

const turns = createTurns();
let world: Ticking;
const cleanups: (() => unknown)[] = [];
beforeAll(async () => {
  world = await withTicks(() => modelWorld({ timers: turns.timers }));
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  world.around(undefined);
  world.codes.length = 0;
  // A wait that outlives its step would be counted in the next test.
  await waitUntil(() => turns.counting() === 0, { message: 'every wait to be over' });
});
afterAll(() => world.close());

/** Starts a run, which is canceled at the end of the test if it still goes on. */
async function asked(...parameters: Parameters<ModelWorld['ask']>): Promise<string> {
  const run = await world.ask(...parameters);
  cleanups.push(() => world.host().bureau.tasks.cancel(run));
  return run;
}

async function paired(): Promise<Peer> {
  const own = await pairedPeer(world, 'local', LABEL);
  world.choose(own);
  return own;
}

async function connected(own: Peer, answer?: (call: Call) => Promise<unknown>) {
  const held = await modelWorker(world, own, answer, { concurrency: 1 });
  cleanups.push(() => held.worker[Symbol.dispose]());
  return held;
}

/** Drains a connected Worker, or takes it back, as an operator does. Nobody is told. */
const operate = (own: Peer, method: 'drain' | 'resume') =>
  ask(world, `weft.workers.${method}`, { workerId: own.installationId });

/** The same, and the host then looks, as it does each time it renews its lease. */
async function drain(own: Peer, method: 'drain' | 'resume' = 'drain'): Promise<void> {
  await operate(own, method);
  world.tick(RENEWAL);
}

/** The Worker holds one run's task, and a second run's is queued behind it, never taken. */
async function busy() {
  const own = await paired();
  const answer = barrier();
  cleanups.push(answer.release);
  const { worker, calls } = await connected(own, async () => {
    await answer.pause();
    return completed();
  });
  const first = await asked();
  await answer.entered;
  const run = await asked('And this?');
  await taskIn(world, run, 'queued');
  return { own, worker, calls, answer, first, run };
}

/** Has the host find, in its periodic work, that the lease of a task ran out, until `done`. */
async function afterLease(done: () => Promise<boolean>): Promise<void> {
  const realNow = Date.now.bind(Date);
  const now = spyOn(Date, 'now').mockImplementation(() => realNow() + PAST_A_LEASE);
  cleanups.push(() => now.mockRestore());
  await waitUntil(async () => {
    for (const every of [2_000, 5_000, 10_000, 60_000]) world.tick(every);
    return done();
  });
}

/** How long Weft waits for a Worker that left before it takes its tasks back. */
const GRACE = 2_000;

/** Has Weft take the tasks of a Worker that leaves from now on back at once, until the test ends. */
function withoutGrace(): void {
  const schedule = globalThis.setTimeout;
  const timeouts = spyOn(globalThis, 'setTimeout').mockImplementation(((
    run: () => void,
    after?: number,
    ...rest: unknown[]
  ) => schedule(run, after === GRACE ? 0 : after, ...(rest as []))) as typeof setTimeout);
  cleanups.push(() => timeouts.mockRestore());
}

/** A task the Worker took and never answered, queued again once its lease ran out. */
async function givenBack() {
  withoutGrace();
  const own = await paired();
  const answer = barrier();
  cleanups.push(answer.release);
  const { worker, calls } = await connected(own, async () => {
    await answer.pause();
    return completed();
  });
  const run = await asked();
  await answer.entered;
  worker[Symbol.dispose]();
  await afterLease(async () => {
    const [task] = await tasksOf(world, run);
    return task?.state === 'queued';
  });
  return { own, calls, run };
}

const WORKER = (own: Peer) => ({
  installationId: own.installationId,
  label: LABEL,
  connection: 'openai',
  billing: 'api-key' as const,
});

const ledgerOf = async (run: string) => {
  const tasks = await tasksOf(world, run);
  return tasks.map(({ state }) => state);
};

const outcomeOf = async (run: string) => {
  const step = await world.host().engine.get(modelWorkflowId(run, 0));
  return step && { status: step.status, result: step.result };
};

/** What the record of a run holds of its Worker. */
const recorded = (run: string) => world.host().bureau.internals.taskRegistry.workerOf(run);

describe('what a run says while it waits', () => {
  test('for a Worker that isn’t there, until it is', async () => {
    const own = await paired();
    const run = await asked();
    expect(await waitingFor(world, run, 'worker-offline')).toBe(OFFLINE);
    expect(await shown(world, run)).toEqual({
      status: 'working',
      statusMessage: null,
      worker: WORKER(own),
      waiting: { reason: 'worker-offline', message: OFFLINE },
    });
    expect(await outcomeOf(run)).toBeNull();
    // What is stored names nobody.
    const { installationId, connection, billing } = WORKER(own);
    expect(await recorded(run)).toEqual({ installationId, connection, billing });
    const record = await world.host().bureau.internals.taskRegistry.record(run);
    expect(JSON.stringify(record)).not.toContain(LABEL);

    const { calls } = await connected(own);
    expect(await world.ending(run)).toEqual({ status: 'completed', content: 'Four.' });
    expect(await shown(world, run)).toEqual({
      status: 'completed',
      statusMessage: null,
      worker: WORKER(own),
    });
    expect(calls).toHaveLength(1);
  });

  test('for a Worker that is draining, before there is a task', async () => {
    const own = await paired();
    const { calls } = await connected(own);
    await drain(own);
    const run = await asked();
    expect(await waitingFor(world, run, 'worker-offline')).toBe(OFFLINE);
    expect(await outcomeOf(run)).toBeNull();
    await drain(own, 'resume');
    expect(await world.ending(run)).toMatchObject({ content: 'Four.' });
    expect(calls).toHaveLength(1);
  });

  test('for a Worker with other work, which then drains and leaves', async () => {
    const { own, worker, run, first, calls } = await busy();
    expect(await waitingFor(world, run, 'worker-busy')).toBe(BUSY);
    expect(await shown(world, first)).not.toHaveProperty('waiting');
    // Nobody counts the time of a Worker that is there.
    expect(turns.counting()).toBe(0);
    await drain(own);
    expect(await waitingFor(world, run, 'worker-offline')).toBe(OFFLINE);
    worker[Symbol.dispose]();
    expect(await waitingFor(world, run, 'worker-offline')).toBe(OFFLINE);
    expect(calls).toHaveLength(1);
  });

  test('once a Worker had the step: offline, there, and draining, until ten minutes are over', async () => {
    const { own, calls, run } = await givenBack();
    expect(await waitingFor(world, run, 'worker-offline')).toBe(DISCONNECTED_OFFLINE);

    // It is back, and has not taken the step again yet.
    const claim = world.seams.hold('guarded', 'pairing:');
    cleanups.push(claim.release);
    const back = await connected(own);
    await claim.entered;
    expect(await waitingFor(world, run, 'worker-busy')).toBe(DISCONNECTED);
    await drain(own);
    expect(await waitingFor(world, run, 'worker-offline')).toBe(DISCONNECTED);

    await turns.pass(TURNS);
    expect(await world.ending(run)).toEqual({ status: 'completed', error: LOST });
    expect(await outcomeOf(run)).toMatchObject({ result: { code: 'ambiguous' } });
    expect(await recorded(run)).toMatchObject({ reason: 'ambiguous' });
    // The Worker takes work again, and the step is none of it.
    claim.release();
    await drain(own, 'resume');
    expect(await world.ending(await asked('A later one?'))).toMatchObject({ content: 'Four.' });
    expect(await ledgerOf(run)).toEqual(['terminal']);
    expect([calls.length, back.calls.length]).toEqual([1, 1]);
  });
});

describe('ten minutes without the Worker', () => {
  test('end a step that has no workflow, and nothing of it is left', async () => {
    const own = await paired();
    const run = await asked();
    await turns.pass(TURNS - 1);
    expect(await shown(world, run)).toMatchObject({ waiting: { message: OFFLINE } });
    await turns.pass(1);
    expect(await world.ending(run)).toEqual({ status: 'completed', error: EXPIRED });
    expect(world.codes).toEqual(['worker-wait-expired']);
    expect(await outcomeOf(run)).toBeNull();
    expect(await ledgerOf(run)).toEqual([]);
    expect(await recorded(run)).toMatchObject({ reason: 'worker-wait-expired' });
    const { calls } = await connected(own);
    expect(await world.ending(await asked('A later one?'))).toMatchObject({ content: 'Four.' });
    expect(calls).toHaveLength(1);
  });

  test.each(['draining', 'gone'])(
    'end a queued step that no Worker took, with the Worker %s, and not the one it holds',
    async (how) => {
      const { own, worker, calls, answer, first, run } = await busy();
      if (how === 'draining') await drain(own);
      else worker[Symbol.dispose]();
      await turns.pass(TURNS);
      expect(await world.ending(run)).toEqual({ status: 'completed', error: EXPIRED });
      expect(await outcomeOf(run)).toEqual({
        status: 'completed',
        result: { version: 1, status: 'failed', code: 'worker-wait-expired' },
      });
      expect(await ledgerOf(run)).toEqual(['terminal']);
      // The Worker holds the other run's task, so that step goes on for as long as it does.
      await turns.pass(how === 'draining' ? 2 : 0);
      expect(await ledgerOf(first)).toEqual(['leased']);
      expect(calls).toHaveLength(1);
      if (how === 'gone') return;
      answer.release();
      expect(await world.ending(first)).toMatchObject({ content: 'Four.' });
      expect(calls).toHaveLength(1);
    },
  );

  test('begin again each time the Worker was there, however briefly and busy', async () => {
    const { own, worker, answer, run, calls } = await busy();
    worker[Symbol.dispose]();
    await turns.pass(MOST);
    // Somebody else's work keeps it busy for the moment it is there.
    const claim = world.seams.hold('guarded', 'pairing:');
    cleanups.push(claim.release);
    const moment = await modelWorker(world, own, undefined, { concurrency: 1 });
    moment.worker[Symbol.dispose]();
    await waitUntil(() => turns.counting() > 0, { message: 'the next absence' });
    await turns.pass(MOST);
    expect(await shown(world, run)).toMatchObject({ status: 'working' });
    expect(await ledgerOf(run)).not.toEqual(['terminal']);
    expect(calls).toHaveLength(1);
    answer.release();
  });

  test('begin again when the Worker came and left between two looks', async () => {
    const own = await paired();
    const run = await asked();
    await turns.pass(MOST);
    // Everybody who looks reads the rows now, and answers once the Worker was there and left.
    const reads = Array.from({ length: 3 }, () => world.seams.hold('read', 'presence:'));
    cleanups.push(...reads.map(({ release }) => release));
    const changes = spyOn(world.steps(), 'changed');
    cleanups.push(() => changes.mockRestore());
    world.tick(RENEWAL);
    await Promise.all(reads.map(({ entered }) => entered));
    changes.mockClear();
    const { worker, calls } = await connected(own);
    worker[Symbol.dispose]();
    await waitUntil(() => changes.mock.calls.length > 1, { message: 'the Worker to leave' });
    await turns.anew(() => reads.forEach(({ release }) => release()));

    await turns.pass(TURNS - 1);
    expect(await shown(world, run)).toMatchObject({ waiting: { message: OFFLINE } });
    await turns.pass(1);
    expect(await world.ending(run)).toEqual({ status: 'completed', error: EXPIRED });
    expect(calls).toEqual([]);
  });

  test('begin again when a drain was taken back and made again between two looks', async () => {
    const { own, calls, run } = await busy();
    await drain(own);
    await turns.pass(MOST);
    await operate(own, 'resume');
    await operate(own, 'drain');
    await turns.anew(() => world.tick(RENEWAL));

    await turns.pass(TURNS - 1);
    expect(await shown(world, run)).toMatchObject({ waiting: { message: OFFLINE } });
    await turns.pass(1);
    expect(await world.ending(run)).toEqual({ status: 'completed', error: EXPIRED });
    expect(calls).toHaveLength(1);
  });

  test.each([
    ['go on when it leaves while it drains', false, TURNS - MOST],
    ['begin again when it leaves after its drain was taken back', true, TURNS],
  ])('%s', async (_name, takenBack, left) => {
    const { own, worker, calls, run } = await busy();
    await drain(own);
    await turns.pass(MOST);
    const leave = async () => {
      worker[Symbol.dispose]();
      await waitUntil(async () => {
        const workers = await world.list('local');
        const { presence } = workers.find((each) => each.installationId === own.installationId)!;
        return presence?.state === 'offline';
      });
    };
    if (takenBack) {
      await operate(own, 'resume');
      await turns.anew(leave);
    } else {
      await leave();
    }

    await turns.pass(left - 1);
    expect(await shown(world, run)).toMatchObject({ waiting: { message: OFFLINE } });
    await turns.pass(1);
    expect(await world.ending(run)).toEqual({ status: 'completed', error: EXPIRED });
    expect(calls).toHaveLength(1);
  });

  test('are each step’s own', async () => {
    const own = await paired();
    const between = barrier();
    cleanups.push(between.release);
    world.around(async (context, step) => {
      const first = await step(context);
      await between.pause();
      await step({ ...context, step: context.step + 1 });
      return first;
    });
    const run = await asked();
    await turns.pass(MOST);
    const { worker, calls } = await connected(own);
    await between.entered;
    worker[Symbol.dispose]();
    await waitUntil(async () => {
      const workers = await world.list('local');
      const found = workers.find(({ installationId }) => installationId === own.installationId);
      return found?.presence?.state === 'offline';
    });
    between.release();
    await turns.pass(TURNS - 1);
    expect(await shown(world, run)).toMatchObject({ waiting: { message: OFFLINE } });
    await turns.pass(1);
    expect(await world.ending(run)).toEqual({ status: 'completed', error: EXPIRED });
    expect(calls).toHaveLength(1);
  });

  test('are ten minutes in all for an agent that asks its model three times', async () => {
    await paired();
    const run = await asked('Hello?', { agent: 'retrying' });
    await turns.pass(TURNS);
    expect(await world.ending(run)).toEqual({ status: 'completed', error: EXPIRED });
    expect(new Set(world.codes)).toEqual(new Set(['worker-wait-expired']));
    expect(await ledgerOf(run)).toEqual([]);
  });

  test('end a step Weft tries again, whose task says nothing of the first, as maybe sent', async () => {
    const own = await paired();
    const { worker, calls } = await connected(own, async () => {
      // The write of this failure passes. The second task is held before it is taken.
      world.seams.hold('guarded', 'pairing:').release();
      cleanups.push(world.seams.hold('guarded', 'pairing:').release);
      throw new Error('Something else went wrong.');
    });
    const run = await asked();
    await waitUntil(async () => {
      // The engine's timers, as they are once the second before another try is over.
      await world.host().engine.runMaintenance(Date.now() + 1_000);
      const tasks = await tasksOf(world, run);
      return tasks.some(
        ({ state, operationId }) => state === 'queued' && operationId.endsWith(':2'),
      );
    });
    worker[Symbol.dispose]();
    expect(await waitingFor(world, run, 'worker-offline')).toBe(DISCONNECTED_OFFLINE);
    await turns.pass(TURNS);
    expect(await world.ending(run)).toEqual({ status: 'completed', error: LOST });
    expect(calls).toHaveLength(1);
  });
});

/** The Worker and the limit at the same task, at each side of the write that ends it. */
describe('the Worker comes as the ten minutes pass', () => {
  /** A step that is queued, never taken, with its Worker gone. */
  async function left() {
    const { own, worker, calls, answer, run } = await busy();
    worker[Symbol.dispose]();
    answer.release();
    return { own, before: calls, run };
  }

  /** What the host's own cancel does, once `around` lets it. */
  function aroundCancel(
    around: (cancel: () => Promise<string>, run: string | undefined) => Promise<string>,
  ) {
    const { server } = world.host();
    const real = server.cancelQueuedTask.bind(server);
    const spy = spyOn(server, 'cancelQueuedTask').mockImplementation(((
      ...parameters: Parameters<typeof real>
    ) => around(() => real(...parameters), parameters[0])) as typeof real);
    cleanups.push(() => spy.mockRestore());
    return spy;
  }

  test('and takes the task before the write, so the step goes on', async () => {
    const { own, run } = await left();
    const taken = barrier();
    cleanups.push(taken.release);
    const answers: string[] = [];
    const after: { calls?: Call[] } = {};
    aroundCancel(async (cancel, operationId) => {
      if (operationId?.includes(run) === true && after.calls === undefined) {
        const { calls } = await connected(own, async () => {
          await taken.pause();
          return completed('In time.');
        });
        after.calls = calls;
        await taken.entered;
      }
      const answer = await cancel();
      if (operationId?.includes(run) === true) answers.push(answer);
      return answer;
    });
    await turns.pass(TURNS);
    await waitUntil(() => answers.length > 0, { message: 'the limit to ask' });
    expect(answers).toEqual(['held']);
    expect(await shown(world, run)).not.toHaveProperty('waiting');
    taken.release();
    expect(await world.ending(run)).toEqual({ status: 'completed', content: 'In time.' });
    expect(after.calls).toHaveLength(1);
  });

  test('and asks for the task after the write, so nothing is sent', async () => {
    const { own, run } = await left();
    const after: { calls?: Call[] } = {};
    aroundCancel(async (cancel, operationId) => {
      const answer = await cancel();
      if (operationId?.includes(run) === true && after.calls === undefined) {
        expect(answer).toBe('cancelled');
        const { calls } = await connected(own);
        after.calls = calls;
      }
      return answer;
    });
    await turns.pass(TURNS);
    expect(await world.ending(run)).toEqual({ status: 'completed', error: EXPIRED });
    // The Worker is there and takes work, and this step is none of it.
    expect(await world.ending(await asked('A later one?'))).toMatchObject({ content: 'Four.' });
    const given = after.calls!.map(({ operationId }) => operationId ?? '');
    expect(given).not.toEqual([]);
    expect(given.filter((operationId) => operationId.includes(run))).toEqual([]);
    expect(await ledgerOf(run)).toEqual(['terminal']);
  });

  test('and each answer of the cancel is taken for what it says', async () => {
    const { run } = await left();
    const seen: string[] = [];
    const say: (string | Error)[] = [new Error('The planted failure.'), 'held', 'ended'];
    const spy = aroundCancel(async (cancel, operationId) => {
      if (operationId?.includes(run) !== true) return cancel();
      const next = say.shift();
      if (next instanceof Error) throw next;
      const answer = next ?? (await cancel());
      seen.push(answer);
      return answer;
    });
    await turns.pass(TURNS);
    // Each of these leaves the step as it is, and the next turn asks again.
    await turns.pass(2);
    expect(await shown(world, run)).toMatchObject({ waiting: { message: OFFLINE } });
    await turns.pass(1);
    expect(await world.ending(run)).toEqual({ status: 'completed', error: EXPIRED });
    expect(seen).toEqual(['held', 'ended', 'cancelled']);
    const reasons = spy.mock.calls.filter(([id]) => id.includes(run)).map(([, given]) => given);
    expect(new Set(reasons.map(({ onlyIf, reason }) => `${onlyIf} ${reason}`))).toEqual(
      new Set(['never-taken worker-wait-expired']),
    );
  });

  test('and took it and gave it back before the write, so it may have been sent', async () => {
    const { run } = await left();
    const say = ['taken-before'];
    const spy = aroundCancel(async (cancel, operationId) =>
      operationId?.includes(run) === true ? (say.shift() ?? (await cancel())) : cancel(),
    );
    await turns.pass(TURNS);
    expect(await world.ending(run)).toEqual({ status: 'completed', error: LOST });
    const given = spy.mock.calls
      .filter(([id]) => id.includes(run))
      .map(([, condition]) => condition);
    expect(given.slice(0, 2)).toEqual([
      { onlyIf: 'never-taken', reason: 'worker-wait-expired' },
      { onlyIf: 'not-held', reason: 'ambiguous' },
    ]);
  });

  test('and the task is gone, so its workflow ends and it may have been sent', async () => {
    const { run } = await left();
    aroundCancel(async (cancel, operationId) =>
      operationId?.includes(run) === true ? 'not-found' : cancel(),
    );
    await turns.pass(TURNS);
    expect(await world.ending(run)).toEqual({ status: 'completed', error: LOST });
    expect(await outcomeOf(run)).toMatchObject({ status: 'cancelled' });
  });
});

describe('a step that may have been sent never says that nothing was', () => {
  test('when its Worker fails it in the words of the limit', async () => {
    const own = await paired();
    const { calls } = await connected(own, async () => {
      throw new Error('worker-wait-expired');
    });
    const run = await asked();
    await waitUntil(async () => {
      await world.host().engine.runMaintenance(Date.now() + 60_000);
      return world.codes.length > 0;
    });
    expect(await world.ending(run)).toEqual({ status: 'completed', error: LOST });
    expect(world.codes).toEqual(['ambiguous']);
    expect(calls.length).toBeGreaterThan(0);
  });

  test('when the store refuses its answer, and an operator has the task tried again', async () => {
    const own = await paired();
    const answer = barrier();
    cleanups.push(answer.release);
    const { worker, calls } = await connected(own, async () => {
      await answer.pause();
      return completed('The paid answer.');
    });
    const run = await asked();
    await answer.entered;
    // The write that would keep the answer, and nothing else, is refused until Weft gives up.
    const storage = world.storage();
    const commit = storage.conditionalBatch!.bind(storage);
    const refusing = spyOn(storage, 'conditionalBatch').mockImplementation(
      async (conditions, operations) => {
        const ends = operations.some(
          (operation) =>
            operation.type === 'put' &&
            operation.key.startsWith('task-ledger:') &&
            (decode(operation.value) as { state?: string }).state === 'terminal',
        );
        return ends ? false : commit(conditions, operations);
      },
    );
    cleanups.push(() => refusing.mockRestore());
    answer.release();
    const dead = await taskIn(world, run, 'deadLettered');
    refusing.mockRestore();
    worker[Symbol.dispose]();
    await ask(world, 'weft.tasks.deadletters.retry', { operationId: dead.operationId });

    expect(await waitingFor(world, run, 'worker-offline')).toBe(DISCONNECTED_OFFLINE);
    await turns.pass(TURNS);
    expect(await world.ending(run)).toEqual({ status: 'completed', error: LOST });
    expect(calls).toHaveLength(1);
    expect(await ask(world, 'bureau.tasks.explain', { runId: run })).toMatchObject({
      summary: 'The run failed because the answer to its request was lost.',
      cause: { code: 'ambiguous' },
      remediation:
        'The request may have been billed. Check the provider’s usage before running it again.',
    });
  });

  test('when somebody cancels a task its Worker holds, in the words of the limit', async () => {
    const { run, first } = await busy();
    const [held] = await tasksOf(world, first);
    await world.host().server.cancelTask(held!.operationId, 'worker-wait-expired');
    await afterLease(async () => world.codes.length > 0);
    expect(await world.ending(first)).toEqual({ status: 'completed', error: LOST });
    expect(world.codes).toEqual(['ambiguous']);
    expect(await shown(world, run)).toMatchObject({ status: 'working' });
  });
});

/** What is stored for a step that ended for each reason, and what whoever paired the Worker reads. */
const ENDINGS: readonly [WorkerFailureCode, string, string?][] = [
  ['worker-wait-expired', EXPIRED, `${LABEL} didn't connect within 10 minutes. Nothing was sent.`],
  [
    'worker-paired-again',
    'This Worker was paired again. Run the agent again.',
    `${LABEL} was paired again. Run the agent again.`,
  ],
  ['worker-not-paired', "This Worker isn't paired.", `${LABEL} isn't paired.`],
  [
    'worker-owner-unconfirmed',
    "This Worker isn't paired.",
    `Couldn't confirm who ${LABEL} belongs to.`,
  ],
  [
    'worker-not-only-yours',
    "This Worker isn't paired.",
    `Only you can use ${LABEL}, and somebody else's work is in this run.`,
  ],
  [
    'worker-choice-not-offered',
    "This Worker doesn't offer that model on that connection.",
    `${LABEL} doesn't offer that model on that connection.`,
  ],
  [
    'worker-text-only',
    'This Worker can only answer with text.',
    `${LABEL} can only answer with text.`,
  ],
  [
    'worker-refused',
    'The Worker refused this. Nothing was sent.',
    `${LABEL} refused this. Nothing was sent.`,
  ],
  [
    'worker-sign-in',
    "Sign in again on the Worker's computer. Nothing was sent.",
    `Sign in again on ${LABEL}. Nothing was sent.`,
  ],
  [
    'worker-credential-rejected',
    "The provider rejected the Worker's sign-in or key.",
    `The provider rejected the sign-in or key on ${LABEL}.`,
  ],
  [
    'worker-quota',
    "The Worker's account has reached its limit.",
    `The account on ${LABEL} has reached its limit.`,
  ],
  ['ambiguous', LOST],
  ['worker-key-run', KEY_RUN],
];

test.each(ENDINGS)('a run that ended as %s', async (code, everyone, hers = everyone) => {
  const own = await paired();
  const { installationId, connection, billing } = WORKER(own);
  world.around(async ({ runId }) => {
    await world.host().bureau.recordRunWorker(runId!, {
      installationId,
      connection,
      billing,
      reason: code,
    });
    throw Object.assign(new Error(failureText(code)), { name: 'WorkerModelStepError', code });
  });
  const run = await asked();
  // Anybody who may read the run reads what is stored, and she reads the other at each read.
  expect(await world.ending(run)).toEqual({ status: 'completed', error: everyone });
  const { statusMessage } = await shown(world, run);
  expect(JSON.parse(statusMessage!)).toMatchObject({ message: hers });
  const record = JSON.stringify(await world.host().bureau.internals.taskRegistry.record(run));
  expect(record).toContain(everyone);
  expect(record).not.toContain(LABEL);
});

describe('a person cancels the run', () => {
  test('while nothing of its step exists, and it is never sent', async () => {
    const own = await paired();
    const run = await asked();
    await waitingFor(world, run, 'worker-offline');
    await world.host().bureau.tasks.cancel(run);
    expect(await world.ending(run)).toMatchObject({ status: 'cancelled' });
    const after = await shown(world, run);
    expect(after).toMatchObject({ status: 'canceled', worker: WORKER(own) });
    expect(after).not.toHaveProperty('waiting');
    const { calls } = await connected(own);
    expect(await world.ending(await asked('A later one?'))).toMatchObject({ content: 'Four.' });
    expect(calls).toHaveLength(1);
    expect(await outcomeOf(run)).toBeNull();
  });

  test('while its task is queued, and it is never sent', async () => {
    const { answer, calls, first, run } = await busy();
    await world.host().bureau.tasks.cancel(run);
    expect(await world.ending(run)).toMatchObject({ status: 'cancelled' });
    await taskIn(world, run, 'terminal');
    expect(await shown(world, run)).not.toHaveProperty('waiting');
    answer.release();
    expect(await world.ending(first)).toMatchObject({ content: 'Four.' });
    expect(calls).toHaveLength(1);
  });
});

describe('Retry (COR-3702)', () => {
  /** Answers the message that `failed` didn't, and returns the run that does. */
  async function retried(failed: string): Promise<string> {
    const { bureau } = world.host();
    const { contextId } = (await bureau.tasks.get(failed))!;
    await waitUntil(async () => {
      const chat = await bureau.contexts.get(contextId);
      return chat?.metadata['lastRunStatus'] === 'error';
    });
    const { runId } = await bureau.contexts.resumeTurn(contextId, {
      owner: ANONYMOUS_LOCAL_OWNER,
      commandId: `retry:${failed}`,
      runId: failed,
    });
    cleanups.push(() => bureau.tasks.cancel(runId));
    return runId;
  }

  test('of a step that was never sent waits again, and is sent once', async () => {
    const own = await paired();
    const failed = await asked();
    await turns.pass(TURNS);
    expect(await world.ending(failed)).toEqual({ status: 'completed', error: EXPIRED });

    const run = await retried(failed);
    expect(await waitingFor(world, run, 'worker-offline')).toBe(OFFLINE);
    const { calls } = await connected(own);
    expect(await world.ending(run)).toEqual({ status: 'completed', content: 'Four.' });
    expect(calls).toHaveLength(1);
  });

  test('of a step that may have been sent is a second request, and the run said that it may be', async () => {
    const { own, calls, run: failed } = await givenBack();
    await turns.pass(TURNS);
    expect(await world.ending(failed)).toEqual({ status: 'completed', error: LOST });
    expect(calls).toHaveLength(1);

    const again = await connected(own);
    const run = await retried(failed);
    expect(await world.ending(run)).toEqual({ status: 'completed', content: 'Four.' });
    expect(again.calls).toHaveLength(1);
  });

  test('of a workflow’s run, whose step was withdrawn, sends it once', async () => {
    const { own, worker, calls, answer, first } = await busy();
    await ask(world, 'bureau.workflows.create', {
      id: 'saved',
      definition: {
        trigger: { kind: 'manual' },
        steps: [
          {
            kind: 'activity',
            handler: 'agent',
            input: { agent: 'personal', message: 'Write the digest' },
          },
        ],
      },
    });
    const { runId } = await ask(world, 'bureau.workflows.start', { id: 'saved' });
    const stands = async (status: string) =>
      waitUntil(
        async () => {
          const run = await world.host().engine.get(runId);
          return run?.status === status;
        },
        { message: `the run of the workflow to be ${status}` },
      );
    const { tasks } = await ask(world, 'bureau.tasks.list', { parentRunId: runId });
    const [child] = tasks as { id: string }[];
    await taskIn(world, child!.id, 'queued');
    await drain(own);
    await turns.pass(TURNS);
    await stands('failed');
    await drain(own, 'resume');

    await ask(world, 'bureau.workflows.runs.retry', { runId });
    answer.release();
    await stands('completed');
    expect(await world.ending(first)).toMatchObject({ content: 'Four.' });
    worker[Symbol.dispose]();
    // One for the run that kept the Worker busy, and one for the retry.
    expect(calls).toHaveLength(2);
  });
});

/** An installation that never existed. */
const NOWHERE = '99999999-9999-4999-8999-999999999999';

test('a run of an API key says one thing of a Worker that is paired, removed or unknown', async () => {
  const other = await modelWorld({ solo: false, host: { a2aAgents: ['personal'] } });
  cleanups.push(other.close);
  const own = await pairedPeer(other, 'admin', LABEL);
  const removed = await pairedPeer(other, 'admin', LABEL);
  await other.revoke(removed.installationId);
  const held = await modelWorker(other, own);
  cleanups.push(() => held.worker[Symbol.dispose]());

  const told: object[] = [];
  for (const installationId of [own.installationId, removed.installationId, NOWHERE]) {
    other.choose({ ...own, installationId });
    const key = { 'x-api-key': 'admin' };
    const response = await fetch(new URL('/bureau/a2a/personal', other.host().url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'A2A-Version': '1.0', ...key },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'SendMessage',
        params: {
          message: {
            messageId: crypto.randomUUID(),
            role: 'ROLE_USER',
            parts: [{ text: 'Hello?' }],
          },
          configuration: { returnImmediately: true },
        },
      }),
    });
    const { result } = (await response.json()) as { result: { task: { id: string } } };
    const run = result.task.id;
    const ending = await other.ending(run);
    const { statusMessage, ...read } = await shown(other, run, key);
    expect(statusMessage).toContain(KEY_RUN);
    expect(await tasksOf(other, run)).toEqual([]);
    expect(await other.host().engine.get(modelWorkflowId(run, 0))).toBeNull();
    const worker = await other.host().bureau.internals.taskRegistry.workerOf(run);
    told.push({ ending, statusMessage, read, worker });
  }
  expect(told).toEqual(told.map(() => told[0]!));
  expect(told[0]).toMatchObject({
    ending: { status: 'completed', error: KEY_RUN },
    read: { status: 'failed' },
    worker: undefined,
  });
  expect(other.codes).toEqual(told.map(() => 'worker-key-run'));
  expect(held.calls).toEqual([]);
});

test('a restart of the host begins the ten minutes again', async () => {
  const own = createTurns();
  const other = await modelWorld({ timers: own.timers });
  cleanups.push(other.close);
  const peer = await pairedPeer(other, 'local', LABEL);
  other.choose(peer);
  const run = await other.ask();
  await own.pass(MOST);
  await other.restart();
  // The host that stopped ended nothing, and left no timer.
  expect(await waitingFor(other, run, 'worker-offline')).toBe(OFFLINE);
  expect(own.counting()).toBe(1);
  await own.pass(MOST);
  expect(await shown(other, run)).toMatchObject({ waiting: { message: OFFLINE } });
  await own.pass(TURNS - MOST);
  expect(await other.ending(run)).toEqual({ status: 'completed', error: EXPIRED });
  expect(await tasksOf(other, run)).toEqual([]);
});

describe('a restart after which the agent has another Worker', () => {
  /** A step queued for A, whose Worker left, at a host that starts again with the agent on B. */
  async function rebound() {
    const own = createTurns();
    const other = await modelWorld({ timers: own.timers });
    cleanups.push(other.close);
    const a = await pairedPeer(other, 'local', 'Worker A');
    const b = await pairedPeer(other, 'local', 'Worker B');
    other.choose(a);
    const answer = barrier();
    cleanups.push(answer.release);
    const held = await modelWorker(other, a, answer.pause, { concurrency: 1 });
    cleanups.push(() => held.worker[Symbol.dispose]());
    const first = await other.ask();
    await answer.entered;
    const run = await other.ask('And this?');
    await taskIn(other, run, 'queued');
    held.worker[Symbol.dispose]();
    await other.host().bureau.tasks.cancel(first);
    await other.restart(undefined, async () => other.choose(b));
    const { installationId, connection, billing } = WORKER(a);
    return {
      own,
      other,
      a,
      b,
      run,
      named: { installationId, connection, billing },
      recorded: () => other.host().bureau.internals.taskRegistry.workerOf(run),
    };
  }
  const WAITS_FOR_A =
    "Waiting for Worker A. Start the Worker on Interborough's computer. Nothing has been sent.";

  test('a step sent to one that is away ends at its limit, though the other is there', async () => {
    const { own, other, b, run, named, recorded } = await rebound();
    const { worker, calls } = await modelWorker(other, b);
    cleanups.push(() => worker[Symbol.dispose]());
    expect(await waitingFor(other, run, 'worker-offline')).toBe(WAITS_FOR_A);
    expect(await recorded()).toEqual(named);
    await own.pass(TURNS);
    expect(await other.ending(run)).toEqual({ status: 'completed', error: EXPIRED });
    expect(JSON.stringify(await shown(other, run))).toContain("Worker A didn't connect");
    expect(await recorded()).toEqual({ ...named, reason: 'worker-wait-expired' });
    expect(calls).toEqual([]);
  });

  test('a step sent to one that comes back in time is sent once, though the other is away', async () => {
    const { own, other, a, run, named, recorded } = await rebound();
    expect(await waitingFor(other, run, 'worker-offline')).toBe(WAITS_FOR_A);
    await own.pass(MOST);
    const answer = barrier();
    cleanups.push(answer.release);
    const { worker, calls } = await modelWorker(other, a, async () => {
      await answer.pause();
      return completed('From A.');
    });
    cleanups.push(() => worker[Symbol.dispose]());
    await answer.entered;
    // Nobody counts the absence of the other one.
    await waitUntil(() => own.counting() === 0, { message: 'the count to end' });
    expect(await recorded()).toEqual(named);
    answer.release();
    expect(await other.ending(run)).toEqual({ status: 'completed', content: 'From A.' });
    expect(calls).toHaveLength(1);
    expect(await recorded()).toEqual(named);
  });
});

test('no row of the ledger is left that a Worker could take', async () => {
  const left: string[] = [];
  for await (const [key] of world.storage().scan(taskLedgerKey('async-act:v1:model:')))
    left.push(key);
  // Every run of this file is over, or was canceled at the end of its test.
  const states = new Set<string>();
  for (const key of left) {
    const run = /model:(.+):\d+:/u.exec(key)?.[1];
    for (const state of run === undefined ? [] : await ledgerOf(run)) states.add(state);
  }
  expect(states.has('queued')).toBe(false);
});
