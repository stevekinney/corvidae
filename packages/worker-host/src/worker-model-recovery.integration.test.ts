/**
 * COR-3260 AC9: a Worker process killed with `SIGKILL` after `send` began, restarted over the same
 * records on disk, makes no second provider call. A real engine and server run here; each Worker is
 * a child process. The processes start at module scope, under each wait's own hang guard.
 */
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BunSQLiteStorage } from '@lostgradient/storage-bun-sqlite';
import { spawnWithHangGuard, waitUntil } from '@lostgradient/testing';

import {
  createEngineRig,
  createEnrolledMachine,
  TRANSPORTS,
  type Transport,
} from './weft-worker.test-support.ts';

const CHILD = require.resolve('./worker-model-recovery.child.test-support.ts');

async function killedMidSend(transport: Transport) {
  const directory = mkdtempSync(join(tmpdir(), 'corvidae-model-recovery-'));
  const storagePath = join(directory, 'worker.sqlite');
  const logPath = join(directory, 'provider-calls.jsonl');
  const rig = await createEngineRig({ leaseMilliseconds: 1500 });
  // The same identifiers in every process: the enrollment is made from a fixed sequence.
  const machine = await createEnrolledMachine();
  const children: ReturnType<typeof spawnWithHangGuard<'ignore', 'ignore', 'inherit'>>[] = [];
  const spawn = (mode: 'hang' | 'answer') => {
    const child = spawnWithHangGuard(
      [process.execPath, CHILD, rig.server.url, transport, storagePath, logPath, mode],
      { stdout: 'ignore' },
    );
    children.push(child);
    return child;
  };
  const lines = () => {
    try {
      return readFileSync(logPath, 'utf8').trim().split('\n');
    } catch {
      return [];
    }
  };
  try {
    rig.claims.header = machine.connectionClaim();
    const handle = await rig.start('model', {
      model: 'model-one',
      tools: [],
      input: { prompt: 'hello' },
    });
    const [operationId] = await rig.dispatched();
    const first = spawn('hang');
    await waitUntil(() => lines().length === 1, { message: 'the first provider call' });
    first.kill('SIGKILL');
    await first.exited;
    // What the killed process left, read before another opens it.
    const records = new BunSQLiteStorage(storagePath);
    const left = await records.get(`worker-host:model-call:${operationId}`);
    records[Symbol.dispose]();
    spawn('answer');
    const result = await handle.result();
    const task = await rig.task(operationId!);
    const operations = await rig.operations();
    return {
      left: left === null ? undefined : (JSON.parse(new TextDecoder().decode(left)) as unknown),
      killedBy: first.signalCode,
      result,
      calls: lines().map((line) => JSON.parse(line) as unknown),
      attempt: task.attempt,
      operations: operations.length,
      installation: { installationId: machine.installationId, generation: machine.generation },
    };
  } finally {
    for (const child of children) child.kill('SIGKILL');
    await Promise.all(children.map((child) => child.exited));
    await rig.stop();
    rmSync(directory, { recursive: true, force: true });
  }
}

const observed = new Map<Transport, Awaited<ReturnType<typeof killedMidSend>>>();
for (const transport of TRANSPORTS) observed.set(transport, await killedMidSend(transport));

describe('AC9', () => {
  for (const transport of TRANSPORTS) {
    test(`${transport}: a Worker killed after send began is not asked again after a restart`, () => {
      const seen = observed.get(transport)!;
      expect(seen.killedBy).toBe('SIGKILL');
      // On disk before the send, which is all the killed process ever got to write.
      expect(seen.left).toMatchObject({ state: 'sending', published: false });
      // One provider call in two processes, made by the installation the claim names.
      expect(seen.calls).toEqual([seen.installation]);
      expect(seen.result).toEqual({ status: 'ambiguous', dispatched: true });
      expect(seen.attempt).toBe(2);
      expect(seen.operations).toBe(1);
    });
  }
});
