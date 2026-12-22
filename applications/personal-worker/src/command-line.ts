/**
 * The command: what `corvidae-worker` does with its arguments, over an injected environment, output
 * and transport. `main.ts` supplies the process's own.
 */
import { join } from 'node:path';

import manifest from '../package.json' with { type: 'json' };
import { parseArguments, type ParsedArguments } from './arguments.ts';
import type { WorkerTransport } from './controller-client.ts';
import type { CredentialInput, StartDeadline } from './credential-input.ts';
import { CommandFailure, errorCode, exitCodes } from './failure.ts';
import {
  findDefaultHome,
  initialize,
  instanceGuardFileName,
  readInstallation,
  selectHome,
  type HomeEnvironment,
  type HomeSelection,
  type InitializeOptions,
  type Installation,
} from './installation.ts';
import { acquireGuard, inspectGuard, type GuardOptions } from './instance-guard.ts';
import type { PairingPorts } from './pairing-commands.ts';

/**
 * A command added to the foundation, such as login, connection setup, foreground start or
 * diagnostics. It runs against an existing installation and takes no arguments beyond `--home`.
 *
 * @internal No shipped command uses it yet; the tests do.
 */
export type CommandExtension = {
  readonly name: string;
  readonly summary: string;
  /** A command that changes the installation holds its instance guard while it runs. */
  readonly access: 'read' | 'mutate';
  readonly run: (context: {
    readonly installation: Installation;
    readonly transport: WorkerTransport;
    readonly writeOutput: (text: string) => void;
  }) => Promise<number>;
};

export type CommandLineDependencies = {
  readonly environment: HomeEnvironment;
  readonly currentDirectory: string;
  readonly userHomeDirectory: () => string;
  readonly transport: WorkerTransport;
  readonly writeOutput: (text: string) => void;
  readonly writeError: (text: string) => void;
  /** Where the one-use code and the confirmation come from. */
  readonly input: CredentialInput;
  readonly startDeadline: StartDeadline;
  /** Stands in for the durable storage, the credential maker and the clock. For tests. */
  readonly pairing?: Pick<PairingPorts, 'openStorage' | 'createCredential' | 'now'>;
  readonly extensions?: readonly CommandExtension[];
  readonly guard?: GuardOptions & InitializeOptions;
};

/**
 * `status --json`. `version` is the format of this object.
 *
 * @internal Exported so tests take the shape from here.
 */
export type StatusReport = {
  readonly version: 1;
  readonly installationId: string;
  readonly state: 'stopped' | 'running' | 'stale';
  readonly pid?: number;
};

const builtInCommands = [
  { name: 'help', summary: 'Show this help.' },
  { name: 'version', summary: 'Show the version.' },
  { name: 'init', summary: 'Create the installation, or report the one already there.' },
  { name: 'status', summary: 'Report the installation and whether its Worker is running.' },
  { name: 'pair', summary: 'Pair with a controller, using a one-use code.' },
  { name: 'pairing status', summary: 'Report the pairing, without contacting the controller.' },
  { name: 'unpair', summary: 'Remove the pairing and its local credentials.' },
] as const;

function helpText(extensions: readonly CommandExtension[]): string {
  const commands = [...builtInCommands, ...extensions]
    .map(({ name, summary }) => `  ${name.padEnd(16)}${summary}`)
    .join('\n');
  return `Usage: corvidae-worker <command> [flags]

Commands:
${commands}

Flags:
  --home <path>      Installation home. Otherwise CORVIDAE_WORKER_HOME, otherwise the one
                     installation under ~/.corvidae/worker.
  --json             Print JSON (status, pairing status, unpair).
  --origin <origin>  The controller's exact origin (pair).
  --scope <id>       The scope to pair into (pair).
  --code-stdin       Read the one-use code from standard input (pair, unpair).
  --code-fd <n>      Read the one-use code from inherited descriptor n (pair, unpair).
  --yes              Approve the printed pairing without asking (pair).
  --timeout <secs>   How long to wait for the code or confirmation, default 120 (pair, unpair).
  --forget-unrevoked Pair elsewhere though the last controller never confirmed revocation, and may
                     still accept this installation (pair).
  -h, --help        Show this help.
  --version          Show the version.

A code is never taken as an argument. Without --code-stdin or --code-fd it is asked for at the
terminal, without echo.

Exit codes: 0 ok, 1 not installed, 2 stale instance guard, 3 refused or failed, 4 removed locally
but revocation not confirmed, 64 usage error.
`;
}

function notInstalled(where: string): CommandFailure {
  return new CommandFailure(
    `No installation at ${where}. This Worker is not installed or enrolled. Run corvidae-worker init.`,
    exitCodes.notInstalled,
  );
}

/** The chosen home and its installation, without writing anything. */
function installedAt(selection: HomeSelection): { home: string; installation: Installation } {
  const home = selection.kind === 'explicit' ? selection.path : findDefaultHome(selection.root);
  if (selection.kind === 'default' && home === undefined) throw notInstalled(selection.root);
  const installation = readInstallation(home!);
  if (installation === undefined) throw notInstalled(home!);
  return { home: home!, installation };
}

