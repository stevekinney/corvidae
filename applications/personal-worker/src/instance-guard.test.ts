import { afterEach, describe, expect, test } from 'bun:test';
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';

import { acquireGuard, inspectGuard, type GuardRecord } from './instance-guard.ts';
import { freshDirectory, processTable, removeFreshDirectories } from './worker.test-support.ts';

afterEach(removeFreshDirectories);

const other = 4242;
const live = processTable(
  new Map([
    [process.pid, 'mine'],
    [other, 'theirs'],
  ]),
);
const alone = processTable(new Map([[process.pid, 'mine']]));

const lockPath = () => join(freshDirectory('guard'), 'instance.lock');

function record(overrides: Partial<GuardRecord> = {}): string {
  const value = {
    version: 1,
    pid: other,
    startedAt: 'theirs',
    token: 'theirs',
    ...overrides,
  } satisfies GuardRecord;
  return `${JSON.stringify(value)}\n`;
}

describe('instance guard', () => {
  test('records the holder, reports it running and releases it', async () => {
    const path = lockPath();
    expect(await inspectGuard(path, { processTable: alone })).toEqual({ state: 'stopped' });

    const held = await acquireGuard(path, { processTable: alone });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({
      version: 1,
      pid: process.pid,
      startedAt: 'mine',
    });
    expect(lstatSync(path).mode & 0o777).toBe(0o600);
    const { token } = JSON.parse(readFileSync(path, 'utf8')) as GuardRecord;
    expect(held.token).toBe(token);
    expect(await inspectGuard(path, { processTable: alone })).toEqual({
      state: 'running',
      pid: process.pid,
      token,
    });

    await held.release();
    expect(readdirSync(join(path, '..'))).toEqual([]);
  });

  test('refuses a guard a running process holds and leaves it unchanged', async () => {
    const path = lockPath();
    writeFileSync(path, record());

    expect(await throwingRejectionOf(acquireGuard(path, { processTable: live }))).toThrow(
      'held by running process 4242',
    );
    expect(readFileSync(path, 'utf8')).toBe(record());
    expect(readdirSync(join(path, '..'))).toEqual(['instance.lock']);
  });

  test.each([
    ['whose process is gone', alone],
    ['whose identifier now belongs to a later process', processTable(new Map([[other, 'later']]))],
  ])('reports and takes over a guard %s', async (_label, table) => {
    const path = lockPath();
    writeFileSync(path, record());
    const withSelf = {
      isAlive: (pid: number) => pid === process.pid || table.isAlive(pid),
      startTime: (pid: number) => (pid === process.pid ? 'mine' : table.startTime(pid)),
    };

    expect(await inspectGuard(path, { processTable: withSelf })).toEqual({
      state: 'stale',
      pid: other,
      token: 'theirs',
    });
    expect(readFileSync(path, 'utf8')).toBe(record());

    const held = await acquireGuard(path, { processTable: withSelf });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ pid: process.pid });
    await held.release();
  });

  test('refuses rather than calls stale a live process whose start cannot be read', async () => {
    const path = lockPath();
    writeFileSync(path, record());
    const unreadable = {
      isAlive: () => true,
      startTime: (pid: number) => (pid === process.pid ? 'mine' : undefined),
    };

    expect(await throwingRejectionOf(inspectGuard(path, { processTable: unreadable }))).toThrow(
      'Cannot read when process 4242 started',
    );
    expect(await throwingRejectionOf(acquireGuard(path, { processTable: unreadable }))).toThrow(
      'Cannot read when process 4242 started',
    );
    expect(readFileSync(path, 'utf8')).toBe(record());
  });

  test('does not so much as move a guard another process now holds', async () => {
    const path = lockPath();
    let attempted = false;
    const held = await acquireGuard(path, {
      processTable: live,
      beforeRemove: () => {
        attempted = true;
      },
    });
    writeFileSync(path, record());

    await held.release();
    expect(attempted).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe(record());
  });

  test('takes no guard when its own start cannot be read', async () => {
    const path = lockPath();
    const blind = { isAlive: () => true, startTime: () => undefined };

    expect(await throwingRejectionOf(acquireGuard(path, { processTable: blind }))).toThrow(
      'Cannot read when this process started',
    );
    expect(readdirSync(join(path, '..'))).toEqual([]);
  });

  test('calls stale a holder that exits while its start is being read', async () => {
    const path = lockPath();
    writeFileSync(path, record());
    let asked = 0;
    const exiting = {
      isAlive: () => {
        asked += 1;
        return asked === 1;
      },
      startTime: () => undefined,
    };

    expect(await inspectGuard(path, { processTable: exiting })).toEqual({
      state: 'stale',
      pid: other,
      token: 'theirs',
    });
  });

  test('keeps a guard that replaced the stale one between the check and the removal', async () => {
    const path = lockPath();
    writeFileSync(path, record({ pid: 999, token: 'dead' }));
    let replaced = 0;

    expect(
      await throwingRejectionOf(
        acquireGuard(path, {
          processTable: live,
          beforeRemove: () => {
            replaced += 1;
            rmSync(path);
            writeFileSync(path, record());
          },
        }),
      ),
    ).toThrow('held by running process 4242');

    expect(replaced).toBe(1);
    expect(readFileSync(path, 'utf8')).toBe(record());
    expect(readdirSync(join(path, '..'))).toEqual(['instance.lock']);
  });

  test('keeps a guard that replaced its own between the check and the release', async () => {
    const path = lockPath();
    const held = await acquireGuard(path, {
      processTable: live,
      beforeRemove: () => {
        rmSync(path);
        writeFileSync(path, record());
      },
    });

    await held.release();
    expect(readFileSync(path, 'utf8')).toBe(record());
    expect(readdirSync(join(path, '..'))).toEqual(['instance.lock']);
  });

  test('leaves a stale guard to the process already reclaiming it', async () => {
    const path = lockPath();
    writeFileSync(path, record({ pid: 999, token: 'dead' }));
    mkdirSync(`${path}.reclaiming`);
    writeFileSync(
      join(`${path}.reclaiming`, 'theirs.json'),
      JSON.stringify({
        pid: other,
        pidStartedAt: 'theirs',
        command: 'reclaim',
        cwd: '/',
        acquiredAt: new Date(0).toISOString(),
        token: 'theirs',
      }),
    );

    expect(await throwingRejectionOf(acquireGuard(path, { processTable: live }))).toThrow(
      'held by another process',
    );
    expect(readFileSync(path, 'utf8')).toBe(record({ pid: 999, token: 'dead' }));
  });

  test.each([
    ['text that is not JSON', 'SECRET-MARKER'],
    ['a missing field', '{"version":1,"pid":1,"token":"t"}'],
    ['a newer version', record().replace('"version":1', '"version":2')],
    ['an unknown field', record().replace('{', '{"added":true,')],
    ['a null', 'null'],
    ['a zero process identifier', record({ pid: 0 })],
    ['a fractional process identifier', record({ pid: 1.5 })],
    ['an empty start time', record({ startedAt: '' })],
    ['an empty token', record({ token: '' })],
  ])('refuses %s as a lock and leaves it unchanged', async (_label, text) => {
    const path = lockPath();
    writeFileSync(path, text);

    for (const attempt of [
      () => inspectGuard(path, { processTable: live }),
      () => acquireGuard(path, { processTable: live }),
    ]) {
      const failure = await attempt().catch((error: unknown) => error);
      expect(String(failure)).toContain('is not a lock this version wrote');
      expect(String(failure)).not.toContain('SECRET-MARKER');
    }
    expect(readFileSync(path, 'utf8')).toBe(text);
  });

  test('refuses a lock that is a symbolic link', async () => {
    const path = lockPath();
    writeFileSync(`${path}.target`, record());
    symlinkSync(`${path}.target`, path);

    expect(await throwingRejectionOf(acquireGuard(path, { processTable: alone }))).toThrow(
      'is a symbolic link',
    );
    expect(readFileSync(`${path}.target`, 'utf8')).toBe(record());
  });
});
