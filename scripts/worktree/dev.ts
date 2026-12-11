#!/usr/bin/env bun
/**
 * Run this checkout's Interborough development host as a Pueue task, so it is started on request,
 * outlives the session that started it, and is stopped by its task identifier rather than by a
 * command-name pattern:
 *
 *   bun scripts/worktree/dev.ts start [--wait] [--json]
 *   bun scripts/worktree/dev.ts status [--json]
 *   bun scripts/worktree/dev.ts logs [--lines <n>]
 *   bun scripts/worktree/dev.ts stop [--json]
 *
 * `start` adds `bun run dev` (the root script, which builds Interborough's metadata and runs its
 * supervisor) to the `corvidae-dev` group, labelled from the checkout's canonical path
 * (`taskLabel`). It reuses a task that is already live, refuses while a host it did not start
 * answers for this checkout, and with `--wait` returns once the host answers or the task ends. It
 * never chooses a port: a linked worktree's supervisor picks its own home and port (COR-2540), and
 * the host records the address it bound in `instance.json` in its home, which `status` reads.
 *
 * `status` prints one state: `stopped`, `queued`, `paused`, `stashed`, `starting` (the task runs and
 * the host does not answer yet), `ready` (the recorded host answers `/host/status`), `failed` (the
 * last task ended without success), `external` (a host answers for this checkout and no task of
 * this checkout runs it) or `unavailable` (Pueue cannot be read, or more than one live task claims
 * this checkout). With `--json` it prints `{ checkoutPath, state, observedAt, taskId?, url?,
 * reason? }`.
 *
 * `stop` ends only what this checkout's verified task started: it sends the task SIGTERM, which the
 * supervisor forwards to its host, waits for the task to end, sends Pueue's kill if it has not, then
 * runs the supervisor's own `cleanup`, which retires the process groups a killed supervisor leaves
 * (it verifies each one against its lease before signalling it). It succeeds only when no recorded
 * host answers afterwards. With no live task it signals nothing: it succeeds when no host answers,
 * and otherwise names the host and leaves it alone, so a worktree removal never ends a host someone
 * started by hand. `start` and `stop` hold one lock per checkout (`tmp/worktree-dev.lock`), so a
 * pane and a terminal cannot both add a task.
 *
 * Exit codes: 0 done, 1 refused or failed, 2 invalid usage.
 *
 * @module dev
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  defaultRunner,
  emitResult,
  parseOptions,
  type Runner,
  UsageError,
  wantsJson,
} from '../chef/process-runner.ts';
import { rootScriptEnvironment } from '../environment-configuration.ts';
import {
  canonicalPath,
  describeTask,
  isLive,
  ownedTasks,
  Pueue,
  type PueueTask,
  PueueUnavailable,
  taskLabel,
} from './pueue.ts';

/** The Pueue group development hosts run in, with no limit on parallel tasks. */
export const DEV_GROUP = 'corvidae-dev';
/** What a development task runs, from the checkout's root. */
const DEV_COMMAND = 'bun run dev';
/** Where a linked worktree's host keeps its home (`worktree-instance.ts`). */
const WORKTREE_HOME = ['tmp', 'interborough-dev'] as const;
/** The file a running host records its address in (`instance-record.ts`). */
const INSTANCE_RECORD = 'instance.json';
/** The route a live host answers (`host-status.ts`). */
const HOST_STATUS_ROUTE = '/host/status';
/** The lock `start` and `stop` hold, under the checkout. */
const LOCK_SEGMENTS = ['tmp', 'worktree-dev.lock'] as const;
/** How long `stop` lets the supervisor shut its host down before Pueue's kill. */
export const STOP_GRACE_MILLISECONDS = 15_000;
/** How long `start --wait` waits for the host; metadata and the first build come first. */
const START_WAIT_MILLISECONDS = 5 * 60_000;
const POLL_MILLISECONDS = 500;

type DevState =
  | 'stopped'
  | 'queued'
  | 'paused'
  | 'stashed'
  | 'starting'
  | 'ready'
  | 'failed'
  | 'external'
  | 'unavailable';

export interface DevStatus {
  checkoutPath: string;
  state: DevState;
  observedAt: string;
  taskId?: number;
  url?: string;
  reason?: string;
}

/** A host's record of itself: the origin it bound and its process. */
export interface InstanceRecord {
  url: string;
  pid: number;
}

