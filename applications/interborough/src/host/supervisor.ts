/**
 * The supervisor behind `start` and `dev`: it runs the host as a child process and starts it again
 * each time it exits with {@link RESTART_EXIT_CODE}, which is how `POST /host/restart` works. Any
 * other exit ends the supervisor with the child's own code, so a crash is a crash and a signal
 * stops the whole tree.
 *
 * ```sh
 * bun src/host/supervisor.ts serve   # bun --no-install src/host/serve.ts   (`start`)
 * bun src/host/supervisor.ts dev     # bun --no-install --watch src/host/dev.ts   (`dev`)
 * bun src/host/supervisor.ts dev --plugin ./my-plugin   # the same, loading that plugin folder (COR-1881)
 * bun src/host/supervisor.ts dev --showcase   # the same, on the showcase home with believable content
 * ```
 *
 * `serve` refuses to start without a generation published under `build/` (or the directory
 * `INTERBOROUGH_BUILD_DIRECTORY` names) and tells the person to run `bun run build`. `dev` builds
 * for itself. Under `bun --watch` the child's exit code is the code the host exited with, so the
 * supervisor sees the same code in both modes. A source change restarts the host inside
 * `bun --watch` without involving the supervisor.
 *
 * `dev` run in a linked git worktree gives its host a home under that worktree's `tmp/` and a free
 * port, each unless `INTERBOROUGH_HOME` or `INTERBOROUGH_PORT` is set (`worktree-instance.ts`,
 * COR-2540; `--showcase` derives only the port, its home being its own already). It chooses them once and hands them to every host it starts, so a restart comes back on
 * the same address.
 *
 * SIGINT and SIGTERM go to the child, and the supervisor exits once it has gone. After a supervisor
 * is killed outright, `cleanup` retires its verified process group and Cinder generation group.
 *
 * @module supervisor
 */

