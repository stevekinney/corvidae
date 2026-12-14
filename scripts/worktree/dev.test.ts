import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Runner } from '../chef/process-runner.ts';
import {
  DEV_GROUP,
  devStart,
  devStatus,
  devStop,
  type DevWorld,
  type InstanceRecord,
  runDev,
  STOP_GRACE_MILLISECONDS,
} from './dev.ts';
import { FakePueue } from './fake-pueue.ts';
import { Pueue, taskLabel } from './pueue.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Fixture {
  root: string;
  world: DevWorld;
  daemon: FakePueue;
  /** The host a record names, or none. */
  host: { record?: InstanceRecord; answers: boolean };
  /** Commands other than `pueue` and `git` that ran, such as the supervisor cleanup. */
  others: string[][];
  clock: { now: number };
}

/** A linked worktree in a temporary directory, with a fake Pueue, host and clock. */
function fixture(): Fixture {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-dev-')));
  roots.push(root);
  const daemon = new FakePueue();
  const others: string[][] = [];
  const host: Fixture['host'] = { answers: false };
  const clock = { now: 1_000_000 };
  const runner: Runner = (command) => {
    if (command[0] === 'pueue' || command[0] === 'env') return daemon.run(command);
    if (command[0] === 'git')
      return { code: 0, stdout: `${root}\n${root}/.git-linked\n/main/.git\n`, stderr: '' };
    others.push([...command]);
    // The supervisor's cleanup retires what a killed supervisor left: the host stops answering.
    host.answers = false;
    return { code: 0, stdout: '', stderr: '' };
  };
  const world: DevWorld = {
    runner,
    pueue: new Pueue(runner),
    environment: { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'secret', GITHUB_TOKEN: 'secret' },
    readInstance: () => host.record,
    answers: async () => host.answers,
    isAlive: (pid) => pid === 4242 || pid === process.pid,
    sleep: async (milliseconds) => {
      clock.now += milliseconds;
    },
    now: () => clock.now,
    pid: process.pid,
  };
  return { root, world, daemon, host, others, clock };
}

const label = (root: string) => taskLabel('dev', root);

describe('devStart', () => {
  test('adds one task to an unlimited group, then reuses it instead of adding another', async () => {
    const { root, world, daemon } = fixture();
    const first = await devStart(world, root, false);
    const second = await devStart(world, root, false);
    expect(daemon.tasks).toHaveLength(1);
    expect(first.taskId).toBe(0);
    expect(second.taskId).toBe(0);
    expect(daemon.tasks[0]).toMatchObject({ label: label(root), path: root, group: DEV_GROUP });
    // A group limit of one would queue a second checkout's host behind the first.
    expect(daemon.groups[DEV_GROUP]).toBe(0);
    // Credentials in the adding shell never reach Pueue's state file.
    expect(daemon.tasks[0]?.unset).toEqual(['ANTHROPIC_API_KEY', 'GITHUB_TOKEN']);
  });

  test('a task with this label in another directory is not this checkout’s', async () => {
    const { root, world, daemon } = fixture();
    daemon.seed({
      label: label(root),
      path: '/elsewhere',
      group: DEV_GROUP,
      command: 'x',
      status: 'Running',
    });
    const status = await devStart(world, root, false);
    expect(daemon.tasks).toHaveLength(2);
    expect(status.taskId).toBe(1);
  });

  test('refuses while a host it did not start answers for this checkout', async () => {
    const { root, world, daemon, host } = fixture();
    host.record = { url: 'http://127.0.0.1:50000', pid: 4242 };
    host.answers = true;
    const result = await runDev(['start'], world, root);
    expect(result.code).toBe(1);
    expect(result.output).toContain('process 4242');
    expect(daemon.tasks).toEqual([]);
  });

  test('--wait returns ready once the recorded host answers', async () => {
    const { root, world, host } = fixture();
    host.record = { url: 'http://127.0.0.1:50001', pid: 4242 };
    let polls = 0;
    world.answers = async () => {
      polls += 1;
      return polls > 3;
    };
    const status = await devStart(world, root, true);
    expect(status).toMatchObject({ state: 'ready', url: 'http://127.0.0.1:50001', taskId: 0 });
  });

  test('a live holder of the checkout lock refuses a second start; a dead one is recovered', async () => {
    const { root, world, daemon } = fixture();
    mkdirSync(join(root, 'tmp', 'worktree-dev.lock'), { recursive: true });
    writeFileSync(join(root, 'tmp', 'worktree-dev.lock', 'pid'), '4242');
    const refused = await runDev(['start'], world, root);
    expect(refused.code).toBe(1);
    expect(refused.output).toContain('process 4242');
    expect(daemon.tasks).toEqual([]);

    writeFileSync(join(root, 'tmp', 'worktree-dev.lock', 'pid'), '99999999');
    const recovered = await runDev(['start'], world, root);
    expect(recovered.code).toBe(0);
    expect(daemon.tasks).toHaveLength(1);
  });
});

