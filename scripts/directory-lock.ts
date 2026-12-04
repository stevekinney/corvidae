/**
 * A cross-process mutual-exclusion lock on a directory, for state that two sessions must never
 * write at once: chef's execution state and design rounds, and the merge lock of
 * `scripts/chef/merge-gate.ts`.
 *
 * The lock is a directory built beside the real one with its owner file inside and renamed into
 * place, so it never exists without its owner and a second holder is refused by the rename.
 * Waiters take their turn in arrival order through a ticket queue beside the lock. A lock whose
 * holder died is reclaimed through `packages/process-lease`, judged by process.
 *
 * It coordinates writers of one piece of state, never the host's load: the host lock, the test
 * slot pool and the host slots that once shared this machinery were removed on 2026-11-29.
 */

import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  isSameProcess,
  judgeByProcess,
  ownerFileName,
  processStartTime,
  readOwner,
  readTicket,
  reclaimAbandonedAs,
  recordProcessGroup,
  removeLock,
  statIfPresent,
  type HeldHostLock,
  type HostLockHolder,
  type OwnerRecord,
} from '../packages/process-lease/src/index.ts';

/** The directory of waiting tickets beside the lock. */
export function queueDirectoryFor(lockDirectory: string): string {
  return `${lockDirectory}.queue`;
}

export type AcquireDirectoryLockOptions = {
  readonly lockDirectory: string;
  readonly holder: HostLockHolder;
  /** How often a waiter checks the lock again. */
  readonly pollIntervalMs?: number;
  /**
   * How long a lock directory without a readable owner file may stand before it counts as
   * abandoned. This module never creates one, since it installs the owner and the directory in
   * one rename, so such a directory was left by something else.
   */
  readonly ownerlessGraceMs?: number;
  /**
   * Called whenever what a waiter is queued behind changes, including the first time: the holder
   * of the lock, or with `'queue'` the earlier waiter whose turn comes first.
   */
  readonly onWait?: (holder: HostLockHolder | undefined, behind?: 'lock' | 'queue') => void;
  readonly signal?: AbortSignal;
};

/**
 * Whether the lock is still there and, if so, whether everything it guarded has stopped. A waiter
 * reads it outside the reclaim guard, only to decide whether to try a reclaim, which judges again.
 */
async function lockState(
  lockDirectory: string,
  owner: OwnerRecord | undefined,
  ownerlessGraceMs: number,
): Promise<'released' | 'abandoned' | 'held'> {
  if (owner) return judgeByProcess()(owner) ? 'held' : 'abandoned';
  // Only a missing lock is released; any other failure to look at it is thrown, never read as free.
  const status = await statIfPresent(lockDirectory);
  if (status === undefined) return 'released';
  // Whole milliseconds on both sides: `mtimeMs` keeps a fraction `Date.now()` drops, so a
  // directory written earlier in this millisecond would otherwise read as written in the future.
  return Date.now() - Math.floor(status.mtimeMs) >= ownerlessGraceMs ? 'abandoned' : 'held';
}

/**
 * Builds a lock directory beside the real one and renames it into place, so the lock never exists
 * without its owner file. Renaming a directory onto a non-empty one fails, which is how a held
 * lock refuses a second holder. Resolves to whether this call took the lock.
 */
async function tryInstall(lockDirectory: string, owner: OwnerRecord): Promise<boolean> {
  const pending = `${lockDirectory}.pending-${owner.token}`;
  await mkdir(pending);
  try {
    await writeFile(join(pending, ownerFileName), JSON.stringify(owner));
    await rename(pending, lockDirectory);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOTEMPTY' && code !== 'EEXIST') throw error;
    return false;
  } finally {
    await rm(pending, { recursive: true, force: true });
  }
}

let ownStartTime: { readonly startedAt: string | undefined } | undefined;

/** This process as a reclaimer, with a fresh token. Its start time is looked up once. */
function ownClaimant(): OwnerRecord {
  ownStartTime ??= { startedAt: processStartTime(process.pid) };
  const { startedAt } = ownStartTime;
  return {
    pid: process.pid,
    ...(startedAt === undefined ? {} : { pidStartedAt: startedAt }),
    command: 'reclaim',
    cwd: process.cwd(),
    acquiredAt: new Date().toISOString(),
    token: crypto.randomUUID(),
  };
}

/** {@link reclaimAbandonedAs} as this process, judging the lock's owner and the other reclaimers by process. */
function reclaimAbandoned(lockDirectory: string, ownerlessGraceMs: number): Promise<boolean> {
  return reclaimAbandonedAs(lockDirectory, ownerlessGraceMs, {
    judge: judgeByProcess,
    claimant: ownClaimant(),
  });
}

