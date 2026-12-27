/**
 * The exclusive instance guard: a lock file naming the process that holds it by its identifier and
 * start time, so a recycled identifier is not taken for the holder. Only the holder releases it; any
 * other process may remove it only once the recorded process is gone, and only under the reclaim
 * guard `@lostgradient/process-lease` provides.
 */
import { linkSync, renameSync, unlinkSync } from 'node:fs';

import { CommandFailure, errorCode } from './failure.ts';
import { publishExclusively, readPrivateFile } from './private-file.ts';

/**
 * How the guard asks about processes. Tests supply their own.
 *
 * @internal
 */
export type ProcessTable = {
  readonly isAlive: (processIdentifier: number) => boolean;
  /** The process's start time, or `undefined` when it cannot be read. */
  readonly startTime: (processIdentifier: number) => string | undefined;
};

export type GuardOptions = {
  readonly processTable?: ProcessTable;
  /** Runs between the check that a lock may be removed and its removal. For tests. */
  readonly beforeRemove?: () => void | Promise<void>;
};

/**
 * What `instance.lock` holds.
 *
 * @internal Exported so tests take the shape from here.
 */
export type GuardRecord = {
  readonly version: 1;
  readonly pid: number;
  readonly startedAt: string;
  readonly token: string;
};

export type GuardState =
  | { readonly state: 'stopped' }
  | {
      readonly state: 'running' | 'stale';
      readonly pid: number;
      /** Names this one holder: a new one is made each time the guard is taken. */
      readonly token: string;
    };

export type HeldGuard = { readonly token: string; readonly release: () => Promise<void> };

/** Loaded only when a command needs it: the library binds native symbols as it loads. */
function processLease() {
  return import('@lostgradient/process-lease');
}

async function processTableOf(options: GuardOptions): Promise<ProcessTable> {
  if (options.processTable !== undefined) return options.processTable;
  const { isProcessAlive, processStartTime } = await processLease();
  // In UTC, so a holder recorded before the host changed zone still matches afterwards.
  return {
    isAlive: isProcessAlive,
    startTime: (processIdentifier) => processStartTime(processIdentifier, { timeZone: 'UTC' }),
  };
}

function parseGuard(path: string, text: string): GuardRecord {
  const refusal = new CommandFailure(
    `${path} is not a lock this version wrote. It was left as it is.`,
  );
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // The parser's message quotes the file, so it is dropped.
    throw refusal;
  }
  if (typeof value !== 'object' || value === null) throw refusal;
  const own = new Map<string, unknown>(Object.entries(value));
  const version = own.get('version');
  const pid = own.get('pid');
  const startedAt = own.get('startedAt');
  const token = own.get('token');
  if (
    own.size !== 4 ||
    version !== 1 ||
    typeof pid !== 'number' ||
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    typeof startedAt !== 'string' ||
    startedAt === '' ||
    typeof token !== 'string' ||
    token === ''
  )
    throw refusal;
  return { version, pid, startedAt, token };
}

/** Whether the process that wrote `record` still runs. Unverifiable is refused, never stale. */
function holderIsRunning(record: GuardRecord, table: ProcessTable): boolean {
  if (!table.isAlive(record.pid)) return false;
  const startedAt = table.startTime(record.pid);
  if (startedAt !== undefined) return startedAt === record.startedAt;
  if (!table.isAlive(record.pid)) return false;
  throw new CommandFailure(`Cannot read when process ${record.pid} started.`);
}

/** Reads the guard without changing anything. */
export async function inspectGuard(path: string, options: GuardOptions = {}): Promise<GuardState> {
  const text = readPrivateFile(path);
  if (text === undefined) return { state: 'stopped' };
  const record = parseGuard(path, text);
  const table = await processTableOf(options);
  const { pid, token } = record;
  return { state: holderIsRunning(record, table) ? 'running' : 'stale', pid, token };
}

/**
 * Removes the lock only while it still holds `expected`. It is moved aside and read again, and a
 * lock that replaced it meanwhile is linked back, which never overwrites a newer one.
 */
async function removeIfUnchanged(
  path: string,
  expected: string,
  options: GuardOptions,
): Promise<void> {
  if (readPrivateFile(path) !== expected) return;
  await options.beforeRemove?.();
  const aside = `${path}.removed-${crypto.randomUUID()}`;
  try {
    renameSync(path, aside);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return;
    throw error;
  }
  if (readPrivateFile(aside) !== expected) {
    try {
      linkSync(aside, path);
    } catch (error) {
      throw new CommandFailure(
        `${path} changed while it was being removed; the other lock is at ${aside} (${errorCode(error) ?? 'unknown error'}).`,
      );
    }
  }
  unlinkSync(aside);
}

/**
 * Takes the guard at `path`, removing one whose process is gone, or refuses while a running process
 * holds it.
 */
export async function acquireGuard(path: string, options: GuardOptions = {}): Promise<HeldGuard> {
  const table = await processTableOf(options);
  const { takeReclaimGuard } = await processLease();
  const startedAt = table.startTime(process.pid);
  if (startedAt === undefined) throw new CommandFailure('Cannot read when this process started.');
  const token = crypto.randomUUID();
  const record: GuardRecord = { version: 1, pid: process.pid, startedAt, token };
  const contents = `${JSON.stringify(record)}\n`;
  const claimant = {
    pid: process.pid,
    pidStartedAt: startedAt,
    command: 'corvidae-worker reclaim',
    cwd: process.cwd(),
    acquiredAt: new Date().toISOString(),
    token,
  };
  // Three tries: the first may find an abandoned reclaim guard and only clear it, and the second
  // removes the stale lock. A lock that is still there on the third belongs to someone.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (publishExclusively(path, contents))
      return { token, release: () => removeIfUnchanged(path, contents, options) };
    const existing = readPrivateFile(path);
    if (existing === undefined) continue;
    const holder = parseGuard(path, existing);
    if (holderIsRunning(holder, table))
      throw new CommandFailure(`${path} is held by running process ${holder.pid}.`);
    const leave = await takeReclaimGuard(
      path,
      claimant,
      () => (other) =>
        table.isAlive(other.pid) &&
        (other.pidStartedAt === undefined || table.startTime(other.pid) === other.pidStartedAt),
    );
    if (leave === undefined) continue;
    try {
      // Removes exactly the bytes judged stale; a lock installed since then stays.
      await removeIfUnchanged(path, existing, options);
    } finally {
      await leave();
    }
  }
  throw new CommandFailure(`${path} is held by another process.`);
}
