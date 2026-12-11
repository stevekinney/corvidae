#!/usr/bin/env bun
/**
 * The Pueue client the worktree scripts share: it reads `pueue status --json` defensively, finds
 * the tasks a checkout owns, and adds, kills and removes them. Pueue is the process owner for
 * long-lived per-checkout work (a development host, the local wait of a Sprite lane run): its
 * daemon outlives the session that started a task, so a restarted session can still read the
 * task's state and log, and stop it by its identifier instead of by a command-name pattern.
 *
 * It never limits concurrency. Each kind of task has its own group, created with `parallel 0`
 * (unlimited), because a group's default limit of one would queue a second checkout's host behind
 * the first one indefinitely. Nothing here waits for a slot.
 *
 * A task is this checkout's only when both its label and its working directory match. A label is
 * derived from the checkout's canonical path, but a label alone can be reused by hand, and a path
 * alone holds every kind of task.
 *
 * `pueue wait` exits 0 even when the task failed, so callers read the result from the status:
 *
 *   bun scripts/worktree/pueue.ts result <task id> [--json]
 *
 * prints the task's state and exits with its code: 0 for success, the task's own exit code for a
 * failure, 1 for any other end (killed, failed to start, a failed dependency) and 3 while it has not
 * finished. Exit 2 is invalid usage.
 *
 * Pueue records the environment `pueue add` runs with in its state file, where `pueue status
 * --json` shows it to anyone on the account. `addTask` therefore drops variables whose names look
 * like secrets before it calls `pueue add` ({@link secretNames}).
 *
 * @module pueue
 */

import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import {
  defaultRunner,
  emitResult,
  parseOptions,
  type Runner,
  UsageError,
  wantsJson,
} from '../chef/process-runner.ts';

/** Where a task is in its life, reduced from Pueue's status variants. */
export type TaskState = 'queued' | 'running' | 'paused' | 'stashed' | 'locked' | 'done' | 'unknown';

/** How a finished task ended. */
type TaskResult =
  | { kind: 'success' }
  | { kind: 'failed'; code: number }
  | { kind: 'killed' }
  | { kind: 'other'; detail: string };

/** The parts of a Pueue task the worktree scripts read. The environment is never kept. */
export interface PueueTask {
  id: number;
  label: string | undefined;
  /** The task's working directory, as Pueue recorded it. */
  path: string;
  group: string;
  command: string;
  state: TaskState;
  /** Present once `state` is `done`. */
  result?: TaskResult;
}

export class PueueUnavailable extends Error {}

const STATE_BY_VARIANT: Readonly<Record<string, TaskState>> = {
  Queued: 'queued',
  Running: 'running',
  Paused: 'paused',
  Stashed: 'stashed',
  Locked: 'locked',
  Done: 'done',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Pueue's `result` value: `"Success"`, `"Killed"`, `{ "Failed": n }`, or another variant. */
function parseTaskResult(value: unknown): TaskResult {
  if (value === 'Success') return { kind: 'success' };
  if (value === 'Killed') return { kind: 'killed' };
  if (isRecord(value) && Object.hasOwn(value, 'Failed') && typeof value['Failed'] === 'number')
    return { kind: 'failed', code: value['Failed'] };
  if (typeof value === 'string') return { kind: 'other', detail: value };
  if (isRecord(value)) return { kind: 'other', detail: Object.keys(value).join(',') || 'unknown' };
  return { kind: 'other', detail: 'unknown' };
}

/** One task from `pueue status --json`, or `undefined` for an entry without an id or path. */
function parseTask(value: unknown): PueueTask | undefined {
  if (!isRecord(value)) return undefined;
  const { id, label, path, group, command, status } = value;
  if (typeof id !== 'number' || typeof path !== 'string') return undefined;
  let state: TaskState = 'unknown';
  let result: TaskResult | undefined;
  // A status is either a bare variant name ("Locked") or an object with one variant key.
  if (typeof status === 'string') {
    state = Object.hasOwn(STATE_BY_VARIANT, status)
      ? (STATE_BY_VARIANT[status] ?? 'unknown')
      : 'unknown';
  } else if (isRecord(status)) {
    const variant = Object.keys(status)[0] ?? '';
    state = Object.hasOwn(STATE_BY_VARIANT, variant)
      ? (STATE_BY_VARIANT[variant] ?? 'unknown')
      : 'unknown';
    const body = status[variant];
    if (state === 'done') result = parseTaskResult(isRecord(body) ? body['result'] : undefined);
  }
  return {
    id,
    label: typeof label === 'string' ? label : undefined,
    path,
    group: typeof group === 'string' ? group : 'default',
    command: typeof command === 'string' ? command : '',
    state,
    ...(result === undefined ? {} : { result }),
  };
}

/** Every task in a `pueue status --json` document; anything unreadable is a `PueueUnavailable`. */
export function parseStatus(text: string): PueueTask[] {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    throw new PueueUnavailable('pueue status --json did not print JSON');
  }
  if (!isRecord(document) || !isRecord(document['tasks']))
    throw new PueueUnavailable('pueue status --json has no tasks object');
  const tasks: PueueTask[] = [];
  for (const entry of Object.values(document['tasks'])) {
    const task = parseTask(entry);
    if (task !== undefined) tasks.push(task);
  }
  return tasks.toSorted((left, right) => left.id - right.id);
}

