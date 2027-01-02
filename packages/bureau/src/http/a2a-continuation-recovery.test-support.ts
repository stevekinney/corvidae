/**
 * COR-3731 — an A2A task whose approved call has settled goes on after its host stops, and reads as
 * working until it does. The stopped host had named the task's next run and saved its record, and had
 * not prepared its workflow. The host that takes over takes that run off the task, which is owed a
 * run again. The tests hold that write, so everything the host does before it has been done.
 *
 * The store is the caller's, so {@link describeContinuationRecovery} holds the same cases for SQLite
 * and for PostgreSQL.
 */
import { createSessionStore, type GenerateFunction } from '@lostgradient/operative';
import { type BatchOperation, type Storage, textValueStore } from '@lostgradient/storage';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import { seamStorage, textOf as writtenText } from '../test/session-input-fixtures.ts';
import {
  CANCELED,
  chargesThenReports,
  cleanUp,
  cleanups,
  COMPLETED,
  gate,
  heldAfterApproval,
  heldTask,
  type Json,
  keptOf,
  nextHost,
  openServed,
  readTask,
  runsOf,
  type Seen,
  type Served,
  settle,
  stateOf,
  statesOf,
  stoppingStore,
  TASK_CONTINUATIONS_METADATA_KEY,
  taskIn,
  textOf,
  WORKING,
} from '../testing/expired-reviews.test-support.ts';

/** A store one test opens, and closes when it is done. */
interface RecoveryStore {
  readonly storage: Storage;
  close(): Promise<void>;
}

/** How far ahead of a stopped host's clock its lease has run out. */
const LEASE_OVER = 60_000;

/** Who takes over, and what that host does first: the sweep of stopped hosts or the continuation. */
const HOSTS = [
  ['a host that starts, whose sweep comes first', { opened: 'after', maintenance: 'automatic' }],
  ['a host that is open, whose sweep comes first', { opened: 'before', maintenance: 'manual' }],
  [
    'a host that is open, whose continuation comes first',
    { opened: 'before', maintenance: 'automatic' },
  ],
] as const;
type Host = (typeof HOSTS)[number][1];

/** Whether a write saves the record of a run that goes on with the task `id`. */
const savesNextRecord = (id: string) => (written: string) =>
  written.includes('bureau-task:v1:') &&
  written.includes(`"a2aTask":"${id}"`) &&
  !written.includes(`"taskId":"${id}"`);

/** Whether a write says that a task is owed its run. */
const owesTheRun = (operations: readonly BatchOperation[]): boolean =>
  operations.some((operation) => {
    const text = writtenText(operation);
    return text.includes(TASK_CONTINUATIONS_METADATA_KEY) && text.includes('"state":"owed"');
  });

/** What an agent reads when nothing says that the conversation still ends in its call's result. */
const REMINDER = 'A tool call you made earlier has its result.';

/** Whether a write leaves a continuation in `state`, and in nothing the process `not` holds. */
const continues =
  (state: 'starting' | 'owed', not: string, also = '') =>
  (operations: readonly BatchOperation[]): boolean =>
    operations.some((operation) => {
      const text = writtenText(operation);
      return (
        text.includes(TASK_CONTINUATIONS_METADATA_KEY) &&
        text.includes(`"state":"${state}"`) &&
        !text.includes(`"process":"${not}"`) &&
        text.includes(also)
      );
    });

/** Whether a write prepares the workflow of a run other than `id`. */
const preparesNext =
  (id: string) =>
  (operations: readonly BatchOperation[]): boolean =>
    operations.some(
      (operation) =>
        /^wf:[^:]+$/.test(operation.key) &&
        !operation.key.includes(id) &&
        writtenText(operation).includes('pending'),
    );

type Match = (operations: readonly BatchOperation[]) => boolean;

/** Whether a key is that of the command which starts the run that goes on with a task. */
const isTheCommand = (key: string): boolean =>
  key.startsWith('command-ledger:v1:entry:') && key.includes('review-continuation');

/** Whether a write claims the command, or records what its run came to. */
const savesTheCommand =
  (state: 'pending' | 'completed'): Match =>
  (operations) =>
    operations.some(
      (operation) =>
        isTheCommand(operation.key) && writtenText(operation).includes(`"state":"${state}"`),
    );

