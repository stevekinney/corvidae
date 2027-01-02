/**
 * `engine.cancel(workflowId, { expected })` between several engines that share one store: it ends
 * the run it was decided on, and leaves alone one that another engine took up, or launched, up to
 * the very batch that would have ended it. Registered per store, in Weft on Bun SQLite and in
 * `testing/weft-postgres` on Postgres.
 */
import type { Storage } from '@lostgradient/storage';
import { waitForCondition } from '@lostgradient/testing/fake-timers';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { afterEach, describe, expect, it } from 'bun:test';

import { Engine } from '../core/engine/index.ts';
import { workflow, type CancelWorkflowExpectation, type WorkflowContext } from '../core/types.ts';

/** The step a run is in, which ends at once unless a case holds it. */
let step: { readonly begun: () => void; readonly ends: Promise<void> } | undefined;

const waits = workflow({ name: 'waits' }).execute(async function* (context: WorkflowContext) {
  yield* context.run(async () => {
    step?.begun();
    await step?.ends;
  });
  yield* context.waitForSignal('go');
  return 'done';
});

const sleeps = workflow({ name: 'sleeps' }).execute(async function* (context: WorkflowContext) {
  yield* context.sleep('1s');
  return 'done';
});

const START = 5_000_000;
/** Late enough that every claim taken at {@link START} has run out. */
const LATER = START + 60_000;
const ID = 'conditional-cancel';

/** `storage` for one engine, which does not close it, with its next conditional batch held on demand. */
function heldStorage(storage: Storage) {
  let hold: { reached(): void; readonly released: Promise<void> } | undefined;
  const proxy = new Proxy(storage, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property === Symbol.dispose || property === Symbol.asyncDispose) return () => undefined;
      if (typeof value !== 'function') return value;
      if (property !== 'conditionalBatch') return value.bind(target);
      return async (...batch: unknown[]) => {
        const held = hold;
        hold = undefined;
        held?.reached();
        await held?.released;
        return value.apply(target, batch);
      };
    },
  });
  return {
    storage: proxy,
    /** Holds the next conditional batch. */
    holdBatch() {
      const reached = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      hold = { reached: reached.resolve, released: released.promise };
      return { reached: reached.promise, release: released.resolve };
    },
  };
}

