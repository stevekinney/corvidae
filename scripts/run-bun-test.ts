/**
 * Starts `bun test` the way every lane does: the repository's per-test deadline
 * (`scripts/test-deadlines.ts`), the heartbeat preload and the watchdog over the run
 * (`scripts/test-watchdog.ts`), in a process group of its own whose signals this process forwards.
 *
 * `scripts/bun-test.ts`, `scripts/bun-test-junit.ts` and `scripts/bun-test-selected.ts` call it, as
 * do the few runners that start `bun test` themselves (Interborough's coverage, the playground's
 * tests, the curated build check). It holds no slot and waits for nothing: how many tests run at
 * once is the caller's `--parallel` count, or {@link defaultWorkerCount} for a bare `--parallel`.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { availableParallelism, tmpdir, totalmem } from 'node:os';
import { basename, join } from 'node:path';

import { rootScriptEnvironment } from './environment-configuration.ts';
import { runInProcessGroup } from './process-group.ts';
import { readProcessTable, type ProcessTable } from './process-table.ts';
import { TEST_TIMEOUT_ARGUMENT } from './test-deadlines.ts';
import {
  defaultMemoryCeilingBytes,
  describeWatch,
  heartbeatDirectoryVariable,
  runawayExitCode,
  stallGuardMilliseconds,
  stallProcessorShare,
  startTestWatchdog,
  watchdogReportVariable,
  type WatchdogOutcome,
} from './test-watchdog.ts';

/** The default `bun test` command, with the repository's per-test deadline. */
export const bunTestCommand = ['bun', 'test', TEST_TIMEOUT_ARGUMENT] as const;

/** Memory budgeted to each test worker when the count is chosen from the machine. */
const memoryPerWorker = 1.5 * 1024 ** 3;

export type Machine = { readonly processors: number; readonly totalMemoryBytes: number };

function currentMachine(): Machine {
  return { processors: availableParallelism(), totalMemoryBytes: totalmem() };
}

/**
 * The workers a bare `--parallel` starts: the machine's available parallelism, capped by memory at
 * one worker per 1.5 GiB, rounded down, and at least one.
 */
export function defaultWorkerCount(machine: Machine = currentMachine()): number {
  const byMemory = Math.floor(machine.totalMemoryBytes / memoryPerWorker);
  return Math.max(1, Math.min(machine.processors, byMemory));
}

/**
 * `argumentsList` with every bare `--parallel` given an explicit count. A `--parallel=k` the caller
 * wrote stays as written outside duration measurement. Keep Bun's worker isolation when
 * measuring so each file still gets a fresh global and module registry.
 */
export function withDefaultWorkers(
  argumentsList: readonly string[],
  workers: number = defaultWorkerCount(),
  measuring = false,
): string[] {
  return argumentsList.flatMap((argument) => {
    if (measuring && (argument === '--parallel' || argument.startsWith('--parallel='))) {
      return ['--parallel=1', '--isolate'];
    }
    return argument === '--parallel' ? `--parallel=${workers}` : argument;
  });
}

/** The preload through which every test process records its heartbeat. */
const heartbeatPreload = join(import.meta.dir, 'test-heartbeat.ts');

/**
 * Whether the command is a `bun test`, the default or a runner's own (`bun --config=… test`),
 * rather than a stand-in a test of this module substitutes.
 */
export function isBunTestCommand(command: readonly string[]): boolean {
  const [program = ''] = command;
  return basename(program) === 'bun' && command.includes('test');
}

export type RunBunTestOptions = {
  /** The arguments after `bun test` and its deadline. */
  readonly bunTestArguments: readonly string[];
  /** The environment `bun test` inherits; defaults to this process's. */
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly cwd?: string;
  readonly readProcessTable?: () => ProcessTable | undefined;
  readonly report?: (line: string) => void;
  /** The program that runs the tests, before the arguments; tests of this module substitute a stand-in. */
  readonly command?: readonly string[];
  /** The watchdog's limits (`scripts/test-watchdog.ts`); only its own tests pass any. */
  readonly watchdog?: {
    /** Defaults to `defaultMemoryCeilingBytes`. */
    readonly ceilingBytes?: number;
    /** Defaults to `stallGuardMilliseconds`. */
    readonly stallGuardMilliseconds?: number;
    readonly sampleIntervalMilliseconds?: number;
    /** Where the run's heartbeat directory is made; defaults to the temporary directory. */
    readonly heartbeatParentDirectory?: string;
  };
};