/** Whether a write leaves a continuation in `state`, whoever holds it. */
const leaves =
  (state: 'starting' | 'started' | 'failed'): Match =>
  (operations) =>
    operations.some((operation) => {
      const text = writtenText(operation);
      return text.includes(TASK_CONTINUATIONS_METADATA_KEY) && text.includes(`"state":"${state}"`);
    });

/** Whether a write says who shaped a run, which comes after the claim and before the run is named. */
const savesContributors: Match = (operations) =>
  operations.some(({ key }) => key.startsWith('bureau-run-contributors:v1:'));

/** Whether a write launches a prepared workflow. */
const launches: Match = (operations) =>
  operations.some(({ key, type }) => type === 'put' && key.startsWith('wf-idx-status:running:'));

/** The task once it has ended on `host`, whose passes a test runs where a host's come with time. */
async function endedOn(host: Pick<Served, 'bureau' | 'rpc'>, id: string): Promise<Json> {
  let task: Json;
  await waitUntil(
    async () => {
      await host.bureau.maintain();
      task = await readTask(host, id);
      // Another host reads the answer of a task that went on from the history of its last run, which
      // is written after the run's end is recorded, so it may read the end first.
      if (task.status.state === COMPLETED) return textOf(task) !== undefined;
      return task.status.state !== WORKING;
    },
    { message: 'the task to end' },
  );
  expect(task.status.state).toBe(COMPLETED);
  return task;
}

/** The task reads the same end on every host, and nothing of it happened twice. */
async function answeredOnce(
  hosts: ReadonlyArray<Pick<Served, 'bureau' | 'rpc' | 'world'>>,
  { id, contextId, seen }: { id: string; contextId: string; seen: Seen },
): Promise<void> {
  for (const host of hosts) {
    expect(textOf(await endedOn(host, id))).toBe('It ended as success.');
    expect(host.world.charges).toEqual([]);
    expect(await runsOf(host, contextId)).toHaveLength(2);
    expect(await keptOf(host, contextId, id)).not.toHaveProperty('neverBegan');
  }
  expect(seen).toHaveLength(1);
}

/** What the store holds under `prefix`, as text. */
async function storedUnder(storage: Storage, prefix: string): Promise<string> {
  const decoder = new TextDecoder();
  const found: string[] = [];
  for await (const [key, value] of storage.scan(prefix)) {
    found.push(`${key} ${decoder.decode(value)}`);
  }
  return found.join('\n');
}

/** The runs that the store says go on with the task `id`. */
async function runsOfTask(storage: Storage, contextId: string, id: string): Promise<string[]> {
  const session = await createSessionStore(textValueStore(storage)).load(contextId);
  return (session!.metadata[TASK_CONTINUATIONS_METADATA_KEY] as Json)[id].runs;
}