/** Everything `dev.ts` touches outside itself; tests substitute a fake world. */
export interface DevWorld {
  runner: Runner;
  pueue: Pueue;
  environment: Readonly<Record<string, string | undefined>>;
  /** The record in `home`, or `undefined` when there is none or it is not a host's. */
  readInstance: (home: string) => InstanceRecord | undefined;
  /** Whether the host at `url` answers its status route. */
  answers: (url: string) => Promise<boolean>;
  isAlive: (pid: number) => boolean;
  sleep: (milliseconds: number) => Promise<void>;
  now: () => number;
  /** The process holding the lock; this one's by default. */
  pid: number;
}

function readInstanceFile(home: string): InstanceRecord | undefined {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(join(home, INSTANCE_RECORD), 'utf8'));
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as { url?: unknown; pid?: unknown };
  if (typeof record.url !== 'string' || typeof record.pid !== 'number') return undefined;
  try {
    const url = new URL(record.url);
    // A host binds loopback only; anything else is not a record a host wrote.
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') return undefined;
  } catch {
    return undefined;
  }
  return { url: record.url, pid: record.pid };
}

async function hostAnswers(url: string): Promise<boolean> {
  try {
    const response = await fetch(new URL(HOST_STATUS_ROUTE, url), {
      signal: AbortSignal.timeout(2_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
}

function defaultWorld(): DevWorld {
  return {
    runner: defaultRunner,
    pueue: new Pueue(defaultRunner),
    environment: rootScriptEnvironment(),
    readInstance: readInstanceFile,
    answers: hostAnswers,
    isAlive: processAlive,
    sleep: (milliseconds) => Bun.sleep(milliseconds),
    now: Date.now,
    pid: process.pid,
  };
}

class DevRefusal extends Error {}

/** The checkout `cwd` is in, and whether it is a linked worktree rather than the main checkout. */
function resolveCheckout(runner: Runner, cwd: string): { root: string; linked: boolean } {
  const result = runner(
    [
      'git',
      'rev-parse',
      '--path-format=absolute',
      '--show-toplevel',
      '--git-dir',
      '--git-common-dir',
    ],
    { cwd },
  );
  const [root, gitDirectory, commonDirectory] = result.stdout.trim().split('\n');
  if (
    result.code !== 0 ||
    root === undefined ||
    gitDirectory === undefined ||
    commonDirectory === undefined
  )
    throw new DevRefusal(`${cwd} is not inside a git checkout.`);
  return {
    root: canonicalPath(root),
    linked: canonicalPath(gitDirectory) !== canonicalPath(commonDirectory),
  };
}

/** The home the checkout's development host uses: `INTERBOROUGH_HOME`, else the derived one. */
function hostHome(
  checkout: { root: string; linked: boolean },
  environment: Readonly<Record<string, string | undefined>>,
): string {
  const named = environment['INTERBOROUGH_HOME'];
  if (named !== undefined && named !== '') return named;
  return checkout.linked ? join(checkout.root, ...WORKTREE_HOME) : join(homedir(), '.interborough');
}

/** The recorded host for this checkout when its process lives and it answers. */
async function liveHost(world: DevWorld, home: string): Promise<InstanceRecord | undefined> {
  const record = world.readInstance(home);
  if (record === undefined || !world.isAlive(record.pid)) return undefined;
  return (await world.answers(record.url)) ? record : undefined;
}

interface Observation {
  checkout: { root: string; linked: boolean };
  label: string;
  owned: PueueTask[];
  live: PueueTask[];
  host: InstanceRecord | undefined;
}

/**
 * Read this checkout's tasks and host. With `pueueOptional`, a Pueue that cannot be read counts as
 * no task (`stop` signals nothing then, so it never needs the daemon); otherwise it is thrown.
 */
async function observe(world: DevWorld, cwd: string, pueueOptional = false): Promise<Observation> {
  const checkout = resolveCheckout(world.runner, cwd);
  const label = taskLabel('dev', checkout.root);
  let tasks: PueueTask[];
  try {
    tasks = world.pueue.tasks();
  } catch (error) {
    if (!(pueueOptional && error instanceof PueueUnavailable)) throw error;
    tasks = [];
  }
  const owned = ownedTasks(tasks, label, checkout.root);
  const live = owned.filter((task) => isLive(task.state));
  const host = await liveHost(world, hostHome(checkout, world.environment));
  return { checkout, label, owned, live, host };
}

function stateOf(observation: Observation): Omit<DevStatus, 'checkoutPath' | 'observedAt'> {
  const { live, owned, host } = observation;
  if (live.length > 1)
    return {
      state: 'unavailable',
      reason: `tasks ${live.map((task) => task.id).join(', ')} all claim this checkout; stop them with pueue kill`,
    };
  const task = live[0];
  if (task !== undefined) {
    const base = { taskId: task.id };
    if (task.state === 'running')
      return host === undefined
        ? { ...base, state: 'starting' }
        : { ...base, state: 'ready', url: host.url };
    if (task.state === 'queued' || task.state === 'paused' || task.state === 'stashed')
      return { ...base, state: task.state };
    return { ...base, state: 'unavailable', reason: `task ${task.id} is ${task.state}` };
  }
  if (host !== undefined)
    return {
      state: 'external',
      url: host.url,
      reason: `process ${host.pid} serves this checkout's host and no task of this checkout runs it`,
    };
  const last = owned.at(-1);
  if (last?.result !== undefined && last.result.kind !== 'success')
    return { state: 'failed', taskId: last.id, reason: describeTask(last) };
  return { state: 'stopped' };
}

/** This checkout's development host as one state. */
export async function devStatus(world: DevWorld, cwd: string): Promise<DevStatus> {
  const observedAt = new Date(world.now()).toISOString();
  let observation: Observation;
  try {
    observation = await observe(world, cwd);
  } catch (error) {
    if (!(error instanceof PueueUnavailable)) throw error;
    return {
      checkoutPath: canonicalPath(cwd),
      state: 'unavailable',
      observedAt,
      reason: error.message,
    };
  }
  return { checkoutPath: observation.checkout.root, observedAt, ...stateOf(observation) };
}

/**
 * Hold the checkout's lock while `work` runs. The lock is a directory with its holder's pid; one
 * whose holder is gone is taken over, and one whose holder lives refuses.
 */
async function withCheckoutLock<T>(
  world: DevWorld,
  root: string,
  work: () => Promise<T>,
): Promise<T> {
  const lock = join(root, ...LOCK_SEGMENTS);
  mkdirSync(join(root, LOCK_SEGMENTS[0]), { recursive: true });
  for (let attempt = 0; ; attempt += 1) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
      let holder: number | undefined;
      try {
        holder = Number.parseInt(readFileSync(join(lock, 'pid'), 'utf8'), 10);
      } catch {
        holder = undefined;
      }
      // A lock without a pid may be one being taken right now: only a dead holder is recovered.
      if (attempt > 0 || holder === undefined || Number.isNaN(holder) || world.isAlive(holder))
        throw new DevRefusal(
          `another start or stop holds ${lock}${holder === undefined || Number.isNaN(holder) ? '' : ` (process ${holder})`}; try again when it finishes`,
        );
      rmSync(lock, { recursive: true, force: true });
    }
  }
  try {
    writeFileSync(join(lock, 'pid'), String(world.pid));
    return await work();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/** Remove this checkout's finished tasks, so the list holds at most its current one. */
function removeFinished(world: DevWorld, owned: readonly PueueTask[], keep?: number): void {
  for (const task of owned)
    if (!isLive(task.state) && task.id !== keep) world.pueue.remove(task.id);
}

/** Start this checkout's host, or report the task already running it. */
export async function devStart(world: DevWorld, cwd: string, wait: boolean): Promise<DevStatus> {
  const { root } = resolveCheckout(world.runner, cwd);
  return withCheckoutLock(world, root, async () => {
    const observation = await observe(world, cwd);
    const current = stateOf(observation);
    if (current.state === 'unavailable' || current.state === 'external')
      throw new DevRefusal(`Not starting: ${current.reason ?? current.state}.`);
    let taskId = observation.live[0]?.id;
    if (taskId === undefined) {
      removeFinished(world, observation.owned);
      world.pueue.ensureGroup(DEV_GROUP);
      taskId = world.pueue.addTask({
        group: DEV_GROUP,
        label: observation.label,
        workingDirectory: root,
        command: DEV_COMMAND,
        environment: world.environment,
      });
    }
    if (!wait) return devStatus(world, cwd);
    const deadline = world.now() + START_WAIT_MILLISECONDS;
    for (;;) {
      const status = await devStatus(world, cwd);
      if (status.state !== 'starting' && status.state !== 'queued') return status;
      if (world.now() >= deadline)
        return {
          ...status,
          reason: `task ${taskId} has not answered after ${START_WAIT_MILLISECONDS / 1000} s`,
        };
      await world.sleep(POLL_MILLISECONDS);
    }
  });
}

async function waitForEnd(world: DevWorld, id: number, label: string, root: string, until: number) {
  for (;;) {
    const task = ownedTasks(world.pueue.tasks(), label, root).find((item) => item.id === id);
    if (task === undefined || !isLive(task.state)) return true;
    if (world.now() >= until) return false;
    await world.sleep(POLL_MILLISECONDS);
  }
}

/** Stop this checkout's host; see the module comment for what it will and will not signal. */
export async function devStop(world: DevWorld, cwd: string): Promise<DevStatus> {
  const { root } = resolveCheckout(world.runner, cwd);
  return withCheckoutLock(world, root, async () => {
    const observation = await observe(world, cwd, true);
    if (observation.live.length > 1)
      throw new DevRefusal(
        `Not stopping: ${stateOf(observation).reason ?? 'several tasks claim this checkout'}.`,
      );
    const task = observation.live[0];
    if (task === undefined) {
      if (observation.host !== undefined)
        throw new DevRefusal(
          `A host this checkout's task did not start answers at ${observation.host.url} (process ${observation.host.pid}); stop it where it was started.`,
        );
      removeFinished(world, observation.owned);
      return {
        checkoutPath: root,
        state: 'stopped',
        observedAt: new Date(world.now()).toISOString(),
      };
    }
    if (task.state === 'running') {
      world.pueue.kill(task.id, 'SIGTERM');
      if (
        !(await waitForEnd(
          world,
          task.id,
          observation.label,
          root,
          world.now() + STOP_GRACE_MILLISECONDS,
        ))
      ) {
        world.pueue.kill(task.id);
        await waitForEnd(
          world,
          task.id,
          observation.label,
          root,
          world.now() + STOP_GRACE_MILLISECONDS,
        );
      }
    } else {
      world.pueue.kill(task.id);
      await waitForEnd(
        world,
        task.id,
        observation.label,
        root,
        world.now() + STOP_GRACE_MILLISECONDS,
      );
    }
    // A supervisor that died before its host leaves a verified process group behind.
    const cleanup = world.runner(['bun', 'src/host/supervisor.ts', 'cleanup'], {
      cwd: join(root, 'applications', 'interborough'),
    });
    const after = await observe(world, cwd);
    removeFinished(world, after.owned);
    if (after.live.length > 0) throw new DevRefusal(`Task ${task.id} is still live after kill.`);
    if (after.host !== undefined)
      throw new DevRefusal(
        `Task ${task.id} ended but a host still answers at ${after.host.url} (process ${after.host.pid})${cleanup.code === 0 ? '' : `; cleanup exited ${cleanup.code}`}.`,
      );
    return devStatus(world, cwd);
  });
}

function describeStatus(status: DevStatus): string {
  const parts = [`${status.checkoutPath}: ${status.state}`];
  if (status.taskId !== undefined) parts.push(`task ${status.taskId}`);
  if (status.url !== undefined) parts.push(status.url);
  if (status.reason !== undefined) parts.push(status.reason);
  return parts.join(', ');
}

/** Run one command; resolves with the exit code and the output to print. */
export async function runDev(
  argv: string[],
  world: DevWorld = defaultWorld(),
  cwd: string = process.cwd(),
): Promise<{ code: number; output: string }> {
  const parsed = parseOptions(argv, { flags: ['json', 'wait'], values: ['lines'] });
  const [command, ...rest] = parsed.positionals;
  if (rest.length > 0 || command === undefined)
    throw new UsageError(
      'Usage: bun scripts/worktree/dev.ts <start [--wait]|status|logs [--lines <n>]|stop> [--json]',
    );
  const json = wantsJson(argv);
  const report = (status: DevStatus, ok: boolean) => ({
    code: ok ? 0 : 1,
    output: json ? JSON.stringify(status) : describeStatus(status),
  });
  try {
    switch (command) {
      case 'status': {
        const status = await devStatus(world, cwd);
        return report(status, status.state !== 'unavailable');
      }
      case 'start': {
        const status = await devStart(world, cwd, parsed.flags.has('wait'));
        return report(status, status.state !== 'failed' && status.state !== 'unavailable');
      }
      case 'stop':
        return report(await devStop(world, cwd), true);
      case 'logs': {
        const lines = Number.parseInt(parsed.values['lines'] ?? '100', 10);
        if (!Number.isInteger(lines) || lines <= 0)
          throw new UsageError('--lines must be a positive integer.');
        const status = await devStatus(world, cwd);
        if (status.taskId === undefined)
          return {
            code: 1,
            output: `${status.checkoutPath} has no task to read (${status.state}).`,
          };
        return { code: 0, output: world.pueue.log(status.taskId, lines).trimEnd() };
      }
      default:
        throw new UsageError(`Unknown command ${command}.`);
    }
  } catch (error) {
    if (error instanceof DevRefusal || error instanceof PueueUnavailable)
      return {
        code: 1,
        output: json ? JSON.stringify({ ok: false, error: error.message }) : error.message,
      };
    throw error;
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  try {
    const result = await runDev(argv);
    emitResult(argv, result);
    process.exitCode = result.code;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