/** The groups in a `pueue status --json` document. */
function parseGroups(text: string): string[] {
  try {
    const document: unknown = JSON.parse(text);
    return isRecord(document) && isRecord(document['groups'])
      ? Object.keys(document['groups'])
      : [];
  } catch {
    return [];
  }
}

/** The canonical form of `path`: the kernel and Pueue both report resolved paths. */
export function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** A label for `kind` in the checkout at `checkout`: a task belongs to a directory, not a branch. */
export function taskLabel(kind: string, checkout: string): string {
  const digest = createHash('sha256').update(canonicalPath(checkout)).digest('hex').slice(0, 8);
  return `corvidae-${kind}-${digest}`;
}

/** The tasks in `tasks` whose label and working directory both say they are this checkout's. */
export function ownedTasks(
  tasks: readonly PueueTask[],
  label: string,
  checkout: string,
): PueueTask[] {
  const path = canonicalPath(checkout);
  return tasks.filter((task) => task.label === label && canonicalPath(task.path) === path);
}

/** Whether a task in `state` has not finished. */
export function isLive(state: TaskState): boolean {
  return state !== 'done';
}

/** A variable name that looks like it holds a credential. */
const SECRET_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSPHRASE|CREDENTIAL|AUTH|COOKIE|SESSION)/i;

/**
 * The names in `environment` that look like credentials. Pueue writes the environment of `pueue
 * add` into its state file and prints it in `pueue status --json`, so a key in the adding shell
 * would otherwise sit there for as long as the task is listed. `addTask` unsets these with `env -u`.
 */
function secretNames(environment: Readonly<Record<string, string | undefined>>): string[] {
  return Object.keys(environment)
    .filter((name) => environment[name] !== undefined && SECRET_NAME.test(name))
    .toSorted();
}

/** The Pueue client the scripts use, over a `Runner` so tests can substitute a fake daemon. */
export class Pueue {
  constructor(private readonly runner: Runner = defaultRunner) {}

  private run(args: string[], unset: readonly string[] = []) {
    let result;
    try {
      const command =
        unset.length === 0
          ? ['pueue', ...args]
          : ['env', ...unset.flatMap((name) => ['-u', name]), 'pueue', ...args];
      result = this.runner(command);
    } catch (error) {
      throw new PueueUnavailable(
        `pueue ${args[0] ?? ''} could not run (${error instanceof Error ? error.message : String(error)}); install Pueue and start its daemon with pueued -d`,
      );
    }
    return result;
  }

  private checked(args: string[], unset: readonly string[] = []): string {
    const result = this.run(args, unset);
    // The default runner reports a program it could not start as exit 127.
    if (result.code === 127)
      throw new PueueUnavailable(
        `pueue could not run (${result.stderr.trim()}); install Pueue and start its daemon with pueued -d`,
      );
    if (result.code !== 0) {
      const detail = (result.stderr.trim() || result.stdout.trim())
        .split('\n')
        .slice(-2)
        .join(' | ');
      throw new PueueUnavailable(`pueue ${args.join(' ')} failed (exit ${result.code}): ${detail}`);
    }
    return result.stdout;
  }

