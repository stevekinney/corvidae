/**
 * What becomes of an A2A task when the launch of one of its runs goes wrong: the write is refused,
 * lands with its answer lost, meets a store that stays away, or comes from a host that stalled until
 * another one had taken the run. For a first message, and for the run that goes on after an approval.
 *
 * Every order is reached by holding or losing a write, over the stores of `lost-store.test-support.ts`.
 * A host's own store loses its connection; every other host reads the same one over `shared`.
 */
import type { Storage } from '@lostgradient/storage';
import type { GenerateFunction } from '@lostgradient/operative';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, it } from 'bun:test';

import type { BureauDiagnostic } from '../bureau-types/options.ts';
import { seamStorage, textOf as writtenText } from '../test/session-input-fixtures.ts';
import {
  approvalOf,
  type ApprovalWorldOptions,
  CANCELED,
  chargesThenReports,
  chargesTimes,
  cleanups,
  COMPLETED,
  FAILED,
  gate,
  heldTask,
  type Json,
  keptOf,
  message,
  nextHost,
  openServed,
  readTask,
  runsOf,
  type Seen,
  type Served,
  settle,
  type Settled,
  stateOf,
  statesOf,
  stoppingStore,
  TASK_CONTINUATIONS_METADATA_KEY,
  taskIn,
  textOf,
  WORKING,
} from './expired-reviews.test-support.ts';
import {
  launchesTheRun,
  type LosingStore,
  type Loss,
  LOSSES,
  startWrite,
} from './lost-store.test-support.ts';

/** How far ahead of a stalled host's clock its lease has run out. */
const LEASE_OVER = 60_000;

const TOOL_RAN =
  'The tool ran once and its result is saved, but the agent’s answer was lost. Send a new message in this conversation to go on.';
const ANSWER_LOST =
  'The agent’s answer was lost. Send a new message in this conversation to go on.';
const DID_NOT_START = 'The agent did not start. You can send the message again.';

/** What an engine or a store says of a launch, none of which a caller reads. */
const INTERNAL =
  /could not be reached|could not reach|Connection terminated|ECONNRE|STORAGE_UNAVAILABLE|deposed|lost ownership|Cannot launch workflow|no longer pending|prepared but never launched/i;

type Host = Pick<Served, 'bureau' | 'rpc' | 'world' | 'follow'>;

const maintain = async (hosts: readonly Host[]): Promise<void> => {
  for (const host of hosts) await host.bureau.maintain().catch(() => undefined);
};

/** Everything the store holds, as text. */
async function everythingIn(storage: Storage): Promise<string> {
  const decoder = new TextDecoder();
  const found: string[] = [];
  for await (const [key, value] of storage.scan('')) found.push(`${key} ${decoder.decode(value)}`);
  return found.join('\n');
}

/** The task as `reader` reads it once it has ended, with the passes of `hosts` run until then. */
async function endOf(reader: Host, id: string, hosts: readonly Host[] = [reader]): Promise<Json> {
  let task: Json;
  await waitUntil(
    async () => {
      await maintain(hosts);
      task = await readTask(reader, id);
      if (task.status.state === COMPLETED) return textOf(task) !== undefined;
      return task.status.state !== WORKING;
    },
    { message: 'the task to end' },
  );
  return task;
}

/** The ends a stream told, once it has told one. */
async function endsTold(stream: readonly Json[]): Promise<string[]> {
  const ends = () => statesOf(stream).filter((state) => state !== WORKING);
  await waitUntil(() => ends().length > 0, { message: 'the stream to tell an end' });
  await quietFor(50);
  return ends();
}

/** Whether a write leaves the task's continuation in `state`, and in nothing the process `not` holds. */
const continues =
  (state: 'starting' | 'owed', not: string): Parameters<Seam['holdWrite']>[0] =>
  (operations) =>
    operations.some((operation) => {
      const text = writtenText(operation);
      return (
        text.includes(TASK_CONTINUATIONS_METADATA_KEY) &&
        text.includes(`"state":"${state}"`) &&
        !text.includes(`"process":"${not}"`)
      );
    });
type Seam = ReturnType<typeof seamStorage>;

/** The first read of a cancel, which follows the look at the workflow and at who holds it. */
const readByACancel: Parameters<Seam['holdRead']>[0] = (key) => key.startsWith('attr:');

/** Drives `host` until it has taken a run up, as `running` says. */
const takesUp = (host: Host, running: () => boolean): Promise<void> =>
  waitUntil(
    async () => {
      await maintain([host]);
      return running();
    },
    { message: 'the other host to run it' },
  );

/** Drives `host` until nothing of the run is left in it. */
const leftBy = (host: Host): Promise<void> =>
  waitUntil(
    async () => {
      await maintain([host]);
      return host.bureau.internals.diagnostics().runningRunCount === 0;
    },
    { message: 'the first host to leave the run to the other one' },
  );