describe('devStatus', () => {
  test('two live tasks claiming the checkout are unavailable, not either one', async () => {
    const { root, world, daemon } = fixture();
    for (const id of [3, 4])
      daemon.seed({
        id,
        label: label(root),
        path: root,
        group: DEV_GROUP,
        command: 'x',
        status: 'Running',
      });
    const status = await devStatus(world, root);
    expect(status.state).toBe('unavailable');
    expect(status.reason).toContain('3, 4');
  });

  test('a last task that failed reads as failed, with its exit code', async () => {
    const { root, world, daemon } = fixture();
    daemon.seed({
      label: label(root),
      path: root,
      group: DEV_GROUP,
      command: 'x',
      status: 'Done',
      result: { Failed: 7 },
    });
    const status = await devStatus(world, root);
    expect(status).toMatchObject({ state: 'failed', taskId: 0 });
    expect(status.reason).toContain('exit 7');
  });

  test('a Pueue that cannot be read is unavailable, never stopped', async () => {
    const { root, world, daemon } = fixture();
    daemon.available = false;
    const status = await devStatus(world, root);
    expect(status.state).toBe('unavailable');
  });
});

describe('devStop', () => {
  test('with no task and no host it signals nothing and runs no cleanup', async () => {
    const { root, world, daemon, others } = fixture();
    const status = await devStop(world, root);
    expect(status.state).toBe('stopped');
    expect(daemon.commands.filter((command) => command[0] === 'kill')).toEqual([]);
    expect(others).toEqual([]);
  });

  test('with no daemon at all it still succeeds when no host answers', async () => {
    const { root, world, daemon } = fixture();
    daemon.available = false;
    const stopped = await runDev(['stop'], world, root);
    expect(stopped.code).toBe(0);
  });

  test('with no task it leaves a host someone else started alone and refuses', async () => {
    const { root, world, daemon, host, others } = fixture();
    host.record = { url: 'http://127.0.0.1:50002', pid: 4242 };
    host.answers = true;
    const result = await runDev(['stop'], world, root);
    expect(result.code).toBe(1);
    expect(result.output).toContain('stop it where it was started');
    expect(daemon.commands.filter((command) => command[0] === 'kill')).toEqual([]);
    expect(others).toEqual([]);
  });

  test('sends SIGTERM first, then the supervisor cleanup, and removes the finished task', async () => {
    const { root, world, daemon, host, others } = fixture();
    await devStart(world, root, false);
    host.record = { url: 'http://127.0.0.1:50003', pid: 4242 };
    host.answers = true;
    const status = await devStop(world, root);
    expect(status.state).toBe('stopped');
    expect(daemon.commands.filter((command) => command[0] === 'kill')).toEqual([
      ['kill', '--signal', 'SIGTERM', '0'],
    ]);
    expect(others).toEqual([['bun', 'src/host/supervisor.ts', 'cleanup']]);
    expect(daemon.tasks).toEqual([]);
  });

  test('a task that ignores SIGTERM gets Pueue’s kill after the grace period', async () => {
    const { root, world, daemon, clock } = fixture();
    await devStart(world, root, false);
    daemon.onSignal = () => 'ignore';
    const before = clock.now;
    await devStop(world, root);
    expect(daemon.commands.filter((command) => command[0] === 'kill')).toEqual([
      ['kill', '--signal', 'SIGTERM', '0'],
      ['kill', '0'],
    ]);
    expect(clock.now - before).toBeGreaterThanOrEqual(STOP_GRACE_MILLISECONDS);
  });

  test('leaves another checkout’s task with the same label running', async () => {
    const { root, world, daemon } = fixture();
    daemon.seed({
      label: label(root),
      path: '/elsewhere',
      group: DEV_GROUP,
      command: 'x',
      status: 'Running',
    });
    await devStop(world, root);
    expect(daemon.tasks[0]?.status).toBe('Running');
  });
});