async function reportStatus(
  selection: HomeSelection,
  json: boolean,
  dependencies: CommandLineDependencies,
): Promise<number> {
  const { home, installation } = installedAt(selection);
  const guard = await inspectGuard(join(home, instanceGuardFileName), dependencies.guard);
  if (json) {
    const report: StatusReport = {
      version: 1,
      installationId: installation.installationId,
      state: guard.state,
      ...(guard.state === 'stopped' ? {} : { pid: guard.pid }),
    };
    dependencies.writeOutput(`${JSON.stringify(report)}\n`);
  } else {
    const worker =
      guard.state === 'stopped'
        ? 'stopped'
        : guard.state === 'running'
          ? `running (process ${guard.pid})`
          : `stale (process ${guard.pid} is gone)`;
    dependencies.writeOutput(
      `Installation: ${installation.installationId}\nHome: ${installation.home}\nWorker: ${worker}\nEnrollment: run corvidae-worker pairing status\n`,
    );
  }
  return guard.state === 'stale' ? exitCodes.stale : exitCodes.ok;
}

/** `pair` and `unpair` hold the instance guard, like any command that changes the installation. */
async function runPairing(
  command: 'pair' | 'pairing status' | 'unpair',
  parsed: ParsedArguments,
  selection: HomeSelection,
  dependencies: CommandLineDependencies,
): Promise<number> {
  const { home } = installedAt(selection);
  // Loaded only when needed, so `help` and `version` load none of it.
  const { pair, reportPairing, unpair } = await import('./pairing-commands.ts');
  const ports: PairingPorts = {
    transport: dependencies.transport,
    input: dependencies.input,
    startDeadline: dependencies.startDeadline,
    writeOutput: dependencies.writeOutput,
    writeError: dependencies.writeError,
    ...dependencies.pairing,
  };
  if (command === 'pairing status') return reportPairing(home, parsed, ports);
  const guard = await acquireGuard(join(home, instanceGuardFileName), dependencies.guard);
  try {
    return await (command === 'pair' ? pair : unpair)(home, parsed, ports);
  } finally {
    ports.input.end();
    await guard.release();
  }
}

async function runExtension(
  extension: CommandExtension,
  selection: HomeSelection,
  dependencies: CommandLineDependencies,
): Promise<number> {
  const { home, installation } = installedAt(selection);
  const guard =
    extension.access === 'mutate'
      ? await acquireGuard(join(home, instanceGuardFileName), dependencies.guard)
      : undefined;
  try {
    return await extension.run({
      installation,
      transport: dependencies.transport,
      writeOutput: dependencies.writeOutput,
    });
  } finally {
    await guard?.release();
  }
}

async function dispatch(
  argumentList: readonly string[],
  dependencies: CommandLineDependencies,
): Promise<number> {
  const extensions = dependencies.extensions ?? [];
  const parsed = parseArguments(
    argumentList,
    new Set([...builtInCommands, ...extensions].map(({ name }) => name)),
  );
  if (parsed.help || parsed.command === 'help') {
    dependencies.writeOutput(helpText(extensions));
    return exitCodes.ok;
  }
  if (parsed.version || parsed.command === 'version') {
    dependencies.writeOutput(`corvidae-worker ${manifest.version}\n`);
    return exitCodes.ok;
  }
  const selection = selectHome(
    parsed.home,
    dependencies.environment,
    dependencies.currentDirectory,
    dependencies.userHomeDirectory,
  );
  if (parsed.command === 'init') {
    const { installation, created } = await initialize(selection, dependencies.guard);
    dependencies.writeOutput(
      `${created ? 'Initialized' : 'Already initialized'} installation ${installation.installationId}\nHome: ${installation.home}\n`,
    );
    return exitCodes.ok;
  }
  if (parsed.command === 'status') return reportStatus(selection, parsed.json, dependencies);
  if (
    parsed.command === 'pair' ||
    parsed.command === 'pairing status' ||
    parsed.command === 'unpair'
  )
    return runPairing(parsed.command, parsed, selection, dependencies);
  const extension = extensions.find(({ name }) => name === parsed.command)!;
  return runExtension(extension, selection, dependencies);
}

/**
 * Runs the command and returns its exit code. Only `pair` and `unpair` prompt or read standard
 * input.
 */
export async function runCommandLine(
  argumentList: readonly string[],
  dependencies: CommandLineDependencies,
): Promise<number> {
  try {
    return await dispatch(argumentList, dependencies);
  } catch (error) {
    if (error instanceof CommandFailure) {
      dependencies.writeError(`corvidae-worker: ${error.message}\n`);
      return error.exitCode;
    }
    // Never exit 1 here: that means "not installed". The message may quote data, so only the
    // error's code is shown.
    dependencies.writeError(
      `corvidae-worker: unexpected failure (${errorCode(error) ?? 'no error code'}).\n`,
    );
    return exitCodes.failure;
  }
}
