/**
 * What becomes of an A2A task when the store refuses a write while the task's next run starts. The
 * run may be going all the same, so what the task reads is judged by the run, not by the error.
 */
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';

import { BureauError } from '../bureau-errors.ts';
import {
  CANCELED,
  chargesThenReports,
  cleanUp,
  cleanups,
  COMPLETED,
  FAILED,
  gate,
  heldAfterApproval,
  heldTask,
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

afterEach(cleanUp);

const ANSWER = 'It ended as success.';
const recordsTheStart = (written: string) => written.includes('"state":"started"');

/** The runs of the context that have no end recorded. */
async function goingIn(served: Pick<Served, 'bureau'>, contextId: string): Promise<string[]> {
  const going: string[] = [];
  for (const runId of await runsOf(served, contextId)) {
    const record = await served.bureau.internals.taskRegistry.record(runId);
    if (record !== undefined && record.settled === undefined) going.push(runId);
  }
  return going;
}

describe('a run that launched before the store refused to record its start', () => {
  for (const times of [1, 4]) {
    it(`stays the task’s own when ${times === 1 ? 'one write is' : 'several writes are'} refused`, async () => {
      const store = stoppingStore();
      const turn = gate();
      cleanups.push(() => turn.open());
      const seen: Seen = [];
      const served = await openServed({
        storage: store.storage,
        generate: heldAfterApproval(turn.opened, seen),
      });
      const { id, contextId, review } = await heldTask(served);
      const read = await served.follow('SubscribeToTask', { id });
      store.refuse(recordsTheStart, times);
      await settle(served, review, 'approved');
      await waitUntil(
        async () => {
          await served.bureau.maintain();
          expect(await stateOf(served, id)).toBe(WORKING);
          return store.stillRefused() === 0;
        },
        { message: 'every refusal to be spent' },
      );
      await served.bureau.maintain();
      expect(await stateOf(served, id)).toBe(WORKING);
      expect(await goingIn(served, contextId)).toHaveLength(1);

      turn.open();
      expect(textOf(await taskIn(served, id, COMPLETED))).toBe(ANSWER);
      expect(await runsOf(served, contextId)).toHaveLength(2);
      expect(seen).toHaveLength(1);
      await waitUntil(() => statesOf(read).includes(COMPLETED), { message: 'the end to be read' });
      expect(statesOf(read).filter((state) => state !== WORKING)).toEqual([COMPLETED]);
    });
  }

  it('is found by the next host, which starts no other', async () => {
    const store = stoppingStore();
    const turn = gate();
    cleanups.push(() => turn.open());
    let turns = 0;
    const held = heldAfterApproval(turn.opened);
    const first = await openServed({
      storage: store.storage,
      generate: async (context) => {
        turns += 1;
        return held(context);
      },
    });
    const { id, contextId, review } = await heldTask(first);
    store.refuse(recordsTheStart, Number.POSITIVE_INFINITY);
    await settle(first, review, 'approved');
    await waitUntil(() => turns === 2, { message: 'the next run to take its turn' });
    const runs = await runsOf(first, contextId);
    expect(runs).toHaveLength(2);
    store.leave();

    const seen: Seen = [];
    const next = await nextHost(store.shared, { generate: chargesThenReports(seen) });
    await next.bureau.maintain();
    expect(textOf(await taskIn(next, id, COMPLETED))).toBe(ANSWER);
    expect(await runsOf(next, contextId)).toEqual(runs);
    expect(seen).toHaveLength(1);
  });

  it('answers for the task when it ends before its start is recorded', async () => {
    const store = stoppingStore();
    const seen: Seen = [];
    const served = await openServed({
      storage: store.storage,
      generate: chargesThenReports(seen),
    });
    const { id, contextId, review } = await heldTask(served);
    const read = await served.follow('SubscribeToTask', { id });
    store.refuse(recordsTheStart, Number.POSITIVE_INFINITY);
    await settle(served, review, 'approved');
    await waitUntil(
      async () => {
        const going = await goingIn(served, contextId);
        return seen.length === 1 && going.length === 0;
      },
      { message: 'the next run to end' },
    );
    const session = await served.bureau.internals.sessionStore!.load(contextId);
    expect(session!.metadata[TASK_CONTINUATIONS_METADATA_KEY]).toMatchObject({
      [id]: { state: 'starting' },
    });
    // It is the task's own already, whatever its start is recorded as.
    expect(textOf(await readTask(served, id))).toBe(ANSWER);

    store.refuse(() => false);
    await served.bureau.maintain();
    expect(textOf(await taskIn(served, id, COMPLETED))).toBe(ANSWER);
    expect(await runsOf(served, contextId)).toHaveLength(2);
    expect(seen).toHaveLength(1);
    await waitUntil(() => statesOf(read).includes(COMPLETED), { message: 'the end to be read' });
    expect(statesOf(read).filter((state) => state !== WORKING)).toEqual([COMPLETED]);
  });

  it('is stopped when the caller cancels the task meanwhile', async () => {
    const store = stoppingStore();
    const turn = gate();
    cleanups.push(() => turn.open());
    const seen: Seen = [];
    const served = await openServed({
      storage: store.storage,
      generate: heldAfterApproval(turn.opened, seen),
    });
    const { id, contextId, review } = await heldTask(served);
    const start = store.hold(recordsTheStart);
    await settle(served, review, 'approved');
    await start.reached;
    await served.rpc('CancelTask', { id });
    start.refuse();
    await waitUntil(
      async () => {
        const going = await goingIn(served, contextId);
        return going.length === 0;
      },
      { message: 'the run to be stopped' },
    );
    turn.open();
    await served.bureau.maintain();
    await quietFor(100);
    expect(await stateOf(served, id)).toBe(CANCELED);
    expect(await runsOf(served, contextId)).toHaveLength(2);
  });
});

describe('a start that is refused once the run is named', () => {
  for (const [how, code, ends] of [
    ['for now', 'STORAGE_UNAVAILABLE', COMPLETED],
    ['for good', 'CONFLICT', FAILED],
  ] as const) {
    it(`${how} ends the task as ${ends} and leaves no record of the run`, async () => {
      const seen: Seen = [];
      const served = await openServed({ generate: chargesThenReports(seen) });
      const { id, contextId, review } = await heldTask(served);
      const { taskRegistry } = served.bureau.internals;
      const admit = taskRegistry.recordAdmission.bind(taskRegistry);
      let refusedRun: string | undefined;
      const admission = spyOn(taskRegistry, 'recordAdmission').mockImplementation(async (task) => {
        await admit(task);
        if (refusedRun !== undefined) return;
        refusedRun = task.taskId;
        throw new BureauError('This start is refused.', code);
      });
      cleanups.push(() => admission.mockRestore());
      await settle(served, review, 'approved');
      await waitUntil(() => refusedRun !== undefined, { message: 'the start to be refused' });
      await served.bureau.maintain();

      const task = await taskIn(served, id, ends);
      expect(await taskRegistry.record(refusedRun!)).toBeUndefined();
      expect(await runsOf(served, contextId)).toHaveLength(ends === COMPLETED ? 2 : 1);
      expect(seen).toHaveLength(ends === COMPLETED ? 1 : 0);
      if (ends === COMPLETED) expect(textOf(task)).toBe(ANSWER);
      expect(JSON.stringify(task)).not.toContain('This start is refused.');
    });
  }
});

describe('a store that refuses one write while the next run starts', () => {
  it('leaves no ended task with a run going, no second run and no answer unread, whichever it is', async () => {
    const ends: string[] = [];
    // One write further each time, from the one that names the run to the one that records its start.
    for (let turnedDown = 1, last = false; !last; turnedDown += 1) {
      const store = stoppingStore();
      const seen: Seen = [];
      const served = await openServed({
        storage: store.storage,
        generate: chargesThenReports(seen),
      });
      const { id, contextId, review } = await heldTask(served);
      let counted = 0;
      let refused: string | undefined;
      store.refuse((written) => {
        if (counted === 0 && !written.includes('"state":"starting"')) return false;
        counted += 1;
        last ||= recordsTheStart(written);
        if (counted !== turnedDown) return false;
        refused = written.split(' ', 1)[0];
        return true;
      });
      await settle(served, review, 'approved');
      await waitUntil(() => refused !== undefined || last, { message: 'a write to be refused' });
      await waitUntil(
        async () => {
          await served.bureau.maintain();
          const going = await goingIn(served, contextId);
          expect(going.length).toBeLessThan(2);
          const task = await readTask(served, id);
          if (task.status.state === WORKING) return false;
          expect(await goingIn(served, contextId)).toEqual([]);
          return true;
        },
        { message: `the task to end after write ${turnedDown}, "${refused}", was refused` },
      );
      const task = await readTask(served, id);
      ends.push(`${turnedDown} ${refused} ${task.status.state}`);
      expect(seen.length).toBeLessThan(2);
      const runs = await runsOf(served, contextId);
      const next = runs.filter((runId) => runId !== id);
      const records = await Promise.all(
        next.map((runId) => served.bureau.internals.taskRegistry.record(runId)),
      );
      const answered = records.some((record) => record?.settled?.status === 'completed');
      expect(next.length).toBeLessThan(2);
      expect({ ends, state: task.status.state, answer: answered ? textOf(task) : ANSWER }).toEqual({
        ends,
        state: answered ? COMPLETED : FAILED,
        answer: ANSWER,
      });
      await served.world.dispose();
    }
    expect(ends.length).toBeGreaterThan(5);
  });
});
