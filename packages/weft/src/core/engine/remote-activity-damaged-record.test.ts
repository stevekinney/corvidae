/**
 * A task record that cannot be read, on the key a run needs (COR-3676). A run that needs the key for
 * the first time gets its own task there. Any other enqueue leaves the bytes alone, because they may
 * be the task it enqueued before, which may already have run (COR-219).
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';

import { MemoryStorage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { bunServerHost } from '../../bun-host.ts';
import { activity, Engine, workflow } from '../../index.ts';
import { serve } from '../../server/index.ts';
import { KEYS } from '../../storage/keys.ts';
import { encode } from '../codec.ts';
import { taskAttemptKey } from '../task-ledger/task-attempt-keys.ts';
import { taskLedgerKey } from '../task-ledger/task-ledger.ts';
import { taskResultDeliveryKey } from '../task-ledger/task-result-delivery.ts';
import { readStoredTask } from '../task-ledger/unreadable-task-record.ts';
import type { PendingAsyncActivity } from './async-activity-records.ts';
import { getInternals } from './internals.ts';

const RUN = 'asked';
const TASK = `async-act:v1:${RUN}:0:1`;
const LEDGER_KEY = taskLedgerKey(TASK);
const TOKEN_KEY = KEYS.asyncActivity(RUN, TASK);

/** The speculation takes step 0, and its branch starts at step 1. */
const SPECULATED = `async-act:v1:${RUN}:1:1`;
const SPECULATED_KEY = taskLedgerKey(SPECULATED);
const SPECULATED_TOKEN = KEYS.asyncActivity(RUN, SPECULATED);

const damages = {
  'of the wrong shape': encode({ state: 'queued' }),
  'cut short': encode({ state: 'queued', input: 'a longer value' }).slice(0, 12),
};

const cleanups: Array<() => unknown> = [];
let reported: ReturnType<typeof spyOn<Console, 'error'>>;

beforeEach(() => {
  reported = spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  reported.mockRestore();
});

function reports(): number {
  return reported.mock.calls.filter(([text]) => String(text).includes(LEDGER_KEY)).length;
}

function open(storage: MemoryStorage): Engine {
  const engine = new Engine({ storage, activityExecution: { mode: 'remote' } });
  const greet = activity({ name: 'greet', execute: async (input: string) => input });
  engine.register(
    workflow({ name: 'greeting' })
      .activities({ greet })
      .execute(async function* (context, input: string) {
        return yield* context.run(greet, input);
      }),
  );
  cleanups.push(() => engine[Symbol.dispose]());
  return engine;
}

async function task(storage: MemoryStorage) {
  const bytes = await storage.get(LEDGER_KEY);
  const stored = bytes === null ? undefined : readStoredTask(bytes);
  return stored?.readable === true ? stored.record : undefined;
}

async function enqueued(storage: MemoryStorage, input: string): Promise<void> {
  const isStored = async () => {
    const record = await task(storage);
    return record?.input === input;
  };
  await waitUntil(isStored, { message: `the task of the run given "${input}"` });
}

/** Another task, whose operation ID begins with the whole of {@link TASK}. */
const NEIGHBOR = `${TASK}0`;
const HISTORY = encode('history');

/** Store a row for one attempt of the task and one for its deliveries, and give back their keys. */
async function seedHistory(storage: MemoryStorage, operationId: string): Promise<string[]> {
  const keys = [taskAttemptKey(operationId, 'digest'), taskResultDeliveryKey(operationId)];
  for (const key of keys) await storage.put(key, HISTORY);
  return keys;
}

/** The error the run ends with, once it has. */
async function failure(engine: Engine): Promise<string> {
  let error: string | undefined;
  await waitUntil(
    async () => {
      const state = await engine.get(RUN);
      if (state?.status === 'failed') error = state.error;
      return error !== undefined;
    },
    { message: 'the run to fail' },
  );
  return error!;
}

/** Run `during` once, inside the next read of the task's record, after its bytes were read. */
function afterNextRead(storage: MemoryStorage, during: () => Promise<unknown>): void {
  const read = storage.get.bind(storage);
  let ran = false;
  storage.get = async (key) => {
    const value = await read(key);
    if (key === LEDGER_KEY && !ran) {
      ran = true;
      await during();
    }
    return value;
  };
}