/** Settles as `answer` does, or throws once the run is stopped. */
async function unlessStopped(
  answer: Promise<void>,
  signal: AbortSignal | undefined,
): Promise<void> {
  const stopped = Promise.withResolvers<void>();
  const stop = (): void => stopped.reject(new Error('The run was stopped.'));
  signal?.addEventListener('abort', stop, { once: true });
  try {
    await Promise.race([answer, stopped.promise]);
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

const GOINGS = ['killed', 'shut down'] as const;

/** Whether a write settles the run `id`. */
const settles =
  (id: string): Parameters<Seam['holdWrite']>[0] =>
  (operations) =>
    operations.some(
      (operation) =>
        operation.key === `bureau-task:v1:${id}` && writtenText(operation).includes('"settled"'),
    );

const launching: Parameters<Seam['holdWrite']>[0] = (operations) =>
  operations.some(({ key, type }) => type === 'put' && key.startsWith('wf-idx-status:running:'));

/** Registers every case for one kind of store. */
export function describeLostLaunch(
  name: string,
  open: () => LosingStore | Promise<LosingStore>,
): void {
  /** One host over a store that it can lose, and that it can be cut off from by stopping. */
  async function firstHost(generate: GenerateFunction) {
    const store = await open();
    const stopping = stoppingStore(store.storage);
    const seam = seamStorage(stopping.storage);
    const log: BureauDiagnostic[] = [];
    const first = await openServed({
      storage: seam.storage,
      generate,
      bureauOptions: { onDiagnostic: (diagnostic) => log.push(diagnostic) },
    });
    return {
      store,
      seam,
      log,
      first,
      shared: store.shared,
      /** The host is gone: it writes nothing any more. */
      async stop() {
        stopping.leave();
        if (store.away()) await store.comeBack();
      },
      /** The host is gone once it has made the write `after` names. */
      stopAfter: (after: (written: string) => boolean) => stopping.leaveAfter(after),
      other: (ahead = LEASE_OVER, options: Partial<ApprovalWorldOptions> = {}, storage?: Storage) =>
        nextHost(storage ?? store.shared, { generate, ...options }, ahead),
    };
  }

  /** The caller, the store and the log hear what they may. */
  async function saysNothingInternal(
    { shared, log }: { readonly shared: Storage; readonly log: readonly BureauDiagnostic[] },
    ...read: readonly unknown[]
  ): Promise<void> {
    expect(await everythingIn(shared)).not.toMatch(INTERNAL);
    expect(JSON.stringify(read)).not.toMatch(INTERNAL);
    const said = log.filter(({ scope }) => scope === 'run-launch');
    expect(said.length).toBeGreaterThan(0);
    expect(said[0]!.cause).toBeInstanceOf(Error);
    expect(said[0]!.message).toMatch(INTERNAL);
  }

  /** Waits until the host has heard that its launch failed. */
  const launchFailed = ({ log }: { readonly log: readonly BureauDiagnostic[] }): Promise<void> =>
    waitUntil(() => log.some(({ scope }) => scope === 'run-launch'), {
      message: 'the launch to fail',
    });

  /**
   * The launch landed unheard and `first` left the run to another host, which then goes in the
   * middle of the model call. `first` has stayed open, and `end` ends the run that it took back.
   */
  async function takenBack(
    { first, store, shared, other, id }: Awaited<ReturnType<typeof firstHost>> & { id: string },
    calls: () => number,
    going: (typeof GOINGS)[number],
    end: () => unknown,
  ): Promise<Json> {
    const stopping = stoppingStore(shared);
    const second = await other(LEASE_OVER, {}, stopping.storage);
    await takesUp(second, () => calls() === 1);
    await store.comeBack();
    await leftBy(first);
    expect(await stateOf(first, id)).toBe(WORKING);
    const stream = await first.follow('SubscribeToTask', { id });
    const { contextId } = await readTask(first, id);
    const runs = await runsOf(first, contextId);
    const run = runs.at(-1)!;
    const followed = first.bureau.internals.runEventFeeds.get(run)!;
    if (going === 'killed') stopping.leave();
    else await second.bureau.shutdown();
    first.world.runtime.moveTo(4 * LEASE_OVER);
    await takesUp(first, () => calls() === 2);
    // Whoever follows the events of the run that did not launch is not left to wait for good.
    expect(followed.signal.aborted).toBe(true);
    await end();
    const read = await endOf(first, id);
    expect(await endsTold(stream)).toEqual([read.status.state]);
    // The call that was lost with the other host, and the one of this host.
    expect(calls()).toBe(2);
    return read;
  }

  /** The session says what the caller reads. */
  async function endsCanceled(first: Host, read: Json): Promise<void> {
    expect(read.status.state).toBe(CANCELED);
    const session = await first.bureau.internals.sessionStore!.load(read.contextId);
    expect(session!.metadata).toMatchObject({ lastRunStatus: 'aborted' });
  }

  describe(`the launch of the run that goes on after an approval, on ${name}`, () => {
    /** A task held by its approval, and a stream that follows it. It answers once `answering` lets it. */
    async function held(answering: Promise<void> = Promise.resolve()) {
      const seen: Seen = [];
      const generate = chargesThenReports(seen);
      const host = await firstHost(async (context) => {
        // Told in words to go on, it goes by the result that the conversation has.
        const rows = context.conversation.getMessages();
        const result = rows.findLast(({ toolResult }) => toolResult !== undefined)?.toolResult;
        if (result === undefined) return generate(context);
        if (rows.at(-1)?.toolResult !== undefined) {
          const answer = await generate(context);
          await unlessStopped(answering, context.signal);
          return answer;
        }
        return { content: `The call was a ${result.outcome}.`, toolCalls: [] };
      });
      const task = await heldTask(host.first);
      const stream = await host.first.follow('SubscribeToTask', { id: task.id });
      return { ...host, ...task, seen, stream };
    }
    type Held = Awaited<ReturnType<typeof held>>;

    /** {@link held}, answered with its store away from the launch on. */
    async function cutOff(how: Loss, answering?: Promise<void>) {
      const task = await held(answering);
      task.store.leave(launchesTheRun, how);
      await settle(task.first, task.review, 'approved');
      await waitUntil(() => task.store.away(), { message: 'the store to go' });
      return task;
    }

    async function answeredOnce(
      { id, contextId, seen, first, shared }: Held,
      hosts: readonly Host[],
      readers: readonly Host[] = hosts,
    ): Promise<void> {
      for (const reader of readers) {
        const task = await endOf(reader, id, hosts);
        expect(task.status.state).toBe(COMPLETED);
        expect(textOf(task)).toBe('It ended as success.');
        expect(await runsOf(reader, contextId)).toHaveLength(2);
      }
      expect(seen).toHaveLength(1);
      expect(first.world.charges).toEqual([4242]);
      for (const host of hosts) if (host !== first) expect(host.world.charges).toEqual([]);
      expect(await everythingIn(shared)).not.toMatch(INTERNAL);
    }

    it('is made again when it is refused, and the task ends with its answer', async () => {
      const task = await held();
      task.store.lose('refused', launchesTheRun);
      await settle(task.first, task.review, 'approved');
      await answeredOnce(task, [task.first]);
      expect(task.store.lost).toEqual(['refused']);
      expect(await endsTold(task.stream)).toEqual([COMPLETED]);
      await saysNothingInternal(task, task.stream);
      await answeredOnce(task, [await task.other()]);
    });

    it.each<[Settled, string, number[]]>([
      ['approved', TOOL_RAN, [4242]],
      ['denied', ANSWER_LOST, []],
      ['expired', ANSWER_LOST, []],
    ])(
      'ends the task with its reason when it landed unheard after a call was %s, and a new message goes on',
      async (settled, reason, charges) => {
        const task = await held();
        const { id, contextId, first } = task;
        task.store.lose('landed', launchesTheRun);
        await settle(first, task.review, settled);

        const read = await endOf(first, id);
        expect(read.status.state).toBe(FAILED);
        expect(textOf(read)).toBe(reason);
        expect(task.store.lost).toEqual(['landed']);
        expect(await endsTold(task.stream)).toEqual([FAILED]);
        expect(JSON.stringify(task.stream.at(-1))).toContain(reason);
        const listed = await first.rpc('ListTasks', { contextId });
        await saysNothingInternal(task, read, task.stream, listed);
        const session = await first.bureau.internals.sessionStore!.load(contextId);
        expect(session!.metadata).toMatchObject({ lastRunStatus: 'error', lastError: reason });
        expect(task.seen).toEqual([]);

        // Any other host says the same, and starts nothing.
        const other = await task.other(settled === 'expired' ? 2 * 24 * 3_600_000 : LEASE_OVER);
        await maintain([first, other]);
        const again = await readTask(other, id);
        expect([again.status.state, textOf(again)]).toEqual([FAILED, reason]);
        expect(task.seen).toEqual([]);

        // The next message goes on from the result, and nothing is run again for it.
        const sent = await first.rpc('SendMessage', { message: message('Go on', { contextId }) });
        const next = sent.result.task;
        expect(next.id).not.toBe(id);
        const outcome = settled === 'approved' ? 'success' : 'error';
        expect(textOf(await taskIn(first, next.id, COMPLETED))).toBe(`The call was a ${outcome}.`);
        expect(first.world.charges).toEqual(charges);
        expect(await stateOf(first, id)).toBe(FAILED);
      },
    );

    it('is made again once a store that stayed away is back, and no end is told before', async () => {
      const task = await cutOff('refused');
      await maintain([task.first]);
      expect(task.seen).toEqual([]);
      await task.store.comeBack();
      expect(await stateOf(task.first, task.id)).toBe(WORKING);
      const stream = await task.first.follow('SubscribeToTask', { id: task.id });
      await answeredOnce(task, [task.first]);
      expect(await endsTold(stream)).toEqual([COMPLETED]);
    });

    it('ends the task with its reason once a store that stayed away after it landed is back', async () => {
      const task = await cutOff('landed');
      await maintain([task.first]);
      await task.store.comeBack();
      expect(await stateOf(task.first, task.id)).toBe(WORKING);
      const stream = await task.first.follow('SubscribeToTask', { id: task.id });
      const read = await endOf(task.first, task.id);
      expect([read.status.state, textOf(read)]).toEqual([FAILED, TOOL_RAN]);
      expect(await endsTold(stream)).toEqual([FAILED]);
      const other = await task.other();
      await maintain([other, task.first]);
      expect(textOf(await readTask(other, task.id))).toBe(TOOL_RAN);
      expect(task.seen).toEqual([]);
      expect(task.first.world.charges).toEqual([4242]);
      await saysNothingInternal(task, read, stream);
    });

    for (const how of LOSSES) {
      it(`goes on in the next host when its host stops with the write ${how}`, async () => {
        const task = await cutOff(how);
        await task.stop();
        await answeredOnce(task, [await task.other()]);
      });

      it(`ends as the run ends when another host has it before the write, ${how}, is looked into`, async () => {
        const task = await cutOff(how);
        const other = await task.other();
        await endOf(other, task.id);
        await task.store.comeBack();
        await answeredOnce(task, [other, task.first]);
      });
    }

    it('is left to a host that takes it up between the look at its claim and the cancel', async () => {
      const turn = gate();
      const task = await cutOff('landed', turn.opened);
      const canceling = task.seam.holdRead(readByACancel);
      cleanups.push(() => canceling.release());
      await task.store.comeBack();
      void maintain([task.first]);
      await canceling.reached;
      const other = await task.other();
      await takesUp(other, () => task.seen.length === 1);
      canceling.release();
      await leftBy(task.first);
      expect(await stateOf(task.first, task.id)).toBe(WORKING);
      const stream = await task.first.follow('SubscribeToTask', { id: task.id });
      turn.open();
      await answeredOnce(task, [other, task.first]);
      expect(await endsTold(stream)).toEqual([COMPLETED]);
    });

    it.each([...GOINGS])(
      'is answered by its first host when the one that took it up is %s in the middle of it',
      async (going) => {
        const turn = gate();
        const task = await cutOff('landed', turn.opened);
        const read = await takenBack(task, () => task.seen.length, going, turn.open);
        expect([read.status.state, textOf(read)]).toEqual([COMPLETED, 'It ended as success.']);
        expect(task.first.world.charges).toEqual([4242]);
      },
    );

    it('is canceled in the middle of it once its first host has taken it back', async () => {
      const task = await cutOff('landed', new Promise(() => undefined));
      const cancel = () => task.first.rpc('CancelTask', { id: task.id });
      const read = await takenBack(task, () => task.seen.length, 'killed', cancel);
      await endsCanceled(task.first, read);
      expect(task.first.world.charges).toEqual([4242]);
    });

    it('closes what another host asks for after it is canceled through the one that lost its launch', async () => {
      const seen: Seen = [];
      const host = await firstHost(chargesTimes(2, seen));
      const { id, contextId, review } = await heldTask(host.first);
      host.store.leave(launchesTheRun, 'landed');
      await settle(host.first, review, 'approved');
      await waitUntil(() => host.store.away(), { message: 'the store to go' });
      const seam = seamStorage(host.shared);
      const other = await host.other(LEASE_OVER, {}, seam.storage);
      const asking = seam.holdWrite((operations) =>
        operations.some(
          (operation) =>
            writtenText(operation).includes('"pendingApprovalOverrides"') &&
            writtenText(operation).includes(':charge-2"'),
        ),
      );
      cleanups.push(() => asking.release());
      await takesUp(other, () => seen.length === 1);
      await asking.reached;
      await host.store.comeBack();
      await leftBy(host.first);
      const answer = await host.first.rpc('CancelTask', { id });
      expect(answer.result.status.state).toBe(CANCELED);
      asking.release();
      await maintain([other, host.first]);
      for (const reader of [host.first, other]) {
        await endsCanceled(host.first, await readTask(reader, id));
        expect(reader.bureau.reviews.list()).toEqual([]);
      }
      const session = await host.first.bureau.internals.sessionStore!.load(contextId);
      expect(session!.metadata['pendingApprovalOverrides'] ?? {}).toEqual({});
      // The first call was approved and ran once. The second ran nowhere, and nothing says it did.
      expect([...host.first.world.charges, ...other.world.charges]).toEqual([4242]);
      expect(seen.map(({ outcome }) => outcome)).toEqual(['success']);
      expect(await everythingIn(host.shared)).not.toContain(TOOL_RAN);
    });

    it('is left to the host that stalled when that launches it before the cancel of one that was open', async () => {
      const turn = gate();
      let other: Host | undefined;
      let seam: Seam | undefined;
      const task = await stalled(async ({ shared, other: openOther }) => {
        seam = seamStorage(shared);
        other = await openOther(0, { bureauOptions: { maintenance: 'manual' } }, seam.storage);
      }, turn.opened);
      const canceling = seam!.holdRead((key) => key === `attr:${task.runs.at(-1)}`);
      cleanups.push(() => canceling.release());
      // Its engine cannot take the claim that has run out, so it is not the one that has the run.
      const claim = `wf-owner-epoch:${task.runs.at(-1)}`;
      const refused = seam!.failWrites(
        (operations) => operations.some(({ key }) => key === claim),
        new Error('The store refused this write.'),
      );
      cleanups.push(() => refused.stop());
      other!.world.runtime.moveTo(LEASE_OVER);
      void maintain([other!]);
      await canceling.reached;
      refused.stop();
      // The first host is awake again: it renews its claim, and its launch lands.
      task.first.world.runtime.moveTo(LEASE_OVER);
      task.launch.release();
      await takesUp(task.first, () => task.seen.length === 1);
      canceling.release();
      await maintain([other!]);
      expect(await stateOf(other!, task.id)).toBe(WORKING);
      turn.open();
      await answeredOnce(task, [task.first, other!]);
      expect(await endsTold(task.stream)).toEqual([COMPLETED]);
    });

    it('is left to the host that stalled when that launches it before the cancel of one that starts', async () => {
      const turn = gate();
      const task = await stalled(undefined, turn.opened);
      const seam = seamStorage(task.shared);
      const canceling = seam.holdRead((key) => key === `attr:${task.runs.at(-1)}`);
      cleanups.push(() => canceling.release());
      const opening = task.other(LEASE_OVER, {}, seam.storage);
      await canceling.reached;
      // The first host is awake again: it renews its claim, and its launch lands.
      task.first.world.runtime.moveTo(LEASE_OVER);
      task.launch.release();
      await takesUp(task.first, () => task.seen.length === 1);
      canceling.release();
      const other = await opening;
      await maintain([other]);
      for (const host of [task.first, other]) expect(await stateOf(host, task.id)).toBe(WORKING);
      const session = await other.bureau.internals.sessionStore!.load(task.contextId);
      expect(session!.metadata).toMatchObject({ lastRunStatus: 'running' });
      turn.open();
      await answeredOnce(task, [task.first, other]);
      expect(await endsTold(task.stream)).toEqual([COMPLETED]);
    });

    it('is canceled by its caller while the launch is undecided', async () => {
      const task = await cutOff('refused');
      await task.store.comeBack();
      const answer = await task.first.rpc('CancelTask', { id: task.id });
      expect(answer.result.status.state).toBe(CANCELED);
      await maintain([task.first]);
      expect(await stateOf(task.first, task.id)).toBe(CANCELED);
      expect(task.seen).toEqual([]);
    });

    it.each([...LOSSES])(
      'ends as canceled when a host that stops says so while the launch, %s, is undecided',
      async (how) => {
        const task = await held();
        const stopping = stoppingStore(task.shared);
        const manual = { bureauOptions: { maintenance: 'manual' } } as const;
        const other = await task.other(0, manual, stopping.storage);
        task.store.leave(launchesTheRun, how);
        await settle(task.first, task.review, 'approved');
        await waitUntil(() => task.store.away(), { message: 'the store to go' });
        // The task is canceled, and its run is left for the first host to end.
        const gone = stopping.leaveAfter(
          (written) =>
            written.includes(TASK_CONTINUATIONS_METADATA_KEY) &&
            written.includes('"state":"canceled"'),
        );
        void other.rpc('CancelTask', { id: task.id }).catch(() => undefined);
        await gone;
        await task.store.comeBack();
        await leftBy(task.first);
        expect(await stateOf(task.first, task.id)).toBe(CANCELED);
        const [, run] = await runsOf(task.first, task.contextId);
        const record = await task.first.bureau.internals.taskRegistry.record(run!);
        expect(record!.settled).toMatchObject({ status: 'canceled', message: null });
        const session = await task.first.bureau.internals.sessionStore!.load(task.contextId);
        expect(session!.metadata).toMatchObject({ lastRunStatus: 'aborted' });
        expect(task.seen).toEqual([]);
      },
    );

    it.each(['ended', 'open'] as const)(
      'is not said to be of a run that never began when an external agent’s start fails with its record %s',
      async (left) => {
        const task = await held();
        const { shared, first, id } = task;
        // Its record says that the run is an external agent's before anything looks at the failure.
        const prefix = 'bureau-task:v1:';
        const heard = async (): Promise<void> => {
          for await (const [key, value] of shared.scan(prefix)) {
            if (key === `${prefix}${id}`) continue;
            const record = JSON.parse(new TextDecoder().decode(value));
            const external = { ...record, external: true };
            await shared.put(key, new TextEncoder().encode(JSON.stringify(external)));
          }
        };
        const endsIt = (operation: Parameters<typeof writtenText>[0]): boolean => {
          const text = writtenText(operation);
          return text.includes('"external":true') && text.includes('"settled"');
        };
        if (left === 'open') {
          const refusal = new Error('The store refused this write.');
          task.seam.failWrites((operations) => operations.some(endsIt), refusal);
        }
        const said: string[] = [];
        void task.seam.holdWrite((operations) => {
          said.push(...operations.map(writtenText));
          return false;
        });
        const starting = (written: string) => written.includes('"state":"starting"');
        task.store.lose('refused', startWrite('workflow', starting, id), heard);
        await settle(first, task.review, 'approved');
        const read = await endOf(first, id);
        expect(read.status.state).toBe(left === 'open' ? COMPLETED : FAILED);
        expect(task.store.lost).toEqual(['refused']);
        expect(said.join('\n')).toContain(TASK_CONTINUATIONS_METADATA_KEY);
        expect(said.join('\n')).not.toContain('"neverBegan"');
      },
    );

    it('is reported, and stops nothing else, when who holds its workflow cannot be read', async () => {
      const task = await cutOff('refused');
      let holder = '';
      for await (const [key] of task.shared.scan('wf-owner-holder:')) {
        if (!key.endsWith(task.id)) holder = key;
      }
      const kept = (await task.shared.get(holder))!;
      await task.shared.put(holder, new TextEncoder().encode('garbage'));
      await task.store.comeBack();
      void maintain([task.first]);
      const unread = ({ scope, message }: BureauDiagnostic): boolean =>
        scope === 'run-launch' && message.includes('claim');
      await waitUntil(() => task.log.some(unread), { message: 'the claim to be reported' });
      expect(await stateOf(task.first, task.id)).toBe(WORKING);
      // Once it reads again, the task goes on.
      await task.shared.put(holder, kept);
      await answeredOnce(task, [task.first]);
    });

    it.each([...LOSSES])(
      'lets its host close while the launch, %s, is undecided, and the next host answers',
      async (how) => {
        const task = await cutOff(how);
        await task.first.bureau.shutdown();
        await task.store.comeBack();
        await answeredOnce(task, [await task.other()]);
      },
    );

    it('goes on in the host that took it when its first host, which stalled with the launch unheard, closes', async () => {
      const heard = gate();
      const turn = gate();
      const task = await held(turn.opened);
      task.store.lose('landed', launchesTheRun, () => heard.opened);
      await settle(task.first, task.review, 'approved');
      await waitUntil(() => task.store.lost.length > 0, { message: 'the launch to land' });
      const other = await task.other();
      await takesUp(other, () => task.seen.length === 1);
      const closing = task.first.bureau.shutdown();
      // Long enough for its cancel, which would end the run of the other host.
      await quietFor(100);
      heard.open();
      await closing;
      expect(await stateOf(other, task.id)).toBe(WORKING);
      turn.open();
      await answeredOnce(task, [other]);
    });

    /** A host that stalls at the launch until its lease has run out for whoever comes next. */
    async function stalled(before?: (task: Held) => Promise<void>, answering?: Promise<void>) {
      const task = await held(answering);
      await before?.(task);
      const launch = task.seam.holdWrite(launching);
      cleanups.push(() => launch.release());
      await settle(task.first, task.review, 'approved');
      await launch.reached;
      const { process, runs } = await keptOf(task.first, task.contextId, task.id);
      return { ...task, launch, process: String(process), runs };
    }

    it('is found gone by a host that stalled, while the next one takes the run off', async () => {
      const task = await stalled();
      const seam = seamStorage(task.shared);
      const taking = seam.holdWrite(continues('owed', task.process));
      const other = await task.other(LEASE_OVER, {}, seam.storage);
      cleanups.push(() => taking.release());
      await taking.reached;
      // The workflow is canceled and the run is still the task's: nobody is told of that.
      expect(await stateOf(task.first, task.id)).toBe(WORKING);
      expect(await stateOf(other, task.id)).toBe(WORKING);
      const stream = await task.first.follow('SubscribeToTask', { id: task.id });
      task.launch.release();
      await launchFailed(task);
      await quietFor(100);
      expect(await stateOf(task.first, task.id)).toBe(WORKING);
      taking.release();
      await answeredOnce(task, [other, task.first]);
      expect(await endsTold(stream)).toEqual([COMPLETED]);
      expect(await endsTold(task.stream)).toEqual([COMPLETED]);
    });

    it.each([['automatic'], ['manual']] as const)(
      'is found gone by a host that stalled, once a host that was open has gone on (%s maintenance)',
      async (maintenance) => {
        let other: Host | undefined;
        const task = await stalled(async ({ other: openOther }) => {
          other = await openOther(0, { bureauOptions: { maintenance } });
        });
        other!.world.runtime.moveTo(LEASE_OVER);
        await maintain([other!]);
        expect([WORKING, COMPLETED]).toContain(await stateOf(task.first, task.id));
        task.launch.release();
        await answeredOnce(task, [other!, task.first]);
        expect(await endsTold(task.stream)).toEqual([COMPLETED]);
      },
    );
  });

  describe(`the launch of the run a first message starts, on ${name}`, () => {
    async function sent(
      prepare: (host: Awaited<ReturnType<typeof firstHost>>) => Promise<unknown>,
      answering: Promise<void> = Promise.resolve(),
      answer: GenerateFunction = async () => ({ content: 'Hello back.', toolCalls: [] }),
    ) {
      let calls = 0;
      const host = await firstHost(async (context) => {
        calls += 1;
        await unlessStopped(answering, context.signal);
        return answer(context);
      });
      await prepare(host);
      void host.first.start('Hello').catch(() => undefined);
      let id = '';
      await waitUntil(
        async () => {
          for await (const [key] of host.shared.scan('bureau-task:v1:')) {
            id = key.slice('bureau-task:v1:'.length);
          }
          return id !== '';
        },
        { message: 'the task to be recorded' },
      );
      return { ...host, id, calls: () => calls };
    }
    type Sent = Awaited<ReturnType<typeof sent>>;

    /** {@link sent}, with its store away from the launch on. */
    async function cutOff(
      how: Loss,
      before?: (host: Awaited<ReturnType<typeof firstHost>>) => Promise<void>,
      answering?: Promise<void>,
      answer?: GenerateFunction,
    ) {
      const prepare = async (host: Awaited<ReturnType<typeof firstHost>>): Promise<void> => {
        await before?.(host);
        host.store.leave(launchesTheRun, how);
      };
      const task = await sent(prepare, answering, answer);
      await waitUntil(() => task.store.away(), { message: 'the store to go' });
      return task;
    }

    async function didNotStart(task: Sent, hosts: readonly Host[]): Promise<void> {
      for (const reader of hosts) {
        const read = await endOf(reader, task.id, hosts);
        expect([read.status.state, textOf(read)]).toEqual([FAILED, DID_NOT_START]);
      }
      await waitUntil(
        async () => {
          const record = await hosts[0]!.bureau.internals.taskRegistry.record(task.id);
          return record?.settled !== undefined;
        },
        { message: 'the end to be stored' },
      );
      const record = await hosts[0]!.bureau.internals.taskRegistry.record(task.id);
      expect(record!.settled).toMatchObject({ status: 'failed', message: DID_NOT_START });
      expect(task.calls()).toBe(0);
      expect(await everythingIn(task.shared)).not.toMatch(INTERNAL);
    }

    async function answered(task: Sent, hosts: readonly Host[]): Promise<void> {
      for (const reader of hosts) {
        const read = await endOf(reader, task.id, hosts);
        expect(read.status.state).toBe(COMPLETED);
      }
      expect(task.calls()).toBe(1);
      expect(await everythingIn(task.shared)).not.toMatch(INTERNAL);
    }

    it.each([...LOSSES])(
      'fails the task when it is %s, and the message can be sent again',
      async (how) => {
        const task = await sent(async ({ store }) => store.lose(how, launchesTheRun));
        await didNotStart(task, [task.first]);
        const read = await readTask(task.first, task.id);
        const listed = await task.first.rpc('ListTasks', { contextId: read.contextId });
        const own = await task.first.bureau.internals.taskRegistry.get(task.id);
        await saysNothingInternal(task, read, listed, own);
        await didNotStart(task, [await task.other()]);

        const again = await task.first.rpc('SendMessage', { message: message('Hello') });
        await taskIn(task.first, again.result.task.id, COMPLETED);
        expect(task.calls()).toBe(1);
      },
    );

    it.each([...LOSSES])(
      'fails the task once a store that stayed away, the write %s, is back, and not before',
      async (how) => {
        const task = await cutOff(how);
        await maintain([task.first]);
        await task.store.comeBack();
        expect(await stateOf(task.first, task.id)).toBe(WORKING);
        const stream = await task.first.follow('SubscribeToTask', { id: task.id });
        await didNotStart(task, [task.first]);
        expect(await endsTold(stream)).toEqual([FAILED]);
        await didNotStart(task, [await task.other()]);
        await saysNothingInternal(task, stream);
      },
    );

    it('fails the task in the next host when its host stops with the write refused', async () => {
      const task = await cutOff('refused');
      await task.stop();
      await didNotStart(task, [await task.other()]);
    });

    it('is taken up by the next host when its host stops with the write landed', async () => {
      const task = await cutOff('landed');
      await task.stop();
      await answered(task, [await task.other()]);
    });

    it('ends as the run ends when another host has it before the landed write is looked into', async () => {
      const task = await cutOff('landed');
      const other = await task.other();
      await endOf(other, task.id);
      await task.store.comeBack();
      await answered(task, [other, task.first]);
    });

    it.each([
      ['answers it', COMPLETED],
      ['is canceled through the first host', CANCELED],
    ] as const)(
      'is left to a host that takes it up between the look at its claim and the cancel, and %s',
      async (_, end) => {
        const turn = gate();
        const task = await cutOff('landed', undefined, turn.opened);
        const canceling = task.seam.holdRead(readByACancel);
        cleanups.push(() => canceling.release());
        await task.store.comeBack();
        void maintain([task.first]);
        await canceling.reached;
        const other = await task.other();
        await takesUp(other, () => task.calls() === 1);
        canceling.release();
        await leftBy(task.first);
        const stream = await task.first.follow('SubscribeToTask', { id: task.id });
        expect(await stateOf(task.first, task.id)).toBe(WORKING);
        // A workflow that is canceled from here on was not canceled for a launch that failed.
        const record = await other.bureau.internals.taskRegistry.record(task.id);
        expect(record!.launchFailed).toBeUndefined();
        if (end === CANCELED) await task.first.bureau.tasks.cancel(task.id);
        turn.open();
        for (const host of [other, task.first]) {
          const read = await endOf(host, task.id, [other, task.first]);
          expect(read.status.state).toBe(end);
        }
        expect(await endsTold(stream)).toEqual([end]);
        expect(task.calls()).toBe(1);
        expect(await everythingIn(task.shared)).not.toMatch(INTERNAL);
      },
    );

    it.each([...GOINGS])(
      'is answered by its first host when the one that took it up is %s in the middle of it',
      async (going) => {
        const turn = gate();
        const task = await cutOff('landed', undefined, turn.opened);
        const read = await takenBack(task, task.calls, going, turn.open);
        expect(read.status.state).toBe(COMPLETED);
      },
    );

    it('is canceled in the middle of it once its first host has taken it back', async () => {
      const task = await cutOff('landed', undefined, new Promise(() => undefined));
      const cancel = () => task.first.rpc('CancelTask', { id: task.id });
      await endsCanceled(task.first, await takenBack(task, task.calls, 'killed', cancel));
    });

    it('goes on in its first host when that launched it, lost it, and took it back', async () => {
      const turn = gate();
      const task = await sent(async () => undefined, turn.opened);
      await waitUntil(() => task.calls() === 1, { message: 'the first host to run it' });
      const stopping = stoppingStore(task.shared);
      const other = await task.other(LEASE_OVER, {}, stopping.storage);
      await takesUp(other, () => task.calls() === 2);
      await maintain([task.first]);
      const stream = await task.first.follow('SubscribeToTask', { id: task.id });
      stopping.leave();
      task.first.world.runtime.moveTo(4 * LEASE_OVER);
      await takesUp(task.first, () => task.calls() === 3);
      // What it has of the run since it launched it still follows it, so it does not hold it twice.
      expect(task.first.bureau.internals.diagnostics().runningRunCount).toBe(1);
      turn.open();
      const read = await endOf(task.first, task.id);
      expect(read.status.state).toBe(COMPLETED);
      expect(await endsTold(stream)).toEqual([COMPLETED]);
    });

    it('is not said to have failed while who holds its workflow cannot be read', async () => {
      const task = await cutOff('refused');
      const holder = `wf-owner-holder:${task.id}`;
      const kept = (await task.shared.get(holder))!;
      await task.shared.put(holder, new TextEncoder().encode('garbage'));
      await task.store.comeBack();
      void maintain([task.first]);
      const unread = ({ scope, message: said }: BureauDiagnostic): boolean =>
        scope === 'run-launch' && said.includes('claim');
      await waitUntil(() => task.log.some(unread), { message: 'the claim to be reported' });
      const record = await task.first.bureau.internals.taskRegistry.record(task.id);
      expect(record!.launchFailed).toBeUndefined();
      expect(await stateOf(task.first, task.id)).toBe(WORKING);
      await task.shared.put(holder, kept);
      await didNotStart(task, [task.first]);
    });

    it.each([...LOSSES])(
      'fails the task in the next host when its host stops right after it canceled the run, the write %s',
      async (how) => {
        const task = await cutOff(how);
        const gone = task.stopAfter((written) => written.includes('wf-idx-status:cancelled:'));
        await task.store.comeBack();
        void maintain([task.first]);
        await gone;
        // Nobody canceled the task: the host canceled the workflow of the launch that failed.
        await didNotStart(task, [await task.other()]);
      },
    );

    it.each([...LOSSES])(
      'is canceled by a caller through another host while its first host gives the launch, %s, up',
      async (how) => {
        const task = await cutOff(how);
        const seam = seamStorage(task.shared);
        const manual = { bureauOptions: { maintenance: 'manual' } } as const;
        const other = await task.other(0, manual, seam.storage);
        const canceling = task.seam.holdRead(readByACancel);
        const settling = seam.holdWrite(settles(task.id));
        cleanups.push(() => {
          canceling.release();
          settling.release();
        });
        await task.store.comeBack();
        const stream = await task.first.follow('SubscribeToTask', { id: task.id });
        void maintain([task.first]);
        await canceling.reached;
        // The first host has said that the launch failed, and has not canceled the workflow.
        const record = await other.bureau.internals.taskRegistry.record(task.id);
        expect(record!.launchFailed).toBe(true);
        const asked = other.rpc('CancelTask', { id: task.id });
        await settling.reached;
        // The caller's cancel has reached the workflow, and the task has no end yet.
        canceling.release();
        await leftBy(task.first);
        expect(await endsTold(stream)).toEqual([CANCELED]);
        settling.release();
        const answer = await asked;
        expect(answer.result.status.state).toBe(CANCELED);
        await maintain([task.first, other]);
        for (const host of [task.first, other]) expect(await stateOf(host, task.id)).toBe(CANCELED);
        expect(task.calls()).toBe(0);
      },
    );

    it('ends as canceled in the next host when the one that canceled it for a caller stops right then', async () => {
      const task = await cutOff('refused');
      const stopping = stoppingStore(task.shared);
      const manual = { bureauOptions: { maintenance: 'manual' } } as const;
      const other = await task.other(0, manual, stopping.storage);
      const canceling = task.seam.holdRead(readByACancel);
      cleanups.push(() => canceling.release());
      await task.store.comeBack();
      void maintain([task.first]);
      await canceling.reached;
      const gone = stopping.leaveAfter((written) => written.includes('wf-idx-status:cancelled:'));
      void other.rpc('CancelTask', { id: task.id }).catch(() => undefined);
      await gone;
      await task.stop();
      // The first host had said that the launch failed, and the caller's cancel wins over that.
      const next = await task.other();
      const read = await endOf(next, task.id);
      expect(read.status.state).toBe(CANCELED);
      const record = await next.bureau.internals.taskRegistry.record(task.id);
      expect(record).toMatchObject({ launchFailed: true, settled: { status: 'canceled' } });
      expect(task.calls()).toBe(0);
    });

    it('is left by a host that starts to one that takes it meanwhile, and the next host says that it did not start', async () => {
      const task = await cutOff('refused');
      const stopping = stoppingStore(task.shared);
      const taker = await task.other(0, {}, stopping.storage);
      await task.stop();
      const epoch = async (): Promise<string> =>
        String(await task.shared.get(`wf-owner-epoch:${task.id}`));
      const before = await epoch();
      const seam = seamStorage(task.shared);
      const canceling = seam.holdRead((key) => key === `attr:${task.id}`);
      cleanups.push(() => canceling.release());
      const starting = task.other(LEASE_OVER, {}, seam.storage);
      await canceling.reached;
      taker.world.runtime.moveTo(LEASE_OVER);
      await waitUntil(
        async () => {
          await maintain([taker]);
          return (await epoch()) !== before;
        },
        { message: 'the other host to take the claim' },
      );
      canceling.release();
      // Its boot waits for what becomes of the cancel, which is not made again at the new claim.
      const other = await starting;
      expect(await everythingIn(task.shared)).toMatch(/^wf-idx-status:pending:/m);
      expect(await stateOf(other, task.id)).toBe(WORKING);
      // The run has not begun, and a host that says so too may be about to cancel it.
      const record = await other.bureau.internals.taskRegistry.record(task.id);
      expect(record!.launchFailed).toBe(true);
      stopping.leave();
      await didNotStart(task, [await task.other(4 * LEASE_OVER)]);
    });

    it('did not start for the next host either when one stops between saying so on its session and the cancel', async () => {
      const task = await cutOff('refused');
      await task.stop();
      const stopping = stoppingStore(task.shared);
      const gone = stopping.leaveAfter((written) => written.includes('"lastRunStatus":"aborted"'));
      void task.other(LEASE_OVER, {}, stopping.storage).catch(() => undefined);
      await gone;
      expect(await everythingIn(task.shared)).toMatch(/^wf-idx-status:pending:/m);
      await didNotStart(task, [await task.other(2 * LEASE_OVER)]);
    });

    /** Its launch has landed, and its host hears of that, or of the loss of its answer, at `hear`. */
    async function landing(answering?: Promise<void>) {
      const heard = gate();
      const task = await sent(
        async ({ store }) => store.lose('landed', launchesTheRun, () => heard.opened),
        answering,
      );
      await waitUntil(() => task.store.lost.length > 0, { message: 'the launch to land' });
      return { ...task, hear: heard.open };
    }

    it.each(['unheard', 'heard'] as const)(
      'goes on in the host that took it when its first host, which stalled with the launch %s, closes',
      async (how) => {
        const turn = gate();
        const launched =
          how === 'unheard'
            ? await landing(turn.opened)
            : { ...(await sent(async () => undefined, turn.opened)), hear: () => undefined };
        const calls = how === 'unheard' ? 0 : 1;
        await waitUntil(() => launched.calls() === calls, { message: 'the first host to run it' });
        const other = await launched.other();
        await takesUp(other, () => launched.calls() === calls + 1);
        const closing = launched.first.bureau.shutdown();
        // Long enough for its cancel, which would end the run of the other host.
        await quietFor(100);
        launched.hear();
        await closing;
        expect(await stateOf(other, launched.id)).toBe(WORKING);
        turn.open();
        const read = await endOf(other, launched.id);
        expect(read.status.state).toBe(COMPLETED);
        expect(launched.calls()).toBe(calls + 1);
      },
    );

    it('is canceled, and not taken up, when its host closes after its caller stopped it, the landed write unheard', async () => {
      const task = await landing();
      const asked = task.first.rpc('CancelTask', { id: task.id }).catch(() => undefined);
      await quietFor(50);
      const closing = task.first.bureau.shutdown();
      await quietFor(50);
      task.hear();
      await closing;
      await asked;
      const read = await endOf(await task.other(), task.id);
      expect(read.status.state).toBe(CANCELED);
      expect(task.calls()).toBe(0);
    });

    it('is canceled through the host that launched it while another host runs it', async () => {
      const turn = gate();
      const task = await cutOff('landed', undefined, turn.opened);
      const other = await task.other();
      await takesUp(other, () => task.calls() === 1);
      await task.store.comeBack();
      await leftBy(task.first);
      expect(await stateOf(task.first, task.id)).toBe(WORKING);
      await task.first.bureau.tasks.cancel(task.id);
      turn.open();
      await endOf(task.first, task.id, [other, task.first]);
      for (const host of [task.first, other]) {
        await endsCanceled(task.first, await readTask(host, task.id));
      }
      expect(task.calls()).toBe(1);
    });

    it.each(['back', 'still away'] as const)(
      'is canceled while it waits for an approval that another host asked for, its first host %s',
      async (first) => {
        const seen: Seen = [];
        const task = await cutOff('landed', undefined, undefined, chargesThenReports(seen));
        const other = await task.other();
        await takesUp(other, () => task.calls() === 1);
        const review = await approvalOf(other.bureau, task.id);
        // The caller cannot answer it, so the task reads `WORKING` to it.
        await waitUntil(
          async () => {
            const view = await other.bureau.tasks.get(task.id);
            return view?.status === 'input-required';
          },
          { message: 'the task to wait for the approval' },
        );
        expect(await stateOf(other, task.id)).toBe(WORKING);
        if (first === 'back') {
          await task.store.comeBack();
          await leftBy(task.first);
        }
        const through = first === 'back' ? task.first : other;
        const answer = await through.rpc('CancelTask', { id: task.id });
        expect(answer.result.status.state).toBe(CANCELED);
        if (first === 'still away') {
          await task.store.comeBack();
          await leftBy(task.first);
        }
        for (const host of [task.first, other]) {
          const refused = await throwingRejectionOf(settle(host, review.id, 'approved'));
          expect(refused).toThrow('was canceled');
        }
        await maintain([other, task.first]);
        for (const host of [task.first, other]) {
          expect(await stateOf(host, task.id)).toBe(CANCELED);
          expect(host.world.charges).toEqual([]);
        }
        const record = await other.bureau.internals.taskRegistry.record(task.id);
        expect(record!.launchFailed).toBeUndefined();
        expect([task.calls(), seen.length]).toEqual([1, 0]);
      },
    );

    it.each(['started', 'open'] as const)(
      'fails the task on both hosts when it was refused and another host has %s',
      async (opened) => {
        let other: Host | undefined;
        const task = await cutOff('refused', async (host) => {
          if (opened === 'open') other = await host.other(0);
        });
        other ??= await task.other();
        other.world.runtime.moveTo(LEASE_OVER);
        await maintain([other]);
        await task.store.comeBack();
        await didNotStart(task, [task.first, other]);
      },
    );

    it('is canceled by its caller while the launch is undecided', async () => {
      const task = await cutOff('refused');
      await task.store.comeBack();
      const answer = await task.first.rpc('CancelTask', { id: task.id });
      expect(answer.result.status.state).toBe(CANCELED);
      await maintain([task.first]);
      expect(await stateOf(task.first, task.id)).toBe(CANCELED);
      expect(task.calls()).toBe(0);
    });

    it('is left to the host that stalled when that launches it before the cancel of one that starts', async () => {
      const turn = gate();
      let launch: ReturnType<Seam['holdWrite']>;
      const task = await sent(async ({ seam }) => {
        launch = seam.holdWrite(launching);
        cleanups.push(() => launch.release());
      }, turn.opened);
      await launch!.reached;
      const seam = seamStorage(task.shared);
      const canceling = seam.holdRead((key) => key === `attr:${task.id}`);
      cleanups.push(() => canceling.release());
      const opening = task.other(LEASE_OVER, {}, seam.storage);
      await canceling.reached;
      // The first host is awake again: it renews its claim, and its launch lands.
      task.first.world.runtime.moveTo(LEASE_OVER);
      launch!.release();
      await takesUp(task.first, () => task.calls() === 1);
      canceling.release();
      const other = await opening;
      await maintain([other]);
      for (const host of [task.first, other]) expect(await stateOf(host, task.id)).toBe(WORKING);
      const record = await other.bureau.internals.taskRegistry.record(task.id);
      expect(record!.launchFailed).toBeUndefined();
      turn.open();
      await answered(task, [task.first, other]);
    });

    it('fails the task once when a host that stalled finds its run canceled', async () => {
      let launch: ReturnType<Seam['holdWrite']>;
      const task = await sent(async ({ seam }) => {
        launch = seam.holdWrite(launching);
        cleanups.push(() => launch.release());
      });
      await launch!.reached;
      const stream = await task.first.follow('SubscribeToTask', { id: task.id });
      const seam = seamStorage(task.shared);
      const settling = seam.holdWrite(settles(task.id));
      const opening = task.other(LEASE_OVER, {}, seam.storage);
      cleanups.push(() => settling.release());
      await settling.reached;
      // The workflow is canceled, and nobody has said how the task ended.
      expect(await stateOf(task.first, task.id)).toBe(WORKING);
      launch!.release();
      const read = await endOf(task.first, task.id);
      expect([read.status.state, textOf(read)]).toEqual([FAILED, DID_NOT_START]);
      settling.release();
      await didNotStart(task, [task.first, await opening]);
      expect(await endsTold(stream)).toEqual([FAILED]);
    });
  });
}