function delay(milliseconds: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    function onAbort(): void {
      clearTimeout(timer);
      reject(signal?.reason);
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const ticketSuffix = '.json';

/** Tickets sort by their zero-padded arrival time, then by token to break an exact tie. */
function ticketName(arrivedAt: number, token: string): string {
  return `${String(arrivedAt).padStart(16, '0')}-${token}${ticketSuffix}`;
}

async function listTickets(queueDirectory: string): Promise<string[]> {
  const names = await readdir(queueDirectory);
  return names.filter((name) => name.endsWith(ticketSuffix)).toSorted();
}

/**
 * Files this waiter's ticket and resolves to its name. The arrival time is never earlier than the
 * newest ticket already filed, so a clock that steps back cannot put a newcomer ahead of it. The
 * ticket is written aside and renamed in, so a reader never sees it half-written.
 */
async function enqueue(queueDirectory: string, self: OwnerRecord): Promise<string> {
  await mkdir(queueDirectory, { recursive: true });
  const tickets = await listTickets(queueDirectory);
  const newest = tickets.at(-1);
  const newestArrival = newest === undefined ? 0 : Number(newest.slice(0, 16));
  const name = ticketName(Math.max(Date.now(), newestArrival + 1), self.token);
  const staged = join(queueDirectory, `staging-${self.token}`);
  await writeFile(staged, JSON.stringify(self));
  await rename(staged, join(queueDirectory, name));
  return name;
}

/** Whether the waiter that filed this ticket is still running. An unreadable ticket counts as dead. */
async function isTicketLive(queueDirectory: string, name: string): Promise<boolean> {
  try {
    const waiter = JSON.parse(await readFile(join(queueDirectory, name), 'utf8')) as OwnerRecord;
    return isSameProcess(waiter.pid, waiter.pidStartedAt);
  } catch {
    // Gone already (its owner took its turn or gave up) or unreadable: it no longer stands in the way.
    return false;
  }
}

/**
 * The oldest ticket whose waiter is alive, after pruning the dead ones ahead of it. Resolves to the
 * name of that ticket, which is this waiter's own once nobody live remains ahead.
 */
async function liveFront(queueDirectory: string, own: string): Promise<string> {
  for (const name of await listTickets(queueDirectory)) {
    if (name === own || (await isTicketLive(queueDirectory, name))) return name;
    await rm(join(queueDirectory, name), { force: true });
  }
  return own;
}

/** Waits until it holds the lock. */
export async function acquireDirectoryLock(
  options: AcquireDirectoryLockOptions,
): Promise<HeldHostLock> {
  const { lockDirectory, holder } = options;
  const self: OwnerRecord = { ...holder, token: crypto.randomUUID() };
  const queueDirectory = queueDirectoryFor(lockDirectory);
  options.signal?.throwIfAborted();
  const ticket = await enqueue(queueDirectory, self);
  try {
    return await waitForTurn(options, self, queueDirectory, ticket);
  } finally {
    // After a successful install the lock itself is the claim; on failure or abort the place is
    // given up. Either way the ticket must not outlive the wait.
    await rm(join(queueDirectory, ticket), { force: true });
  }
}

async function waitForTurn(
  options: AcquireDirectoryLockOptions,
  self: OwnerRecord,
  queueDirectory: string,
  ticket: string,
): Promise<HeldHostLock> {
  const { lockDirectory, pollIntervalMs = 1000, ownerlessGraceMs = 10_000 } = options;
  let lastWaitedOn: string | undefined;
  for (;;) {
    options.signal?.throwIfAborted();
    const front = await liveFront(queueDirectory, ticket);
    if (front !== ticket) {
      if (front !== lastWaitedOn) {
        lastWaitedOn = front;
        options.onWait?.(await readTicket(queueDirectory, front), 'queue');
      }
      await delay(pollIntervalMs, options.signal);
      continue;
    }
    if (await tryInstall(lockDirectory, self)) {
      return {
        token: self.token,
        recordProcessGroup: (processGroup) => recordProcessGroup(lockDirectory, self, processGroup),
        release: () => removeLock(lockDirectory, self),
      };
    }
    const owner = await readOwner(lockDirectory);
    const state = await lockState(lockDirectory, owner, ownerlessGraceMs);
    if (state === 'released') continue;
    if (state === 'abandoned') {
      await reclaimAbandoned(lockDirectory, ownerlessGraceMs);
      await delay(Math.min(pollIntervalMs, 50), options.signal);
      continue;
    }
    const waitedOn = owner?.token ?? 'ownerless';
    if (waitedOn !== lastWaitedOn) {
      lastWaitedOn = waitedOn;
      options.onWait?.(owner);
    }
    await delay(pollIntervalMs, options.signal);
  }
}
