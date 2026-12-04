/**
 * Runs a command in a process group of its own, forwards the signals this process gets to the
 * group, and terminates whatever the group leaves behind when the command ends, so a leaked
 * background process or server never outlives its run.
 */

import { spawn } from 'node:child_process';
import { constants } from 'node:os';

import { errorCode, isProcessGroupAlive } from '../packages/process-lease/src/index.ts';
import { rootScriptEnvironment } from './environment-configuration.ts';

/** How long a terminated process group may take to exit before it is killed. */
const stragglerGraceMilliseconds = 2000;

/**
 * Terminates whatever is left in a process group: SIGTERM, then SIGKILL once the grace period has
 * passed with a member still alive.
 */
export async function terminateProcessGroup(processGroup: number): Promise<void> {
  const signalGroup = (signal: NodeJS.Signals): boolean => {
    try {
      process.kill(-processGroup, signal);
      return true;
    } catch (error) {
      // The group has exited (ESRCH), or only a zombie leader is left that macOS refuses to signal
      // (EPERM); any other failure to signal our own child's group is thrown.
      const code = errorCode(error);
      if (code === 'ESRCH' || code === 'EPERM') return false;
      throw error;
    }
  };
  if (!signalGroup('SIGTERM')) return;
  for (let waited = 0; waited < stragglerGraceMilliseconds; waited += 50) {
    if (!isProcessGroupAlive(processGroup, undefined)) return;
    await Bun.sleep(50);
  }
  signalGroup('SIGKILL');
}

export type ProcessGroupRun = {
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly cwd?: string;
  /** Called once the group exists, with its id (the leader's pid). */
  readonly onStarted?: (processGroup: number) => void;
};

/**
 * Runs `argv` in a process group of its own, with the standard output and error of this process,
 * and resolves to its exit code (128 plus the signal number when a signal ended it).
 */
export async function runInProcessGroup(
  argv: readonly string[],
  run: ProcessGroupRun = {},
): Promise<number> {
  const [program = 'sh', ...rest] = argv;
  const child = spawn(program, rest, {
    detached: true,
    ...(run.environment === undefined ? {} : { env: run.environment }),
    ...(run.cwd === undefined ? {} : { cwd: run.cwd }),
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const exited = new Promise<[number | null, NodeJS.Signals | null]>((resolve, reject) => {
    child.once('exit', (code, signal) => resolve([code, signal]));
    child.once('error', reject);
  });
  const processGroup = child.pid;
  if (processGroup === undefined) {
    await exited;
    return 127;
  }
  const forward = (signal: NodeJS.Signals): void => {
    try {
      process.kill(-processGroup, signal);
    } catch {
      // The group is already gone.
    }
  };
  const forwarded = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  for (const signal of forwarded) process.on(signal, forward);
  try {
    run.onStarted?.(processGroup);
    const [code, signal] = await exited;
    if (signal) return 128 + (constants.signals[signal] ?? 0);
    return code ?? 1;
  } finally {
    for (const signal of forwarded) process.off(signal, forward);
    await terminateProcessGroup(processGroup);
  }
}

/** Usage: `bun scripts/process-group.ts <command> [arguments...]` runs the command in its own group. */
if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv.length === 0) {
    process.stderr.write('usage: bun scripts/process-group.ts <command> [arguments...]\n');
    process.exitCode = 64;
  } else {
    process.exitCode = await runInProcessGroup(argv, { environment: rootScriptEnvironment() });
  }
}