/**
 * The directory the run's test processes record their heartbeats in. A stand-in command is no
 * `bun test` and records none, and a directory that cannot be made leaves the stall guard off.
 */
async function makeHeartbeatDirectory(
  options: RunBunTestOptions,
  report: (line: string) => void,
): Promise<string | undefined> {
  if (!isBunTestCommand(options.command ?? bunTestCommand)) return undefined;
  try {
    return await mkdtemp(
      join(options.watchdog?.heartbeatParentDirectory ?? tmpdir(), 'corvidae-test-heartbeats-'),
    );
  } catch (error) {
    report(`run-bun-test: running without the stall guard: ${(error as Error).message}`);
    return undefined;
  }
}

/** Runs `bun test` under the watchdog and resolves to its exit code. */
export async function runBunTest(input: RunBunTestOptions): Promise<number> {
  // Snapshotted, so a caller that reuses its options object cannot change a run after an await.
  const options = { ...input, bunTestArguments: [...input.bunTestArguments] };
  const environment = { ...(options.environment ?? rootScriptEnvironment()) };
  const report = options.report ?? ((line: string) => process.stderr.write(`${line}\n`));
  const argumentsList = withDefaultWorkers(
    options.bunTestArguments,
    defaultWorkerCount(),
    environment['CORVIDAE_MEASURE_TEST_DURATIONS'] === '1',
  );
  const read = options.readProcessTable ?? readProcessTable;
  const heartbeatDirectory = await makeHeartbeatDirectory(options, report);
  const ceilingBytes = options.watchdog?.ceilingBytes ?? defaultMemoryCeilingBytes;
  let watchdog: ReturnType<typeof startTestWatchdog> | undefined;
  let watched: WatchdogOutcome | undefined;
  try {
    const code = await runInProcessGroup(
      [
        ...(options.command ?? bunTestCommand),
        ...(heartbeatDirectory === undefined ? [] : ['--preload', heartbeatPreload]),
        ...argumentsList,
      ],
      {
        environment: {
          ...environment,
          ...(heartbeatDirectory === undefined
            ? {}
            : { [heartbeatDirectoryVariable]: heartbeatDirectory }),
        },
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        onStarted: (processGroup) => {
          watchdog = startTestWatchdog({
            leader: processGroup,
            readProcessTable: read,
            ceilingBytes,
            run: argumentsList.join(' '),
            stallGuard: {
              milliseconds: options.watchdog?.stallGuardMilliseconds ?? stallGuardMilliseconds,
              processorShare: stallProcessorShare,
            },
            ...(heartbeatDirectory === undefined ? {} : { heartbeatDirectory }),
            ...(options.watchdog?.sampleIntervalMilliseconds === undefined
              ? {}
              : { sampleIntervalMilliseconds: options.watchdog.sampleIntervalMilliseconds }),
          });
        },
      },
    );
    watched = await watchdog?.stop();
    if (watched?.killed === undefined) return code;
    report(`run-bun-test: ${watched.killed}`);
    return runawayExitCode;
  } finally {
    watched ??= await watchdog?.stop();
    // A stand-in command is no test run, so it has nothing to measure.
    const measuring =
      isBunTestCommand(options.command ?? bunTestCommand) &&
      (environment[watchdogReportVariable] ?? '') !== '';
    if (watched !== undefined && measuring) {
      report(`run-bun-test: ${describeWatch(watched, ceilingBytes)}`);
    }
    if (heartbeatDirectory !== undefined) {
      await rm(heartbeatDirectory, { recursive: true, force: true });
    }
  }
}