import { resolveBungalowDescriptor, resolveBungalowRoot } from '@lostgradient/bungalow';
import { sha256HexSync } from '@lostgradient/cryptography';
import {
  acquireOwnedProcessLease,
  OwnedProcessGroupUnverifiedError,
  retireOwnedProcessLease,
  runOwnedProcessGroup,
  type HeldHostLock,
} from '@lostgradient/process-lease';
import { readdir } from 'node:fs/promises';
import { constants, homedir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';

import {
  BUILD_INFO_FILE,
  publishedBrowserBuildDirectory,
  runGit,
  staleBuildProblem,
  type GitRunner,
} from './build-info.ts';
import { DEVELOPMENT_PLUGIN_FLAG } from './development-plugin-flag.ts';
import { processEnvironment, resolveBuildDirectory } from './environment-configuration.ts';
import {
  deriveLaunchCommand,
  launchCommandEnvironment,
  type LaunchCommand,
} from './launch-command.ts';
import { RESTART_EXIT_CODE } from './restart.ts';
import { SHOWCASE_FLAG, showcaseEnvironment } from './showcase.ts';
import {
  derivedInstanceMessage,
  deriveInstanceEnvironment,
  linkedWorktreeRoot,
  operatingSystemFreePort,
  readGitDirectories,
  type GitReader,
} from './worktree-instance.ts';

/** The two ways to run the host: `serve` for production, `dev` for the watching development host. */
export type SupervisorMode = 'serve' | 'dev';

const HOST_DIRECTORY = import.meta.dir;

const PACKAGE_DIRECTORY = join(HOST_DIRECTORY, '..', '..');

/** Derive the supervisor lease identity for this environment, mode, and worktree. */
export function supervisorLeaseIdentity(
  environment: Readonly<Record<string, string | undefined>>,
  showcase: boolean,
  root: string,
  nonce: string = crypto.randomUUID(),
): string {
  const homeEnvironment = showcase ? showcaseEnvironment(environment, root) : environment;
  const options = { name: 'interborough', environment: homeEnvironment, homeDirectory: homedir() };
  const descriptor = showcase
    ? { kind: 'local' as const, root: resolveBungalowRoot(options) }
    : resolveBungalowDescriptor(options);
  return sha256HexSync('root' in descriptor ? descriptor.root : nonce);
}

/**
 * The command that runs the host in `mode`: Bun on the mode's entry (`serve.ts` or `dev.ts`, or
 * `entry` instead). `--no-install` keeps Bun from installing anything at start, so an import that
 * nothing provides fails instead of reaching a registry, and `dev` adds `--watch` and passes each
 * of `pluginPaths` to the entry as `--plugin <path>`, and `showcase` as `--showcase`.
 */
export function hostCommand(
  mode: SupervisorMode,
  entry?: string,
  pluginPaths: readonly string[] = [],
  showcase = false,
): string[] {
  const script = entry ?? join(HOST_DIRECTORY, mode === 'dev' ? 'dev.ts' : 'serve.ts');
  return mode === 'dev'
    ? [
        process.execPath,
        '--no-install',
        '--watch',
        script,
        ...pluginPaths.flatMap((path) => [DEVELOPMENT_PLUGIN_FLAG, path]),
        ...(showcase ? [SHOWCASE_FLAG] : []),
      ]
    : [process.execPath, '--no-install', script];
}

/** The part of `process` the supervisor listens on, so a test can stand another emitter in for it. */
export type SupervisorSignals = {
  /** Listen for `signal`. */
  on(signal: 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
  /** Stop listening with `listener`. */
  off(signal: 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
};

/** What {@link supervise} runs, and how it reports. */
export type SuperviseOptions = {
  /** The child's command. */
  readonly command: readonly string[];
  /** The child's working directory. Defaults to the package root, where `bunfig.toml` is. */
  readonly cwd?: string;
  /**
   * The child's environment. Defaults to the supervisor's own. {@link runSupervisor} adds the
   * launch command it recorded at startup (`launch-command.ts`), so every host it starts can say
   * how to start it again.
   */
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /**
   * Checked before every start, the first included. A message ends the supervisor with exit code 1
   * and nothing started; `undefined` lets the start go ahead.
   */
  readonly prepare?: () => string | undefined;
  /** Receives the supervisor's progress lines. Defaults to `console.info`. */
  readonly log?: (message: string) => void;
  /** Receives the supervisor's error lines. Defaults to `console.error`. */
  readonly error?: (message: string) => void;
  /** Where SIGINT and SIGTERM are heard. Defaults to the process. */
  readonly signals?: SupervisorSignals;
  /** Lease held on behalf of the supervised host. */
  readonly owned?: HeldHostLock;
};

/** The number of the signal that ended a child, or 0 when none did. */
function signalNumber(signal: NodeJS.Signals | number | null): number {
  if (signal === null) return 0;
  return typeof signal === 'number' ? signal : constants.signals[signal];
}

/**
 * Run `options.command` as a child, starting it again each time it exits with
 * {@link RESTART_EXIT_CODE}, and resolve with the exit code the supervisor should end with: the
 * child's own for any other exit. A child that a signal ended is the code `128 + signal`.
 *
 * SIGINT and SIGTERM are forwarded to the running child and stop the loop: a child that then exits
 * 75 (a restart racing the signal) or by that signal is a clean stop, exit code 0.
 */
export async function supervise(options: SuperviseOptions): Promise<number> {
  const log = options.log ?? ((message) => console.info(message));
  const error = options.error ?? ((message) => console.error(message));
  const signals = options.signals ?? process;
  let stopping = false;
  let child: Bun.Subprocess | undefined;
  let signalOwned: ((signal: NodeJS.Signals) => void) | undefined;
  const forward = (signal: 'SIGINT' | 'SIGTERM') => () => {
    stopping = true;
    child?.kill(signal);
    signalOwned?.(signal);
  };
  const handlers = { SIGINT: forward('SIGINT'), SIGTERM: forward('SIGTERM') } as const;
  signals.on('SIGINT', handlers.SIGINT);
  signals.on('SIGTERM', handlers.SIGTERM);
  try {
    for (;;) {
      if (stopping) return 0;
      const problem = options.prepare?.();
      if (problem !== undefined) {
        error(problem);
        return 1;
      }
      if (options.owned !== undefined) {
        const lease = options.owned;
        const code = await runOwnedProcessGroup({
          command: options.command,
          cwd: options.cwd ?? PACKAGE_DIRECTORY,
          environment: options.environment ?? processEnvironment(),
          token: lease.token,
          handleSignals: false,
          register: async (pid) => lease.recordProcessGroup(pid),
          started: (pid, forwardSignal) => {
            signalOwned = forwardSignal;
            log(`Started the host (process ${pid}).`);
            return !stopping;
          },
        });
        signalOwned = undefined;
        if (stopping) return code === RESTART_EXIT_CODE || code === 125 || code >= 128 ? 0 : code;
        if (code !== RESTART_EXIT_CODE) return code;
        log('The host asked to restart. Starting it again.');
        continue;
      }
      const running = Bun.spawn([...options.command], {
        cwd: options.cwd ?? PACKAGE_DIRECTORY,
        ...(options.environment === undefined ? {} : { env: { ...options.environment } }),
        stdin: 'ignore',
        stdout: 'inherit',
        stderr: 'inherit',
      });
      child = running;
      log(`Started the host (process ${running.pid}).`);
      await running.exited;
      child = undefined;
      const signal = running.signalCode;
      const code = running.exitCode ?? 128 + signalNumber(signal);
      if (stopping) return code === RESTART_EXIT_CODE || signal !== null ? 0 : code;
      if (code !== RESTART_EXIT_CODE) return code;
      log('The host asked to restart. Starting it again.');
    }
  } finally {
    signals.off('SIGINT', handlers.SIGINT);
    signals.off('SIGTERM', handlers.SIGTERM);
  }
}

/** What {@link runSupervisor} asks about the checkout it runs in, each part replaceable by a test. */
export type WorktreeProbe = {
  /** The directory whose checkout is asked about. Defaults to the working directory, where `bun run dev` was run. */
  readonly directory?: string;
  /** The git lookup. Defaults to the machine's git. */
  readonly read?: GitReader;
  /** Picks the port a linked worktree's host listens on. Defaults to one the operating system says is free. */
  readonly freePort?: () => number | Promise<number>;
};

/**
 * Why `serve` must not start on the build in `buildDirectory`, or `undefined` when it may: the
 * build is missing, or it was made from a commit or an uncommitted tree that is no longer the
 * checkout's (`build-info.ts`). Checked before every start, so a restart after a commit is refused too.
 */
export function serveProblem(
  buildDirectory: string,
  source: string = PACKAGE_DIRECTORY,
  git: GitRunner = runGit,
): string | undefined {
  if (publishedBrowserBuildDirectory(buildDirectory) === undefined) {
    const pointer = join(buildDirectory, BUILD_INFO_FILE);
    return `Interborough has not been built: no generation in ${pointer}. Run \`bun run build\` first.`;
  }
  return staleBuildProblem(buildDirectory, source, git);
}

const USAGE =
  'Usage: bun src/host/supervisor.ts <serve|dev> [--entry <path>] [--plugin <path>]… [--showcase], or bun src/host/supervisor.ts cleanup (--plugin and --showcase are for dev only)';

/**
 * Run the supervisor for the command line `bun src/host/supervisor.ts <serve|dev> [--entry
 * <path>] [--plugin <path>]… [--showcase]` and resolve with its exit code. `--entry` runs another module in
 * place of the mode's own entry, which is how the tests run a host of their own under the real
 * supervisor. `--plugin` (dev only, repeatable) names a plugin folder the development host loads
 * as a development source; a relative path is taken from the directory the command ran in.
 * `--showcase` (dev only) runs the showcase host (`showcase.ts`).
 *
 * `launch` is the terminal command that started the supervisor, worked out from this process by
 * default (`launch-command.ts`). Every host it runs is handed it, so the host can report how to
 * start it again after a restart that does not come back.
 */
export async function runSupervisor(
  argumentsList: readonly string[],
  launch: LaunchCommand = deriveLaunchCommand({
    environment: processEnvironment(),
    argv: process.argv,
    cwd: process.cwd(),
  }),
  worktree: WorktreeProbe = {},
): Promise<number> {
  const [mode, ...rest] = argumentsList;
  if (mode === 'cleanup' && rest.length === 0) {
    const found = (worktree.read ?? readGitDirectories)(worktree.directory ?? process.cwd());
    if (found === undefined) throw new Error('Cleanup requires a verified git worktree.');
    const deadline = performance.now() + 60_000;
    const directory = join(found.topLevel, 'tmp');
    const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const locks = new Set<string>();
    for (const name of names) {
      const match =
        /^(interborough-supervisor-[0-9a-f]{64}\.lock)(?:\.pending-[0-9a-f-]{36})?$/.exec(name);
      if (match?.[1] !== undefined) locks.add(match[1]);
    }
    for (const name of locks) {
      await retireOwnedProcessLease(
        join(directory, name),
        found.topLevel,
        deadline,
        undefined,
        true,
      );
    }
    await retireOwnedProcessLease(
      join(found.topLevel, 'components', 'core', '.generate-lock'),
      found.topLevel,
      deadline,
      undefined,
      true,
    );
    return 0;
  }
  let entry: string | undefined;
  const pluginPaths: string[] = [];
  let showcase = false;
  let understood = mode === 'serve' || mode === 'dev';
  for (let index = 0; understood && index < rest.length; index += 2) {
    const flag = rest[index];
    const value = rest[index + 1];
    // The one flag that takes no value: it leaves the next argument to be read as a flag.
    if (flag === SHOWCASE_FLAG && mode === 'dev' && !showcase) {
      showcase = true;
      index -= 1;
    } else if (value === undefined) understood = false;
    else if (flag === '--entry' && entry === undefined) entry = value;
    else if (flag === DEVELOPMENT_PLUGIN_FLAG && mode === 'dev' && value !== '') {
      pluginPaths.push(resolvePath(value));
    } else understood = false;
  }
  if (!understood || (mode !== 'serve' && mode !== 'dev')) {
    console.error(USAGE);
    return 2;
  }
  const environment = processEnvironment();
  const command = hostCommand(mode, entry, pluginPaths, showcase);
  // Recorded once, when the supervisor starts, and handed to every host it runs (COR-2009).
  const childEnvironment = { ...environment, ...launchCommandEnvironment(launch) };
  let supervisorEnvironment = childEnvironment;
  if (mode === 'dev') {
    // A linked git worktree runs its own host (COR-2540). The home and the port are chosen once,
    // here, and handed to every host this supervisor starts, so a restart or a `--watch` reload
    // comes back on the same address the open pages and the instance record already name.
    const instance = await deriveInstanceEnvironment(
      childEnvironment,
      linkedWorktreeRoot(worktree.directory ?? process.cwd(), worktree.read),
      worktree.freePort ?? operatingSystemFreePort,
      // The showcase host has a home of its own, per worktree already, so only its port is derived.
      { home: !showcase },
    );
    if (instance.derived !== undefined) console.info(derivedInstanceMessage(instance.derived));
    supervisorEnvironment = instance.environment;
  }
  const prepare =
    mode === 'serve' ? () => serveProblem(resolveBuildDirectory(environment)) : undefined;
  const preparation = prepare === undefined ? {} : { prepare };
  const found = (worktree.read ?? readGitDirectories)(worktree.directory ?? process.cwd());
  if (found === undefined)
    return supervise({ command, environment: supervisorEnvironment, ...preparation });
  const identity = supervisorLeaseIdentity(supervisorEnvironment, showcase, found.topLevel);
  const lease = await acquireOwnedProcessLease(
    join(found.topLevel, 'tmp', `interborough-supervisor-${identity}.lock`),
    found.topLevel,
    `Interborough ${mode} supervisor`,
  );
  let safeToRelease = true;
  try {
    return await supervise({
      command,
      environment: supervisorEnvironment,
      ...preparation,
      owned: lease,
    });
  } catch (error) {
    if (error instanceof OwnedProcessGroupUnverifiedError) safeToRelease = false;
    throw error;
  } finally {
    if (safeToRelease) await lease.release();
  }
}

if (import.meta.main) {
  // `exitCode`, not `process.exit`: Bun truncates piped standard error when the process exits
  // while it still has output to flush.
  process.exitCode = await runSupervisor(process.argv.slice(2));
}