/** Registers the cases for one kind of store. */
export function describeConditionalCancel(
  name: string,
  open: () => Promise<{ readonly storage: Storage; close(): Promise<void> }>,
): void {
  describe(`a conditional cancel, on ${name}`, () => {
    const cleanups: Array<() => unknown> = [];
    afterEach(async () => {
      for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
    });

    async function opened() {
      const { storage, close } = await open();
      cleanups.push(close);
      return {
        storage,
        async engine(now: number, inlineLaunchScheduling: 'event-loop' | 'manual' = 'event-loop') {
          const seam = heldStorage(storage);
          const engine = await Engine.create({
            storage: seam.storage,
            workflows: { waits },
            ownership: 'workflow-lease',
            getNow: () => now,
            workflowClaimTtl: '3s',
            workflowClaimRenewInterval: '1s',
            backgroundTasks: 'manual',
            startScheduler: false,
            recover: false,
            inlineLaunchScheduling,
          });
          let closed = false;
          const dispose = async () => {
            if (!closed) await engine[Symbol.asyncDispose]();
            closed = true;
          };
          cleanups.push(dispose);
          return { engine, dispose, holdBatch: seam.holdBatch };
        },
      };
    }
    type Host = Awaited<ReturnType<Awaited<ReturnType<typeof opened>>['engine']>>;

    /** What `host` reads of the run, as a caller decides on it. */
    async function seenBy({ engine }: Host): Promise<CancelWorkflowExpectation> {
      const state = await engine.get(ID);
      const claim = await engine.claimHolder(ID);
      return { status: state!.status, claimEpoch: claim?.epoch ?? null };
    }

    /** `host` takes the run, from an engine that let go of it or whose claim has run out. */
    async function takeUp({ engine }: Host): Promise<void> {
      await engine.recoverAll();
      await waitForCondition(
        async () => {
          await engine.runMaintenance();
          const claim = await engine.claimHolder(ID);
          return claim?.heldByThisProcess === true;
        },
        { label: 'the engine to take the run' },
      );
    }

    /** Waits until `host` runs what it started, which it does not do at once. */
    async function begun(host: Host): Promise<void> {
      await waitForCondition(
        async () => {
          const { status } = await seenBy(host);
          return status === 'running';
        },
        { label: 'the run to begin' },
      );
    }

    async function goesOn({ engine }: Host): Promise<void> {
      const handle = engine.getHandle(ID);
      await handle.signal('go');
      expect(await handle.result()).toBe('done');
    }

    it('ends the run when its status and its claim are as expected', async () => {
      const store = await opened();
      const owner = await store.engine(START);
      await owner.engine.start('waits', null, { id: ID });
      const other = await store.engine(LATER);
      const claim = await other.engine.claimHolder(ID);
      expect(claim).toEqual({ heldByAnyProcess: false, heldByThisProcess: false, epoch: 1 });

      const outcome = await other.engine.cancel(ID, {
        expected: { status: 'running', claimEpoch: 1 },
      });

      expect(outcome).toEqual({ workflowId: ID, status: 'cancel-requested' });
      expect(await other.engine.get(ID)).toMatchObject({ status: 'cancelled' });
      expect(await other.engine.claimHolder(ID)).toMatchObject({ heldByAnyProcess: false });
    });

    it('ends a launch that is still queued in its own engine, which reads as pending', async () => {
      const store = await opened();
      const owner = await store.engine(START, 'manual');
      await owner.engine.start('waits', null, { id: ID });
      const expected = await seenBy(owner);
      expect(expected).toEqual({ status: 'pending', claimEpoch: 1 });
      const outcome = await owner.engine.cancel(ID, { expected });
      expect(outcome.status).toBe('cancel-requested');
      expect(await owner.engine.get(ID)).toMatchObject({ status: 'cancelled' });
    });

    it('changes nothing when another engine took the run before the cancel', async () => {
      const store = await opened();
      const owner = await store.engine(START);
      await owner.engine.start('waits', null, { id: ID });
      await begun(owner);
      const expected = await seenBy(owner);
      expect(expected).toEqual({ status: 'running', claimEpoch: 1 });
      const next = await store.engine(LATER);
      await takeUp(next);
      const outcome = await owner.engine.cancel(ID, { expected });
      expect(outcome).toEqual({ workflowId: ID, status: 'changed' });
      await goesOn(next);
    });

    it('changes nothing when another engine takes the run as the ending batch is written', async () => {
      const store = await opened();
      const owner = await store.engine(START);
      await owner.engine.start('waits', null, { id: ID });
      const canceling = await store.engine(LATER);
      const expected = await seenBy(canceling);
      const batch = canceling.holdBatch();
      const outcome = canceling.engine.cancel(ID, { expected });
      await batch.reached;
      const next = await store.engine(LATER);
      await takeUp(next);
      batch.release();
      expect(await outcome).toEqual({ workflowId: ID, status: 'changed' });
      expect(await next.engine.claimHolder(ID)).toMatchObject({ epoch: 2 });
      await goesOn(next);
    });

    it('changes nothing when the engine that prepared the run launches it, under the same claim', async () => {
      const store = await opened();
      const owner = await store.engine(START);
      const prepared = await owner.engine.prepare('waits', null, { id: ID });
      const canceling = await store.engine(LATER);
      const expected = await seenBy(canceling);
      expect(expected).toEqual({ status: 'pending', claimEpoch: 1 });
      const batch = canceling.holdBatch();
      const outcome = canceling.engine.cancel(ID, { expected });
      await batch.reached;
      await prepared.launch();
      batch.release();
      expect(await outcome).toEqual({ workflowId: ID, status: 'changed' });
      expect(await canceling.engine.claimHolder(ID)).toMatchObject({ epoch: 1 });
      await goesOn(owner);
    });

    it('leaves a run in its step when its own engine expected another claim or status', async () => {
      const store = await opened();
      const inTheStep = Promise.withResolvers<void>();
      const held = Promise.withResolvers<void>();
      step = { begun: inTheStep.resolve, ends: held.promise };
      cleanups.push(() => {
        held.resolve();
        step = undefined;
      });
      const owner = await store.engine(START);
      await owner.engine.start('waits', null, { id: ID });
      await inTheStep.promise;
      for (const expected of [
        { status: 'running', claimEpoch: 7 },
        { status: 'running', claimEpoch: null },
        { status: 'pending', claimEpoch: 1 },
      ] as const) {
        const outcome = await owner.engine.cancel(ID, { expected });
        expect(outcome).toEqual({ workflowId: ID, status: 'changed' });
      }
      held.resolve();
      await goesOn(owner);
    });

    describe.each(['none', 'lease', 'workflow-lease'] as const)(
      'with ownership %s',
      (ownership) => {
        const claimEpoch = ownership === 'workflow-lease' ? 1 : null;
        const others: CancelWorkflowExpectation[] = [
          { status: 'running', claimEpoch: 7 },
          { status: 'running', claimEpoch: claimEpoch === null ? 1 : null },
          { status: 'pending', claimEpoch },
        ];

        /** An engine that polls its timers, by a clock that a case moves. */
        async function polling() {
          const { storage, close } = await open();
          cleanups.push(close);
          let now = START;
          const engine = await Engine.create({
            storage: heldStorage(storage).storage,
            workflows: { waits, sleeps },
            ownership,
            getNow: () => now,
            schedulerPollIntervalMs: 5,
          });
          cleanups.push(() => engine[Symbol.asyncDispose]());
          /** Starts a run and waits until the timer of its sleep is stored. */
          const asleep = async () => {
            const handle = await engine.start('sleeps', null, { id: ID });
            await waitForCondition(
              async () => {
                for await (const _ of storage.scan('wf-deadline:')) return true;
                return false;
              },
              { label: 'the run to sleep' },
            );
            return handle;
          };
          return { engine, asleep, pass: (milliseconds: number) => (now += milliseconds) };
        }

        it.each(others)(
          'lets a sleeping run wake after it changed nothing (%p)',
          async (expected) => {
            const { engine, asleep, pass } = await polling();
            const handle = await asleep();
            const outcome = await engine.cancel(ID, { expected });
            expect(outcome).toEqual({ workflowId: ID, status: 'changed' });
            pass(1_000);
            expect(await handle.result()).toBe('done');
            expect(await engine.get(ID)).toMatchObject({ status: 'completed' });
          },
        );

        it.each(others)(
          'lets a run end its step after it changed nothing (%p)',
          async (expected) => {
            const inTheStep = Promise.withResolvers<void>();
            const held = Promise.withResolvers<void>();
            step = { begun: inTheStep.resolve, ends: held.promise };
            cleanups.push(() => {
              held.resolve();
              step = undefined;
            });
            const { engine } = await polling();
            const handle = await engine.start('waits', null, { id: ID });
            await inTheStep.promise;
            const outcome = await engine.cancel(ID, { expected });
            expect(outcome).toEqual({ workflowId: ID, status: 'changed' });
            held.resolve();
            await handle.signal('go');
            expect(await handle.result()).toBe('done');
          },
        );

        it('ends the run that is as expected', async () => {
          const { engine, asleep } = await polling();
          await asleep();
          const outcome = await engine.cancel(ID, { expected: { status: 'running', claimEpoch } });
          expect(outcome).toEqual({ workflowId: ID, status: 'cancel-requested' });
          expect(await engine.get(ID)).toMatchObject({ status: 'cancelled' });
        });
      },
    );

    it('changes nothing when another engine took the run and let go of it since', async () => {
      const store = await opened();
      const owner = await store.engine(START);
      await owner.engine.start('waits', null, { id: ID });
      await begun(owner);
      await owner.dispose();
      const canceling = await store.engine(LATER);
      const expected = await seenBy(canceling);

      const between = await store.engine(LATER);
      await takeUp(between);
      await between.dispose();
      // It reads as it did: it runs, and no engine has it.
      const claim = await canceling.engine.claimHolder(ID);
      expect(claim?.heldByAnyProcess ?? false).toBe(false);
      const { status } = await seenBy(canceling);
      expect(status).toBe(expected.status);

      const outcome = await canceling.engine.cancel(ID, { expected });
      expect(outcome).toEqual({ workflowId: ID, status: 'changed' });
      const next = await store.engine(LATER);
      await takeUp(next);
      await goesOn(next);
    });

    it('changes nothing when who holds the run cannot be read', async () => {
      const store = await opened();
      const owner = await store.engine(START);
      await owner.engine.start('waits', null, { id: ID });
      await begun(owner);
      const holder = `wf-owner-holder:${ID}`;
      const kept = (await store.storage.get(holder))!;
      await store.storage.put(holder, new TextEncoder().encode('garbage'));
      const other = await store.engine(LATER);
      const expected = await seenBy(other);
      expect(expected.claimEpoch).toBeNull();
      const outcome = await other.engine.cancel(ID, { expected });
      expect(outcome).toEqual({ workflowId: ID, status: 'changed' });
      await store.storage.put(holder, kept);
      await goesOn(owner);
    });

    it('throws when there is no workflow with the id', async () => {
      const store = await opened();
      const { engine } = await store.engine(START);
      const expected = { status: 'running', claimEpoch: null } as const;
      const thrown = await throwingRejectionOf(engine.cancel(ID, { expected }));
      expect(thrown).toThrow('was not found');
    });

    it('says how the run ended when it has ended', async () => {
      const store = await opened();
      const owner = await store.engine(START);
      await owner.engine.start('waits', null, { id: ID });
      const expected = await seenBy(owner);
      await goesOn(owner);
      expect(await owner.engine.cancel(ID, { expected })).toEqual({
        workflowId: ID,
        status: 'already-terminal',
        terminalStatus: 'completed',
      });
    });

    it('takes a claim that was released as what it expects', async () => {
      const store = await opened();
      const owner = await store.engine(START);
      await owner.engine.start('waits', null, { id: ID });
      await owner.dispose();
      const canceling = await store.engine(LATER);
      const expected = await seenBy(canceling);
      expect(expected.claimEpoch).toBe(1);

      const batch = canceling.holdBatch();
      const outcome = canceling.engine.cancel(ID, { expected });
      await batch.reached;
      const next = await store.engine(LATER);
      await takeUp(next);
      batch.release();
      expect(await outcome).toMatchObject({ status: 'changed' });

      await next.dispose();
      const again = await canceling.engine.cancel(ID, { expected: await seenBy(canceling) });
      expect(again.status).toBe('cancel-requested');
    });
  });
}
