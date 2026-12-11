import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  runWithHangGuard,
  spawnPipedWithHangGuard,
  spawnWithHangGuard,
} from '@lostgradient/testing/hang-guard';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { cleanupOutcomeOf } from './cleanup-outcome.ts';
import { OwnedProcessLeaseError, retireOwnedProcessLease } from './owned-process-lease.ts';
import { processStartTime } from './process-identity.ts';

/**
 * The OC-6 probe: a workspace directory that is not a git worktree. `retireOwnedProcessLease`
 * reads no git, so a crashed host's recorded group is retired for a plain `mkdtemp` directory
 * exactly as it is for a worktree, and a reused pid is refused. Every process runs at module
 * scope, so no test pays a child's boot on Bun's per-test clock.
 */
const root = mkdtempSync(join(tmpdir(), 'retire-non-worktree-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function isGroupAlive(group: number): boolean {
  try {
    process.kill(-group, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

async function waitForIdentity(pid: number, message: string): Promise<string> {
  await waitUntil(() => processStartTime(pid) !== undefined, { message });
  return processStartTime(pid) as string;
}

const rejectionOrUndefined = (error: unknown): unknown => error;
const resolvedAsUndefined = (): undefined => undefined;

const gitProbe = await runWithHangGuard(['git', '-C', root, 'rev-parse', '--git-dir']);

const crashedDirectory = join(root, 'crashed-host');
mkdirSync(crashedDirectory);
const crashedOwner = spawnPipedWithHangGuard([
  process.execPath,
  join(import.meta.dir, 'owned-process-lease.test-support.ts'),
  crashedDirectory,
]);
void new Response(crashedOwner.stdout).text();
void new Response(crashedOwner.stderr).text();
let crashedOwnerStopped = false;
let groupAliveBeforeRetirement = false;
let listenerAnswer = '';
let crashedOutcome = '';
let retiredGroup: number | undefined;
let recordedGroup = 0;
let groupAliveAfterRetirement = true;
let lockRemoved = false;
let listenerDead = false;
try {
  const urlPath = join(crashedDirectory, 'listener-url');
  await waitUntil(() => existsSync(urlPath), { message: 'owned listener to bind' });
  const url = readFileSync(urlPath, 'utf8');
  const response = await fetch(url);
  listenerAnswer = await response.text();
  const lockDirectory = join(crashedDirectory, 'process-lock');
  const recorded = JSON.parse(readFileSync(join(lockDirectory, 'owner.json'), 'utf8')) as {
    processGroup: number;
  };
  recordedGroup = recorded.processGroup;
  crashedOwner.kill('SIGKILL');
  await crashedOwner.exited;
  crashedOwnerStopped = true;
  // The host crashed: its owned group is still serving.
  groupAliveBeforeRetirement = isGroupAlive(recordedGroup);
  const retirement = retireOwnedProcessLease(lockDirectory, crashedDirectory);
  crashedOutcome = await cleanupOutcomeOf(retirement);
  const retired = await retirement;
  retiredGroup = retired.processGroup;
  groupAliveAfterRetirement = isGroupAlive(recordedGroup);
  lockRemoved = !existsSync(lockDirectory);
  listenerDead = await fetch(url).then(
    () => false,
    () => true,
  );
} finally {
  if (!crashedOwnerStopped) crashedOwner.kill('SIGKILL');
}

/** A lease whose owner is dead and whose recorded group is a live process, with fields overridden. */
async function recordedLease(name: string, overrides: Record<string, unknown>) {
  const directory = join(root, name);
  mkdirSync(directory);
  const victim = spawnWithHangGuard([process.execPath, '-e', 'setInterval(() => {}, 1000)'], {
    stdout: 'ignore',
    stderr: 'ignore',
  });
  const victimStart = await waitForIdentity(victim.pid, 'victim identity');
  const deadOwner = spawnWithHangGuard([process.execPath, '-e', 'setInterval(() => {}, 1000)'], {
    stdout: 'ignore',
    stderr: 'ignore',
  });
  const deadOwnerStart = await waitForIdentity(deadOwner.pid, 'dead owner identity');
  deadOwner.kill('SIGKILL');
  await deadOwner.exited;
  mkdirSync(join(directory, 'lock'));
  const owner = {
    pid: deadOwner.pid,
    pidStartedAt: deadOwnerStart,
    processGroup: victim.pid,
    processGroupStartedAt: victimStart,
    cwd: realpathSync(directory),
    command: 'crashed host',
    acquiredAt: new Date().toISOString(),
    token: crypto.randomUUID(),
    ...overrides,
  };
  await Bun.write(join(directory, 'lock', 'owner.json'), JSON.stringify(owner));
  return { directory, lockDirectory: join(directory, 'lock'), victim };
}

const reusedGroup = await recordedLease('reused-group', {
  processGroupStartedAt: 'a previous group',
});
let reusedGroupRefusal: unknown;
let reusedGroupOutcome = '';
let reusedGroupVictimAlive = false;
let reusedGroupLockKept = false;
try {
  reusedGroupRefusal = await retireOwnedProcessLease(
    reusedGroup.lockDirectory,
    reusedGroup.directory,
  ).then(resolvedAsUndefined, rejectionOrUndefined);
  reusedGroupOutcome = await cleanupOutcomeOf(
    retireOwnedProcessLease(reusedGroup.lockDirectory, reusedGroup.directory),
  );
  reusedGroupVictimAlive = reusedGroup.victim.exitCode === null;
  reusedGroupLockKept = existsSync(join(reusedGroup.lockDirectory, 'owner.json'));
} finally {
  reusedGroup.victim.kill('SIGKILL');
  await reusedGroup.victim.exited;
}

const liveHolder = spawnWithHangGuard([process.execPath, '-e', 'setInterval(() => {}, 1000)'], {
  stdout: 'ignore',
  stderr: 'ignore',
});
await waitForIdentity(liveHolder.pid, 'live identity');
const reusedPid = await recordedLease('reused-owner-pid', {
  pid: liveHolder.pid,
  pidStartedAt: 'a previous process',
});
let reusedPidRefusal: unknown;
let reusedPidHolderAlive = false;
let reusedPidVictimAlive = false;
let reusedPidLockKept = false;
try {
  reusedPidRefusal = await retireOwnedProcessLease(
    reusedPid.lockDirectory,
    reusedPid.directory,
  ).then(resolvedAsUndefined, rejectionOrUndefined);
  reusedPidHolderAlive = liveHolder.exitCode === null;
  reusedPidVictimAlive = reusedPid.victim.exitCode === null;
  reusedPidLockKept = existsSync(join(reusedPid.lockDirectory, 'owner.json'));
} finally {
  liveHolder.kill('SIGKILL');
  reusedPid.victim.kill('SIGKILL');
  await Promise.all([liveHolder.exited, reusedPid.victim.exited]);
}

test('the directory is not a git worktree', () => {
  expect(gitProbe.exitCode).not.toBe(0);
});

test('retires the recorded group of a killed owner and reports it complete', () => {
  expect(listenerAnswer).toBe('alive');
  expect(groupAliveBeforeRetirement).toBe(true);
  expect(crashedOutcome).toBe('complete');
  expect(retiredGroup).toBe(recordedGroup);
  expect(groupAliveAfterRetirement).toBe(false);
  expect(lockRemoved).toBe(true);
  expect(listenerDead).toBe(true);
});

test('refuses a recorded group whose leader start time no longer matches, and signals nothing', () => {
  expect(reusedGroupRefusal).toBeInstanceOf(OwnedProcessLeaseError);
  expect((reusedGroupRefusal as OwnedProcessLeaseError).failure).toBe('reused-process');
  expect(reusedGroupOutcome).toBe('unknown');
  expect(reusedGroupVictimAlive).toBe(true);
  expect(reusedGroupLockKept).toBe(true);
});

test('refuses an owner pid that a live process now holds, and signals nothing', () => {
  expect(reusedPidRefusal).toBeInstanceOf(OwnedProcessLeaseError);
  expect((reusedPidRefusal as OwnedProcessLeaseError).failure).toBe('reused-process');
  expect(reusedPidHolderAlive).toBe(true);
  expect(reusedPidVictimAlive).toBe(true);
  expect(reusedPidLockKept).toBe(true);
});