  /** Every task the daemon knows. */
  tasks(): PueueTask[] {
    return parseStatus(this.checked(['status', '--json']));
  }

  /** Create `group` with no limit on parallel tasks, unless it exists. */
  ensureGroup(group: string): void {
    const groups = parseGroups(this.checked(['status', '--json']));
    if (!groups.includes(group)) this.checked(['group', 'add', group]);
    this.checked(['parallel', '--group', group, '0']);
  }

  /** Add `command` (one shell string, which Pueue runs with `sh -c`) and return its id. */
  addTask(options: {
    group: string;
    label: string;
    workingDirectory: string;
    command: string;
    environment: Readonly<Record<string, string | undefined>>;
  }): number {
    const output = this.checked(
      [
        'add',
        '--group',
        options.group,
        '--label',
        options.label,
        '--working-directory',
        options.workingDirectory,
        '--print-task-id',
        '--',
        options.command,
      ],
      secretNames(options.environment),
    );
    const id = Number.parseInt(output.trim(), 10);
    if (!Number.isInteger(id) || id < 0)
      throw new PueueUnavailable(
        `pueue add printed ${JSON.stringify(output.trim())}, not a task id`,
      );
    return id;
  }

  /**
   * Without `signal`, Pueue's own kill of the task's process and its children. With one, that
   * signal to the task's process only, so a supervisor can forward it and shut down in order.
   */
  kill(id: number, signal?: 'SIGTERM' | 'SIGINT'): void {
    this.checked(
      signal === undefined ? ['kill', String(id)] : ['kill', '--signal', signal, String(id)],
    );
  }

  /** Remove a finished task from the list. */
  remove(id: number): void {
    this.checked(['remove', String(id)]);
  }

  /** The last `lines` lines of the task's log. */
  log(id: number, lines: number): string {
    return this.checked(['log', String(id), '--lines', String(lines)]);
  }
}

/** The exit code `result` reports for a task: see the module comment. */
export function resultExitCode(task: PueueTask | undefined): number {
  if (task === undefined) return 1;
  if (task.state !== 'done' || task.result === undefined) return 3;
  if (task.result.kind === 'success') return 0;
  if (task.result.kind === 'failed') return task.result.code === 0 ? 1 : task.result.code;
  return 1;
}

/** Describe a task's result for a person. */
export function describeTask(task: PueueTask): string {
  const result = task.result;
  const ending =
    result === undefined
      ? task.state
      : result.kind === 'success'
        ? 'succeeded'
        : result.kind === 'failed'
          ? `failed with exit ${result.code}`
          : result.kind === 'killed'
            ? 'was killed'
            : `ended (${result.detail})`;
  return `Task ${task.id}${task.label === undefined ? '' : ` (${task.label})`} ${ending}.`;
}

/** The `result` command: one task's state, with its exit code as ours. */
export function runResult(
  argv: string[],
  pueue: Pueue = new Pueue(),
): { code: number; output: string } {
  const parsed = parseOptions(argv, { flags: ['json'] });
  const [command, idText, ...rest] = parsed.positionals;
  if (command !== 'result' || idText === undefined || rest.length > 0)
    throw new UsageError('Usage: bun scripts/worktree/pueue.ts result <task id> [--json]');
  const id = Number.parseInt(idText, 10);
  if (!Number.isInteger(id) || id < 0 || String(id) !== idText)
    throw new UsageError(`${idText} is not a task id.`);
  const task = pueue.tasks().find((item) => item.id === id);
  const code = resultExitCode(task);
  if (wantsJson(argv)) return { code, output: JSON.stringify({ id, task: task ?? null, code }) };
  return { code, output: task === undefined ? `No task ${id}.` : describeTask(task) };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  try {
    const result = runResult(argv);
    emitResult(argv, result);
    process.exitCode = result.code;
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 2;
    } else if (error instanceof PueueUnavailable) {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    } else throw error;
  }
}
