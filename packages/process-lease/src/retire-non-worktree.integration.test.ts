import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { spawnPipedWithHangGuard, spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { cleanupOutcomeOf } from './cleanup-outcome.ts';
import { OwnedProcessLeaseError, retireOwnedProcessLease } from './owned-process-lease.ts';
import { processStartTime } from './process-identity.ts';

/**
 * The OC-6 probe: a workspace directory that is not a git worktree. `retireOwnedProcessLease`
 * reads no git, so a crashed host's recorded group is retired for a plain `mkdtemp` directory
 * exactly as it is for a worktree, and a reused pid is refused.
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

test('the directory is not a git worktree', () => {
  const result = Bun.spawnSync(['git', '-C', root, 'rev-parse', '--git-dir'], {
    stdout: 'ignore',
    stderr: 'ignore',
  });
  expect(result.exitCode).not.toBe(0);
});

test('retires the recorded group of a killed owner and reports it complete', async () => {
  const directory = join(root, 'crashed-host');
  mkdirSync(directory);
  const owner = spawnPipedWithHangGuard([
    process.execPath,
    join(import.meta.dir, 'owned-process-lease.test-support.ts'),
    directory,
  ]);
  void new Response(owner.stdout).text();
  void new Response(owner.stderr).text();
  let ownerStopped = false;
  try {
    const urlPath = join(directory, 'listener-url');
    await waitUntil(() => existsSync(urlPath), { message: 'owned listener to bind' });
    const url = readFileSync(urlPath, 'utf8');
    expect(await (await fetch(url)).text()).toBe('alive');
    const lockDirectory = join(directory, 'process-lock');
    const recorded = JSON.parse(readFileSync(join(lockDirectory, 'owner.json'), 'utf8')) as {
      processGroup: number;
    };
    owner.kill('SIGKILL');
    await owner.exited;
    ownerStopped = true;
    // The host crashed: its owned group is still serving.
    expect(isGroupAlive(recorded.processGroup)).toBe(true);
    const retirement = retireOwnedProcessLease(lockDirectory, directory);
    expect(await cleanupOutcomeOf(retirement)).toBe('complete');
    expect((await retirement).processGroup).toBe(recorded.processGroup);
    expect(isGroupAlive(recorded.processGroup)).toBe(false);
    expect(existsSync(lockDirectory)).toBe(false);
    expect(await fetch(url).then(
      () => false,
      () => true,
    )).toBe(true);
  } finally {
    if (!ownerStopped) owner.kill('SIGKILL');
  }
});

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
  return { directory, lockDirectory: join(directory, 'lock'), victim, owner };
}

test('refuses a recorded group whose leader start time no longer matches, and signals nothing', async () => {
  const lease = await recordedLease('reused-group', { processGroupStartedAt: 'a previous group' });
  try {
    const retirement = retireOwnedProcessLease(lease.lockDirectory, lease.directory);
    const refusal = await retirement.then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(OwnedProcessLeaseError);
    expect((refusal as OwnedProcessLeaseError).failure).toBe('reused-process');
    expect(await cleanupOutcomeOf(retireOwnedProcessLease(lease.lockDirectory, lease.directory))).toBe(
      'unknown',
    );
    expect(lease.victim.exitCode).toBeNull();
    expect(existsSync(join(lease.lockDirectory, 'owner.json'))).toBe(true);
  } finally {
    lease.victim.kill('SIGKILL');
    await lease.victim.exited;
  }
});

test('refuses an owner pid that a live process now holds, and signals nothing', async () => {
  const live = spawnWithHangGuard([process.execPath, '-e', 'setInterval(() => {}, 1000)'], {
    stdout: 'ignore',
    stderr: 'ignore',
  });
  await waitForIdentity(live.pid, 'live identity');
  const lease = await recordedLease('reused-owner-pid', {
    pid: live.pid,
    pidStartedAt: 'a previous process',
  });
  try {
    const refusal = await retireOwnedProcessLease(lease.lockDirectory, lease.directory).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(OwnedProcessLeaseError);
    expect((refusal as OwnedProcessLeaseError).failure).toBe('reused-process');
    expect(live.exitCode).toBeNull();
    expect(lease.victim.exitCode).toBeNull();
    expect(existsSync(join(lease.lockDirectory, 'owner.json'))).toBe(true);
  } finally {
    live.kill('SIGKILL');
    lease.victim.kill('SIGKILL');
    await Promise.all([live.exited, lease.victim.exited]);
  }
});