/** Registers every case under `label`, each over a store of its own from `openStore`. */
export function describeContinuationRecovery(label: string, openStore: () => RecoveryStore): void {
  afterEach(cleanUp);

  /** A task whose host made the approved call and stopped once it had saved the next run's record. */
  async function leftStarting(before: (storage: Storage) => Promise<void> = async () => undefined) {
    const opened = openStore();
    cleanups.push(() => opened.close());
    const store = stoppingStore(opened.storage);
    const first = await openServed({ storage: store.storage, generate: chargesThenReports() });
    const { id, contextId, review } = await heldTask(first);
    await before(store.shared);
    const stopped = store.leaveAfter(savesNextRecord(id));
    await settle(first, review, 'approved');
    await stopped;
    expect(first.world.charges).toEqual([4242]);
    const { process: stoppedProcess } = await keptOf(first, contextId, id);
    return { id, contextId, shared: store.shared, stoppedProcess };
  }

  /**
   * A task whose host makes the approved call and stalls at the first write that `held` matches. Its
   * lease runs out for whoever opens `shared` after it, and it goes on once the write is released.
   */
  async function stalledAt(held: (id: string) => Match) {
    const store = openStore();
    cleanups.push(() => store.close());
    const seen: Seen = [];
    const slow = seamStorage(store.storage);
    const first = await openServed({ storage: slow.storage, generate: chargesThenReports(seen) });
    const { id, contextId, review } = await heldTask(first);
    const write = slow.holdWrite(held(id));
    cleanups.push(() => write.release());
    await settle(first, review, 'approved');
    await write.reached;
    const { process, runs } = await keptOf(first, contextId, id);
    return { id, contextId, shared: store.storage, seen, slow, first, write, process, runs };
  }

  /** The next host over `shared`, held at the first write that `held` matches. */
  async function nextHeldAt(shared: Storage, seen: Seen, held: Match, ahead = LEASE_OVER) {
    const seam = seamStorage(shared);
    const write = seam.holdWrite(held);
    const host = await nextHost(seam.storage, { generate: chargesThenReports(seen) }, ahead);
    cleanups.push(() => write.release());
    await write.reached;
    return { host, write };
  }

  /**
   * {@link leftStarting}, then a second host that stops once it has taken the start over
   * (`'starting'`) or has taken the run off the task (`'owed'`). `rewrite` changes what it left of
   * the continuation. `host.start` opens the one that goes on.
   */
  async function stoppedAgain(
    state: 'starting' | 'owed' = 'owed',
    rewrite: (kept: Json) => Json = (kept) => kept,
    before?: (storage: Storage) => Promise<void>,
  ) {
    const { id, contextId, shared, stoppedProcess } = await leftStarting(before);
    const store = stoppingStore(shared);
    const stopped = store.leaveAfter(
      (written) =>
        written.includes(TASK_CONTINUATIONS_METADATA_KEY) &&
        written.includes(`"state":"${state}"`) &&
        !written.includes(`"process":"${stoppedProcess}"`),
    );
    const second = await nextHost(store.storage, { generate: chargesThenReports() });
    await stopped;
    const taken = await keptOf(second, contextId, id);
    const seen: Seen = [];
    const shown: unknown[] = [];
    let served: Omit<Served, 'reopen'> | undefined;
    return {
      id,
      contextId,
      shared,
      seen,
      taken,
      host: {
        shown,
        served: () => served!,
        async start() {
          await createSessionStore(textValueStore(shared)).update(contextId, (session) => ({
            ...session!,
            metadata: {
              ...session!.metadata,
              [TASK_CONTINUATIONS_METADATA_KEY]: { [id]: rewrite(taken) },
            },
          }));
          const reports = chargesThenReports(seen);
          const generate: GenerateFunction = async (context) => {
            const last = context.conversation.getMessages().at(-1);
            shown.push(last);
            if (last?.toolResult !== undefined) return reports(context);
            return { content: 'Gone on.', toolCalls: [] };
          };
          // The second host's lease has run out as well.
          served = await nextHost(shared, { generate }, 2 * LEASE_OVER);
        },
      },
    };
  }

  /** {@link leftStarting}, with the next host about to take the run that never began off the task. */
  async function takenOver({ opened, maintenance }: Host) {
    const seen: Seen = [];
    let seam: ReturnType<typeof seamStorage> | undefined;
    const open = (storage: Storage, ahead: number) => {
      seam = seamStorage(storage);
      return nextHost(
        seam.storage,
        {
          generate: chargesThenReports(seen),
          ...(maintenance === 'manual' ? { bureauOptions: { maintenance } } : {}),
        },
        ahead,
      );
    };
    let host: Omit<Served, 'reopen'> | undefined;
    const left = await leftStarting(async (storage) => {
      if (opened === 'before') host = await open(storage, 0);
    });
    let maintained: Promise<unknown> = Promise.resolve();
    let withdrawal: ReturnType<ReturnType<typeof seamStorage>['holdWrite']>;
    if (host === undefined) {
      const starting = seamStorage(left.shared);
      withdrawal = starting.holdWrite(owesTheRun);
      host = await open(starting.storage, LEASE_OVER);
    } else {
      withdrawal = seam!.holdWrite(owesTheRun);
      host.world.runtime.moveTo(LEASE_OVER);
      maintained = host.bureau.maintain();
    }
    // A host waits for its writes as it closes, so a held one goes on first.
    cleanups.push(() => withdrawal.release());
    await withdrawal.reached;
    return {
      ...left,
      host,
      seen,
      async goOn() {
        withdrawal.release();
        await maintained;
      },
    };
  }

  describe(`a task whose approved call has settled, on ${label}`, () => {
    for (const [name, host] of HOSTS) {
      it(`goes on in ${name}, and reads as working until then`, async () => {
        const task = await takenOver(host);
        expect(await stateOf(task.host, task.id)).toBe(WORKING);
        const streamed = await task.host.follow('SubscribeToTask', { id: task.id });
        await waitUntil(() => statesOf(streamed).length > 0, { message: 'the stream to begin' });
        await task.goOn();

        expect(textOf(await taskIn(task.host, task.id, COMPLETED))).toBe('It ended as success.');
        await waitUntil(() => statesOf(streamed).some((state) => state !== WORKING), {
          message: 'the end to be streamed',
        });
        expect(statesOf(streamed).filter((state) => state !== WORKING)).toEqual([COMPLETED]);
        expect(task.seen).toHaveLength(1);
        expect(task.host.world.charges).toEqual([]);
        expect(await runsOf(task.host, task.contextId)).toHaveLength(2);
        // Nobody is told of a failure, now or by a host that starts later.
        expect(await storedUnder(task.shared, '')).not.toContain('owner-lost');
      });
    }

    it('goes on once when two hosts start at the same time', async () => {
      const { id, contextId, shared } = await leftStarting();
      const seen: Seen = [];
      const options = { generate: chargesThenReports(seen) };
      const hosts = await Promise.all([nextHost(shared, options), nextHost(shared, options)]);
      await answeredOnce(hosts, { id, contextId, seen });
    });

    for (const [held, state] of [
      ['takes the start over', 'starting'],
      ['takes the run that never began off the task', 'owed'],
    ] as const) {
      it(`goes on once when a second host starts as the first ${held}`, async () => {
        const { id, contextId, shared, stoppedProcess } = await leftStarting();
        const seen: Seen = [];
        const options = { generate: chargesThenReports(seen) };
        const seam = seamStorage(shared);
        const write = seam.holdWrite(continues(state, stoppedProcess));
        const one = await nextHost(seam.storage, options);
        cleanups.push(() => write.release());
        await write.reached;
        const two = await nextHost(shared, options);
        if (state === 'starting') {
          // Nobody has the start yet, so the second host takes it, and the first finds it gone.
          await endedOn(two, id);
        } else {
          await two.bureau.maintain();
          expect(await stateOf(two, id)).toBe(WORKING);
          expect(seen).toEqual([]);
        }
        write.release();
        await answeredOnce([one, two], { id, contextId, seen });
      });
    }

    it('goes on from the call’s result in a host that did not take the run off', async () => {
      const { id, contextId, shared, stoppedProcess } = await leftStarting();
      const seen: Seen = [];
      const options = { generate: chargesThenReports(seen) };
      const seam = seamStorage(shared);
      const intent = seam.holdWrite(continues('owed', stoppedProcess, '"process":'));
      const one = await nextHost(seam.storage, options);
      cleanups.push(() => intent.release());
      await intent.reached;
      const two = await nextHost(shared, options);
      await endedOn(two, id);
      intent.release();
      await answeredOnce([one, two], { id, contextId, seen });
    });

    it('goes on from the call’s result when the host that took the run off stops', async () => {
      const { host, id, contextId, shared, seen, taken } = await stoppedAgain();
      expect(taken).toEqual({ runs: [], state: 'owed', neverBegan: expect.any(String) });
      await host.start();
      await answeredOnce([host.served()], { id, contextId, seen });
      expect(JSON.stringify(host.shown)).not.toContain(REMINDER);
      // The record of the run that never began is still there, and ends as nobody's failure.
      expect(await storedUnder(shared, '')).not.toContain('owner-lost');
    });

    it('ends as canceled with a run off it whose record is still there', async () => {
      let host: Omit<Served, 'reopen'> | undefined;
      const { id, shared, taken } = await stoppedAgain('owed', undefined, async (storage) => {
        const bureauOptions = { maintenance: 'manual' } as const;
        host = await nextHost(storage, { generate: chargesThenReports(), bureauOptions }, 0);
      });
      const answer = await host!.rpc('CancelTask', { id });
      expect(answer.result?.status.state).toBe(CANCELED);
      host!.world.runtime.moveTo(2 * LEASE_OVER);
      await host!.bureau.maintain();

      const record = await host!.bureau.internals.taskRegistry.record(taken.neverBegan);
      expect(record?.settled?.status).toBe('canceled');
      expect(await stateOf(host!, id)).toBe(CANCELED);
      expect(await storedUnder(shared, '')).not.toContain('owner-lost');
    });

    it('goes on from the call’s result when the host that took the start over stops', async () => {
      const { host, id, contextId, seen, taken } = await stoppedAgain('starting');
      expect(taken).toEqual({
        runs: [expect.any(String)],
        state: 'starting',
        process: expect.any(String),
      });
      await host.start();
      await answeredOnce([host.served()], { id, contextId, seen });
      expect(JSON.stringify(host.shown)).not.toContain(REMINDER);
    });

    it('is told that the call has its result when nothing is kept of the run that never began', async () => {
      // A host that does not know the field leaves it out.
      const { host, id, contextId } = await stoppedAgain(
        'owed',
        ({ neverBegan: _left, ...kept }) => kept,
      );
      await host.start();
      expect(textOf(await endedOn(host.served(), id))).toBe('Gone on.');
      const { runs } = await keptOf(host.served(), contextId, id);
      expect(runs).toHaveLength(1);
      expect(host.shown).toHaveLength(1);
      expect(JSON.stringify(host.shown)).toContain(REMINDER);
      expect(host.served().world.charges).toEqual([]);
    });

    for (const [held, state] of [
      ['before the next host takes the start over', 'starting'],
      ['before the next host takes the run off', 'owed'],
    ] as const) {
      it(`goes on once when a host that only stalled launches the run ${held}`, async () => {
        const stalled = await stalledAt(preparesNext);
        const { id, contextId, shared, seen, first, process, runs } = stalled;
        const taking = continues(state, process);
        const { host: next, write } = await nextHeldAt(shared, seen, taking);
        stalled.write.release();
        // The launch is the first host's while it holds the start, and nobody's once it is taken.
        let ended: string | undefined;
        await waitUntil(
          async () => {
            const workflow = await first.bureau.durableEngine()!.get(runs[0]);
            ended = workflow?.status;
            return ended === 'completed' || ended === 'cancelled';
          },
          { message: 'the stalled run to end' },
        );
        expect(ended).toBe(state === 'starting' ? 'completed' : 'cancelled');
        expect(seen).toHaveLength(state === 'starting' ? 1 : 0);
        write.release();

        await answeredOnce([next], { id, contextId, seen });
        expect(first.world.charges).toEqual([4242]);
        const kept = await runsOf(next, contextId);
        expect(kept.includes(runs[0])).toBe(state === 'starting');
      });
    }

    for (const [held, match] of [
      ['claims the command', savesTheCommand('pending')],
      ['names the run', leaves('starting')],
    ] as const) {
      it(`goes on in the next host when a host that stalled as it ${held} wakes`, async () => {
        const stalled = await stalledAt(() => match);
        const { id, contextId, shared, seen, first, process } = stalled;
        const naming = continues('starting', process);
        const { host: next, write } = await nextHeldAt(shared, seen, naming);
        const taken = await keptOf(next, contextId, id);
        expect(taken).toEqual({ runs: [], state: 'owed', process: expect.any(String) });
        expect(taken.process).not.toBe(process);

        // The first host finds that the start is no longer its own, and changes nothing.
        stalled.write.release();
        await quietFor(200);
        expect(await keptOf(next, contextId, id)).toEqual(taken);
        write.release();

        await answeredOnce([next], { id, contextId, seen });
        expect(textOf(await endedOn(first, id))).toBe('It ended as success.');
        expect(first.world.charges).toEqual([4242]);
      });
    }

    it('goes on when a host that stalled wakes to a command whose run is off the task', async () => {
      const stalled = await stalledAt(() => savesTheCommand('pending'));
      const { id, contextId, shared, seen } = stalled;
      const store = stoppingStore(shared);
      const stopped = store.leaveAfter(savesNextRecord(id));
      const second = await nextHost(store.storage, { generate: chargesThenReports() });
      await stopped;
      const { runs } = await keptOf(second, contextId, id);
      const removes: Match = (operations) =>
        operations.some(
          ({ key, type }) => type === 'delete' && key === `bureau-task:v1:${runs[0]}`,
        );
      const third = await nextHeldAt(shared, seen, removes, 2 * LEASE_OVER);

      // The command still names the run that never began, and so does its record.
      stalled.write.release();
      await quietFor(200);
      expect(await keptOf(third.host, contextId, id)).toEqual({
        runs: [],
        state: 'owed',
        neverBegan: runs[0],
      });
      third.write.release();
      await answeredOnce([third.host], { id, contextId, seen });
    });

    it('goes on when the next host finds the command claimed by a host that names no run', async () => {
      const stalled = await stalledAt(() => savesTheCommand('pending'));
      const { id, contextId, shared, seen, slow } = stalled;
      const seam = seamStorage(shared);
      // The next host reads the command to give up an old claim, and again to make its own.
      let reads = 0;
      const claim = seam.holdRead((key) => isTheCommand(key) && (reads += 1) === 2);
      const next = await nextHost(seam.storage, { generate: chargesThenReports(seen) });
      cleanups.push(() => claim.release());
      await claim.reached;
      const claimed = slow.holdWrite(savesContributors);
      cleanups.push(() => claimed.release());
      stalled.write.release();
      await claimed.reached;

      claim.release();
      await quietFor(200);
      expect(await keptOf(next, contextId, id)).toMatchObject({ runs: [], state: 'owed' });
      claimed.release();
      await answeredOnce([next], { id, contextId, seen });
    });

    it('keeps the run that a host which only stalled launches as the start is taken over', async () => {
      const stalled = await stalledAt(preparesNext);
      const { id, contextId, shared, seen, slow, first, process, runs } = stalled;
      const { host: next, write } = await nextHeldAt(shared, seen, continues('starting', process));
      const recorded = slow.holdWrite(leaves('started'));
      cleanups.push(() => recorded.release());
      stalled.write.release();
      await recorded.reached;
      // The run ends before the next host reads it: until then, an engine by whose clock the first
      // host's claim has run out may take the run up as well.
      await waitUntil(
        async () => {
          const workflow = await first.bureau.durableEngine()!.get(runs[0]);
          return workflow?.status === 'completed';
        },
        { message: 'the stalled run to end' },
      );
      write.release();

      let kept: Json;
      await waitUntil(
        async () => {
          kept = await keptOf(next, contextId, id);
          return kept.state === 'started';
        },
        { message: 'the start to be recorded' },
      );
      expect(kept.runs).toEqual(runs);
      recorded.release();
      await answeredOnce([next], { id, contextId, seen });
      expect(await runsOf(next, contextId)).toContain(runs[0]);
    });

    it('goes on when a host that only stalled prepares the run as the start is taken over', async () => {
      const stalled = await stalledAt(preparesNext);
      const { id, contextId, shared, seen, slow, process, runs } = stalled;
      const { host: next, write } = await nextHeldAt(shared, seen, continues('starting', process));
      // The first host stalls again, ahead of the launch and of saying that it started the run.
      const launch = slow.holdWrite(launches);
      const recorded = slow.holdWrite(leaves('started'));
      cleanups.push(() => {
        launch.release();
        recorded.release();
      });
      stalled.write.release();
      await launch.reached;
      write.release();
      // No pass of the host's is needed: whoever took the start over cancels what was prepared.
      await waitUntil(
        async () => {
          const workflow = await next.bureau.durableEngine()!.get(runs[0]);
          return workflow?.status === 'cancelled';
        },
        { message: 'the prepared run to be canceled' },
      );

      await answeredOnce([next], { id, contextId, seen });
      expect(await runsOf(next, contextId)).not.toContain(runs[0]);
      launch.release();
      recorded.release();
      await answeredOnce([next], { id, contextId, seen });
    });

    for (const [held, state] of [
      ['takes the start over', 'starting'],
      ['takes the run off', 'owed'],
    ] as const) {
      it(`is left to the third host when the second stalls as it ${held}`, async () => {
        const { id, contextId, shared, stoppedProcess } = await leftStarting();
        const seen: Seen = [];
        const second = await nextHeldAt(shared, seen, continues(state, stoppedProcess));
        const takesOff = continues('owed', stoppedProcess);
        const third = await nextHeldAt(shared, seen, takesOff, 2 * LEASE_OVER);
        const taken = await keptOf(third.host, contextId, id);
        expect(taken).toMatchObject({ state: 'starting', process: expect.any(String) });

        second.write.release();
        await quietFor(200);
        expect(await keptOf(third.host, contextId, id)).toEqual(taken);
        third.write.release();
        await answeredOnce([second.host, third.host], { id, contextId, seen });
      });
    }

    it('is told that the call has its result when its run was launched, and stopped as its host closed', async () => {
      const turn = gate();
      const opened = openStore();
      cleanups.push(() => opened.close());
      const seam = seamStorage(opened.storage);
      const first = await openServed({
        storage: seam.storage,
        generate: heldAfterApproval(turn.opened),
      });
      const { id, contextId, review } = await heldTask(first);
      // A run whose receipt is refused is stopped, and takes its task with it while the host is open.
      // The receipt is refused once the run has launched: a stop that came first would prevent that.
      const launched = seam.awaitWriteCommitted(launches);
      const receipt = seam.holdWrite(savesTheCommand('completed'));
      cleanups.push(() => receipt.release());
      seam.failWrites(savesTheCommand('completed'), new Error('The store refused this write.'));
      const failing = seam.holdWrite(leaves('failed'));
      cleanups.push(() => failing.release());
      await settle(first, review, 'approved');
      await receipt.reached;
      await launched;
      receipt.release();
      await failing.reached;
      const closed = first.bureau.shutdown();
      const sessions = createSessionStore(textValueStore(opened.storage));
      // Another write to the session comes first, so this one is judged again by a host that closes.
      await sessions.update(contextId, (session) => ({
        ...session!,
        metadata: { ...session!.metadata, seen: true },
      }));
      failing.release();
      turn.open();
      await closed;
      const session = await sessions.load(contextId);
      expect(session!.metadata[TASK_CONTINUATIONS_METADATA_KEY]).toEqual({
        [id]: { runs: [], state: 'owed' },
      });

      const shown: unknown[] = [];
      const next = await nextHost(opened.storage, {
        generate: async ({ conversation }) => {
          shown.push(conversation.getMessages().at(-1));
          return { content: 'Gone on.', toolCalls: [] };
        },
      });
      expect(textOf(await endedOn(next, id))).toBe('Gone on.');
      expect(await runsOf(next, contextId)).toHaveLength(2);
      expect(JSON.stringify(shown)).toContain(REMINDER);
      expect(next.world.charges).toEqual([]);
    });

    /**
     * What a host from before COR-3731 leaves of a run it took off its task: the workflow is
     * canceled, the record is gone, and the command still names the run, which nothing else does.
     */
    async function leftByAnOlderHost(after: (id: string) => (written: string) => boolean) {
      const opened = openStore();
      cleanups.push(() => opened.close());
      const store = stoppingStore(opened.storage);
      const first = await openServed({ storage: store.storage, generate: chargesThenReports() });
      const { id, contextId, review } = await heldTask(first);
      store.hold((written) => /^wf-idx-status:running:/m.test(written));
      const stopped = store.leaveAfter(after(id));
      await settle(first, review, 'approved');
      await stopped;
      const { process, runs } = await keptOf(first, contextId, id);

      const second = stoppingStore(store.shared);
      const taken = second.leaveAfter(
        (written) =>
          written.includes(TASK_CONTINUATIONS_METADATA_KEY) &&
          written.includes('"state":"owed"') &&
          !written.includes(`"process":"${process}"`),
      );
      const host = await nextHost(second.storage, { generate: chargesThenReports() });
      await taken;
      const workflow = await host.bureau.durableEngine()!.get(runs[0]);
      expect(workflow).toMatchObject({ status: 'cancelled' });
      expect(workflow!.startedAt).toBeUndefined();

      await createSessionStore(textValueStore(store.shared)).update(contextId, (session) => ({
        ...session!,
        metadata: {
          ...session!.metadata,
          [TASK_CONTINUATIONS_METADATA_KEY]: { [id]: { runs: [], state: 'owed' } },
        },
      }));
      for await (const [key] of store.shared.scan('bureau-task')) {
        if (key.includes(runs[0])) await store.shared.delete(key);
      }
      const commands = await storedUnder(store.shared, 'command-ledger:v1:entry:');
      expect(commands).toContain(`"runId":"${runs[0]}"`);
      return { id, contextId, shared: store.shared, run: String(runs[0]) };
    }

    it.each([
      [
        'pending',
        (id: string) => (written: string) =>
          /^wf:[^: ]+ .*pending/m.test(written) && !written.includes(`wf:${id}`),
      ],
      [
        'completed',
        () => (written: string) =>
          written.includes('command-ledger:v1:entry:') &&
          written.includes('review-continuation') &&
          written.includes('"state":"completed"'),
      ],
    ] as const)(
      'gives up a %s command that names a run without a record, whose workflow never began',
      async (_state, after) => {
        const { id, contextId, shared, run } = await leftByAnOlderHost(after);
        const shown: unknown[] = [];
        const host = await nextHost(
          shared,
          {
            generate: async ({ conversation }) => {
              shown.push(conversation.getMessages().at(-1));
              return { content: 'Gone on.', toolCalls: [] };
            },
          },
          2 * LEASE_OVER,
        );
        expect(textOf(await endedOn(host, id))).toBe('Gone on.');
        const { runs } = await keptOf(host, contextId, id);
        expect(runs).toHaveLength(1);
        expect(runs).not.toContain(run);
        expect(shown).toHaveLength(1);
        expect(JSON.stringify(shown)).toContain(REMINDER);
        expect(host.world.charges).toEqual([]);
      },
    );

    for (const [name, { opened, maintenance }] of HOSTS) {
      it(`never says of an external agent’s run that it never began, in ${name}`, async () => {
        const written: string[] = [];
        const watched = (storage: Storage): Storage => {
          const seam = seamStorage(storage);
          void seam.holdWrite((operations) => {
            written.push(...operations.map(writtenText));
            return false;
          });
          return seam.storage;
        };
        const options = { generate: chargesThenReports(), bureauOptions: { maintenance } };
        let host: Omit<Served, 'reopen'> | undefined;
        const { id, contextId, shared } = await leftStarting(async (storage) => {
          if (opened === 'before') host = await nextHost(watched(storage), options, 0);
        });
        const [run] = (await runsOfTask(shared, contextId, id)) as [string];
        const key = `bureau-task:v1:${run}`;
        const record = JSON.parse(new TextDecoder().decode((await shared.get(key))!));
        // Nothing but its record says that a run is an external agent's.
        await shared.put(
          key,
          new TextEncoder().encode(JSON.stringify({ ...record, external: true })),
        );
        if (host === undefined) host = await nextHost(watched(shared), options);
        else host.world.runtime.moveTo(LEASE_OVER);

        await waitUntil(
          async () => {
            await host!.bureau.maintain();
            return (await stateOf(host!, id)) !== WORKING;
          },
          { message: 'the task to end' },
        );
        expect(
          written.filter((text) => text.includes(TASK_CONTINUATIONS_METADATA_KEY)),
        ).not.toEqual([]);
        expect(written.join('\n')).not.toContain('"neverBegan"');
      });
    }

    it('ends as canceled when it is canceled before it goes on', async () => {
      const task = await takenOver({ opened: 'before', maintenance: 'manual' });
      const answer = await task.host.rpc('CancelTask', { id: task.id });
      expect(answer.result?.status.state).toBe(CANCELED);
      await task.goOn();
      await task.host.bureau.maintain();

      expect(await stateOf(task.host, task.id)).toBe(CANCELED);
      const { taskRegistry } = task.host.bureau.internals;
      const runs = await runsOf(task.host, task.contextId);
      for (const run of runs) {
        const record = await taskRegistry.record(run);
        expect(record?.settled?.status).toBe(run === task.id ? 'completed' : 'canceled');
      }
      expect(task.seen).toEqual([]);
      expect(await storedUnder(task.shared, '')).not.toContain('owner-lost');
    });
  });
}
