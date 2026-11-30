import { afterAll, expect, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { processStartTime } from '../packages/process-lease/src/index.ts';
import { waitUntil } from '../testing/testing/src/wait-until.ts';
import { acquireDirectoryLock, queueDirectoryFor } from './directory-lock.ts';
import { outcomeOf, rethrow } from './module-scope-scenario.test-support.ts';

/**
 * The directory lock against real processes: it consults the process table (`ps`), so the
 * scenario runs at module scope, where no per-test clock applies, and its test rethrows what the
 * scenario recorded.
 */
const directory = await mkdtemp(join(tmpdir(), 'corvidae-directory-lock-'));
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

const holder = (command: string) => {
  const pidStartedAt = processStartTime(process.pid);
  return {
    pid: process.pid,
    ...(pidStartedAt === undefined ? {} : { pidStartedAt }),
    command,
    cwd: process.cwd(),
    acquiredAt: new Date().toISOString(),
  };
};

const queuedTickets = (lockDirectory: string): number => {
  const queue = queueDirectoryFor(lockDirectory);
  return existsSync(queue) ? readdirSync(queue).filter((name) => name.endsWith('.json')).length : 0;
};

const mutualExclusion = await outcomeOf(async () => {
  const lockDirectory = join(directory, 'state-lock');
  const order: string[] = [];
  const first = await acquireDirectoryLock({
    lockDirectory,
    holder: holder('first'),
    pollIntervalMs: 5,
  });
  const second = acquireDirectoryLock({
    lockDirectory,
    holder: holder('second'),
    pollIntervalMs: 5,
  }).then((lock) => {
    order.push('second');
    return lock;
  });
  await waitUntil(() => queuedTickets(lockDirectory) === 1, { message: 'the second ticket' });
  const third = acquireDirectoryLock({
    lockDirectory,
    holder: holder('third'),
    pollIntervalMs: 5,
  }).then((lock) => {
    order.push('third');
    return lock;
  });
  await waitUntil(() => queuedTickets(lockDirectory) === 2, { message: 'the third ticket' });
  expect(order).toEqual([]);
  await first.release();
  const secondLock = await second;
  expect(order).toEqual(['second']);
  await secondLock.release();
  const thirdLock = await third;
  expect(order).toEqual(['second', 'third']);
  await thirdLock.release();
  expect(existsSync(lockDirectory)).toBe(false);
  expect(queuedTickets(lockDirectory)).toBe(0);
});

test('holds one holder at a time and hands the lock over in arrival order', () => {
  rethrow(mutualExclusion);
});