// A branch that rolls back gives its step to the next call, which then has the same operation ID. The
// next call is a first enqueue only because the branch's call stored nothing under it.
it('is not enqueued by a call in a speculative branch, whose step the next call takes', async () => {
  const storage = new MemoryStorage();
  const engine = open(storage);
  const greet = activity({ name: 'greet', execute: async (input: string) => input });
  let left: Array<Uint8Array | null> | undefined;
  engine.register(
    workflow({ name: 'speculating' })
      .activities({ greet })
      .execute(async function* (context) {
        try {
          yield* context.speculate(async function* (branch) {
            return yield* branch.run(greet, 'speculated');
          });
        } catch {
          left = await Promise.all([storage.get(SPECULATED_KEY), storage.get(SPECULATED_TOKEN)]);
        }
        return yield* context.run(greet, 'next');
      }),
  );

  await engine.start('speculating', undefined, { id: RUN });

  await waitUntil(
    async () => {
      const bytes = await storage.get(SPECULATED_KEY);
      const stored = bytes === null ? undefined : readStoredTask(bytes);
      return stored?.readable === true && stored.record.input === 'next';
    },
    { message: "the next call's task to take the branch's operation ID" },
  );
  expect(left).toEqual([null, null]);
});

for (const [kind, damaged] of Object.entries(damages)) {
  describe(`a task record ${kind}`, () => {
    for (const how of ['start-new', 'purgeById'] as const) {
      it(`is replaced by the task of a run started again with ${how}, and reported once`, async () => {
        const storage = new MemoryStorage();
        const engine = open(storage);
        await engine.start('greeting', 'old', { id: RUN });
        await enqueued(storage, 'old');
        await engine.cancel(RUN);
        await storage.put(LEDGER_KEY, damaged);

        if (how === 'purgeById') {
          expect(await engine.purgeById(RUN)).toBe(true);
          await engine.start('greeting', 'new', { id: RUN });
        } else {
          await engine.start('greeting', 'new', { id: RUN, onTerminalConflict: how });
        }
        await enqueued(storage, 'new');

        expect(await task(storage)).toMatchObject({ state: 'queued', attempt: 1 });
        expect(reports()).toBe(1);
      });
    }

    it('leaves none of its history to the task that replaces it, and that of another task alone', async () => {
      const storage = new MemoryStorage();
      const engine = open(storage);
      const server = serve({
        host: bunServerHost,
        engine,
        port: 0,
        unauthenticatedAccess: 'allow',
      });
      cleanups.push(() => server.stop());
      await server.ready;
      const read = async (path: string) => {
        const response = await fetch(new URL(`/api/v1/tasks/detail/${path}`, server.url));
        return (await response.json()) as { attempts?: unknown[]; deliveries?: unknown[] };
      };
      const answer = async (attemptToken: string, workerId: string) => {
        const response = await fetch(new URL('/v1/tasks/default/result', server.url), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            operationId: TASK,
            workerId,
            attemptToken,
            status: 'completed',
            value: 'late',
          }),
        });
        return response.status;
      };

      await engine.start('greeting', 'old', { id: RUN });
      await enqueued(storage, 'old');
      const poll = new URL('/v1/tasks/default?activity=greeting.greet&timeout=0', server.url);
      let claim: { attemptToken: string; workerId: string } | undefined;
      await waitUntil(
        async () => {
          const response = await fetch(poll);
          if (response.status === 200) claim = (await response.json()) as typeof claim;
          return claim !== undefined;
        },
        { message: 'the old task to be claimed' },
      );
      const { attemptToken, workerId } = claim!;
      expect(await answer(attemptToken, 'someone-else')).toBe(403);
      const task = encodeURIComponent(TASK);
      const before = await read(task);
      expect(before.attempts).toHaveLength(1);
      const deliveredBefore = await read(`${task}/deliveries`);
      expect(deliveredBefore.deliveries).toHaveLength(1);
      const neighbors = await seedHistory(storage, NEIGHBOR);

      await engine.cancel(RUN);
      await storage.put(LEDGER_KEY, damaged);
      await engine.start('greeting', 'new', { id: RUN, onTerminalConflict: 'start-new' });
      await enqueued(storage, 'new');

      expect(await answer(attemptToken, workerId)).toBe(403);
      const details = await read(task);
      expect(details).toMatchObject({ attempts: [] });
      const deliveries = await read(`${task}/deliveries`);
      expect(deliveries).toMatchObject({ deliveries: [] });
      for (const key of neighbors) expect(await storage.get(key)).toEqual(HISTORY);
    });

    it('keeps its history when the write that would replace it is refused', async () => {
      const storage = new MemoryStorage();
      const engine = open(storage);
      await storage.put(LEDGER_KEY, damaged);
      const history = await seedHistory(storage, TASK);
      const later = encode({ state: 'damaged later' });
      const commit = storage.conditionalBatch.bind(storage);
      storage.conditionalBatch = async (conditions, operations) => {
        if (operations.some((operation) => operation.key === LEDGER_KEY)) {
          await storage.put(LEDGER_KEY, later);
        }
        return commit(conditions, operations);
      };

      await engine.start('greeting', 'new', { id: RUN });

      expect(await failure(engine)).toContain(LEDGER_KEY);
      expect(await storage.get(LEDGER_KEY)).toEqual(later);
      for (const key of history) expect(await storage.get(key)).toEqual(HISTORY);
    });

    it('is kept when other damaged bytes take its place before the write', async () => {
      const storage = new MemoryStorage();
      const engine = open(storage);
      await storage.put(LEDGER_KEY, damaged);
      const later = encode({ state: 'damaged later' });
      afterNextRead(storage, () => storage.put(LEDGER_KEY, later));

      await engine.start('greeting', 'new', { id: RUN });

      expect(await failure(engine)).toContain(LEDGER_KEY);
      expect(await storage.get(LEDGER_KEY)).toEqual(later);
    });

    it('is kept when the run was recovered', async () => {
      const storage = new MemoryStorage();
      const before = open(storage);
      await before.start('greeting', 'old', { id: RUN });
      await enqueued(storage, 'old');
      before[Symbol.dispose]();
      await storage.put(LEDGER_KEY, damaged);

      const engine = open(storage);
      await engine.recoverAll();

      expect(await failure(engine)).toContain(LEDGER_KEY);
      expect(await storage.get(LEDGER_KEY)).toEqual(damaged);
      expect(reports()).toBe(1);
    });

    it('is kept when the run was recovered and the token of its call is gone', async () => {
      const storage = new MemoryStorage();
      const before = open(storage);
      await before.start('greeting', 'old', { id: RUN });
      await enqueued(storage, 'old');
      before[Symbol.dispose]();
      await storage.put(LEDGER_KEY, damaged);
      // The answer took the token, and nothing else says that the task was ever enqueued.
      await storage.delete(TOKEN_KEY);

      const engine = open(storage);
      await engine.recoverAll();

      expect(await failure(engine)).toContain(LEDGER_KEY);
      expect(await storage.get(LEDGER_KEY)).toEqual(damaged);
    });

    it('is kept when the run was suspended and resumed', async () => {
      const storage = new MemoryStorage();
      const engine = open(storage);
      await engine.start('greeting', 'old', { id: RUN });
      await enqueued(storage, 'old');
      await engine.suspend(RUN);
      await storage.put(LEDGER_KEY, damaged);
      await storage.delete(TOKEN_KEY);

      await engine.resume(RUN);

      expect(await failure(engine)).toContain(LEDGER_KEY);
      expect(await storage.get(LEDGER_KEY)).toEqual(damaged);
    });

    it('is kept when the call was already waiting for an answer', async () => {
      const storage = new MemoryStorage();
      const engine = open(storage);
      await storage.put(LEDGER_KEY, damaged);
      await storage.put(TOKEN_KEY, encode({ version: 1, token: TASK }));

      await engine.start('greeting', 'new', { id: RUN });

      expect(await failure(engine)).toContain(LEDGER_KEY);
      expect(await storage.get(LEDGER_KEY)).toEqual(damaged);
    });

    it('is kept when another engine has taken the answer this one was waiting for', async () => {
      const storage = new MemoryStorage();
      const engine = open(storage);
      await storage.put(LEDGER_KEY, damaged);
      // That answer deleted the stored token. This engine still has it in memory.
      const waiting = { token: TASK, workflowId: RUN } as PendingAsyncActivity;
      getInternals(engine).pendingAsyncActivities.set(TASK, waiting);

      await engine.start('greeting', 'new', { id: RUN });

      expect(await failure(engine)).toContain(LEDGER_KEY);
      expect(await storage.get(LEDGER_KEY)).toEqual(damaged);
    });

    it('is kept when another engine takes the run over before the write', async () => {
      const storage = new MemoryStorage();
      const engine = open(storage);
      await storage.put(LEDGER_KEY, damaged);
      // The other engine replays the run and stores the call's token again.
      afterNextRead(storage, () => storage.put(TOKEN_KEY, encode({ version: 1, token: TASK })));

      await engine.start('greeting', 'new', { id: RUN });

      expect(await failure(engine)).toContain(LEDGER_KEY);
      expect(await storage.get(LEDGER_KEY)).toEqual(damaged);
    });

    it("is kept when a host's own dispatch meets it", async () => {
      const storage = new MemoryStorage();
      const engine = open(storage);
      const server = serve({
        host: bunServerHost,
        engine,
        port: 0,
        unauthenticatedAccess: 'allow',
      });
      cleanups.push(() => server.stop());
      await server.ready;
      const key = taskLedgerKey('by-host');
      await storage.put(key, damaged);

      const dispatched = await server
        .dispatchTask({
          operationId: 'by-host',
          activityName: 'greeting.greet',
          workflowType: 'greeting',
          input: 'new',
        })
        .catch(() => false);

      expect(dispatched).toBe(false);
      expect(await storage.get(key)).toEqual(damaged);
    });
  });
}
