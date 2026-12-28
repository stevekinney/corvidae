/**
 * A store written before COR-3676 still opens, and its waiting remote tasks finish.
 *
 * `tests/stored-records/waiting-remote-tasks.json` holds every row of such a store, frozen from the
 * commit it names. Never regenerate it: a change that makes this fail breaks stores that exist.
 */
import { afterEach, expect, it } from 'bun:test';

import { MemoryStorage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import frozen from '../../tests/stored-records/waiting-remote-tasks.json';
import { bunServerHost } from '../bun-host.ts';
import { decodeRemoteTaskRecord, taskLedgerKey } from '../core/task-ledger/task-ledger.ts';
import { activity, Engine, workflow } from '../index.ts';
import { serve, type WeftServer } from './index.ts';

const RUNS = ['queued', 'claimed', 'delayed'];

let engine: Engine | undefined;
let server: WeftServer | undefined;
afterEach(async () => {
  await server?.stop();
  engine?.[Symbol.dispose]();
});

it('a store written before the change opens, and its waiting tasks finish', async () => {
  const storage = new MemoryStorage();
  for (const [key, value] of frozen.entries as Array<[string, string]>) {
    await storage.put(key, Uint8Array.fromBase64(value));
  }
  engine = new Engine({
    storage,
    activityExecution: {
      mode: 'remote',
      retryPolicy: { maxAttempts: 5, initialBackoff: 1, backoffMultiplier: 1, maxBackoff: 1 },
    },
  });
  const greet = activity({ name: 'greet', execute: async (input: string) => input });
  engine.register(
    workflow({ name: 'greeting' })
      .activities({ greet })
      .execute(async function* (context, input: string) {
        return yield* context.run(greet, input);
      }),
  );
  await engine.recoverAll();
  server = serve({ host: bunServerHost, engine, port: 0, unauthenticatedAccess: 'allow' });
  await server.ready;

  const inputs: unknown[] = [];
  const queue = new URL('/v1/tasks/default', server.url).href;
  type Claim = { operationId: string; workerId: string; attemptToken: string };
  const answer = (task: Claim) =>
    fetch(`${queue}/result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...task, status: 'completed', value: 'done' }),
    });
  await waitUntil(
    async () => {
      const response = await fetch(`${queue}?activity=greeting.greet&timeout=0`);
      if (response.status === 200) {
        const task = (await response.json()) as Claim & { input: string };
        const { operationId, workerId, attemptToken, input } = task;
        inputs.push(input);
        const answered = await answer({ operationId, workerId, attemptToken });
        expect(answered.ok).toBe(true);
      }
      return inputs.length === 4;
    },
    { message: 'the four stored tasks' },
  );

  expect(new Set(inputs)).toEqual(
    new Set([...RUNS.map((id) => `input-${id}`), 'input-dispatched']),
  );
  for (const id of RUNS) {
    let result: unknown;
    const isCompleted = async () => {
      const run = await engine!.get(id);
      result = run?.result;
      return run?.status === 'completed';
    };
    await waitUntil(isCompleted, { message: `the run "${id}" to complete` });
    expect(result).toBe('done');
  }
  const dispatched = await storage.get(taskLedgerKey('dispatched-by-host'));
  expect(decodeRemoteTaskRecord(dispatched)).toMatchObject({ state: 'terminal' });
});
