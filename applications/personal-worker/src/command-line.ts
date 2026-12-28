/**
 * The command: what `corvidae-worker` does with its arguments, over an injected environment, output
 * and transport. `main.ts` supplies the process's own.
 */
import { join } from 'node:path';

import type { RuntimeTimers } from '@lostgradient/lifecycle';

import manifest from '../package.json' with { type: 'json' };
import { parseArguments, type ParsedArguments } from './arguments.ts';
import type { ConnectionCommandName } from './connection-commands.ts';
import type { ConnectionPorts } from './connection-session.ts';
import type { WorkerTransport } from './controller-client.ts';
import type { CredentialInput, StartDeadline } from './credential-input.ts';
import { requireVerifiedCertificates } from './environment-configuration.ts';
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
import type { SignalSource } from './run.ts';
import type { ServiceCommandName, ServiceManager } from './service.ts';

/**
 * A command added to the foundation. It runs against an existing installation and takes no arguments beyond `--home`.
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
  /**
   * May return a promise that resolves once the text is written and rejects when it cannot be, as
   * when the reader of a pipe has gone. A rejection nothing waits for must do no harm.
   */
  readonly writeOutput: (text: string) => unknown;
  readonly writeError: (text: string) => void;
  /** Where the one-use code and the confirmation come from. */
  readonly input: CredentialInput;
  readonly startDeadline: StartDeadline;
  /** The network, browser and host facts the connection commands use. */
  readonly connections: ConnectionPorts;
  /** The service manager `service` drives. Required, so nothing reaches the real one by default. */
  readonly service: ServiceManager;
  /** Stands in for the durable storage, the credential maker and the clock. For tests. */
  readonly pairing?: Pick<PairingPorts, 'openStorage' | 'createCredential' | 'now'>;
  /** Stands in for this process's signals and timers while `run` serves. For tests. */
  readonly foreground?: { readonly signalSource?: SignalSource; readonly timers?: RuntimeTimers };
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
  { name: 'doctor', summary: 'Diagnose this installation and say how to repair it.' },
  { name: 'pair', summary: 'Pair with a controller, using a one-use code.' },
  { name: 'pairing status', summary: 'Report the pairing, without contacting the controller.' },
  { name: 'unpair', summary: 'Remove the pairing and its local credentials.' },
  {
    name: 'connect',
    summary: 'Connect a model account: sign in with ChatGPT, or take an API key.',
  },
  { name: 'connections', summary: 'Report the model connections, without contacting a provider.' },
  { name: 'models', summary: 'List the models a connection offers.' },
  { name: 'refresh', summary: 'Renew the ChatGPT credential now.' },
  { name: 'disconnect', summary: 'Remove a model connection and its credential.' },
  { name: 'capability', summary: 'Print the capability summary, off until --share.' },
  { name: 'run', summary: 'Start the paired Worker here and serve one approved model.' },
  { name: 'service install', summary: 'Have macOS keep the Worker running for one model.' },
  { name: 'service status', summary: 'Report the service and whether the home is held.' },
  { name: 'service stop', summary: 'Stop the service until your next sign-in.' },
  { name: 'service restart', summary: 'Stop the service and start it again.' },
  { name: 'service remove', summary: 'Stop the service and delete what it installed.' },
] as const;

const connectionCommands: ReadonlySet<string> = new Set<ConnectionCommandName>([
  'connect',
  'connections',
  'models',
  'refresh',
  'disconnect',
  'capability',
]);

function helpText(extensions: readonly CommandExtension[]): string {
  const commands = [...builtInCommands, ...extensions]
    .map(({ name, summary }) => `  ${name.padEnd(17)}${summary}`)
    .join('\n');
  return `Usage: corvidae-worker <command> [flags]

Commands:
${commands}

Flags:
  --home <path>      Installation home. Otherwise CORVIDAE_WORKER_HOME, otherwise the one
                     installation under ~/.corvidae/worker.
  --json             Print JSON (status, doctor, pairing status, unpair, connections,
                     models, disconnect). capability always prints JSON.
  --check-controller Also ask the paired controller, once, whether the pairing still stands
                     (doctor).
  --provider <name>  chatgpt or openai (connect, models, refresh, disconnect, run,
                     service install).
  --key-stdin        Read the OpenAI API key (connect) or the engine key (run or service
                     install, with --engine) from standard input.
  --key-fd <n>       Read that key from inherited descriptor n (the same commands).
  --engine <address> Serve this engine, not the Interborough this Worker is paired with. Its
                     worker stream: wss://<host>/v1/tasks/<queue>/stream (run, service install).
  --model <id>       The one model the Worker may call. Naming it approves it until the
                     Worker stops (run), or until service remove (service install).
  --dry-run          Print the service's file and the launchctl calls, and do neither
                     (service install, stop, restart, remove).
  --share            Opt in to exporting the capability summary (capability).
  --withdraw         Turn the capability summary off (capability).
  --origin <origin>  The controller's exact origin (pair).
  --scope <id>       The scope to pair into (pair).
  --code-stdin       Read the one-use code from standard input (pair, unpair).
  --code-fd <n>      Read the one-use code from inherited descriptor n (pair, unpair).
  --yes              Approve the printed pairing without asking (pair).
  --timeout <secs>   How long to wait for the code, confirmation, key or browser sign-in,
                     default 120 (pair, unpair, connect, run --engine, service install
                     --engine).
  --forget-unrevoked Pair elsewhere though the last controller never confirmed revocation, and may
                     still accept this installation (pair).
  -h, --help        Show this help.
  --version          Show the version.

A code or a key is never taken as an argument. Without a --...-stdin or --...-fd flag it is
asked for at the terminal, without echo.

Exit codes: 0 ok, 1 not installed, 2 stale instance guard, 3 refused or failed (also a disconnect
whose report could not be written, and a Worker its controller stopped), 4 removed locally but revocation not confirmed, 5 not
connected, 6 connect again, 7 quota used up, 8 provider unavailable, 9 not permitted here,
64 usage error.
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

function pairingPorts(dependencies: CommandLineDependencies): PairingPorts {
  return {
    transport: dependencies.transport,
    input: dependencies.input,
    startDeadline: dependencies.startDeadline,
    writeOutput: dependencies.writeOutput,
    writeError: dependencies.writeError,
    ...dependencies.pairing,
  };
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
  const ports = pairingPorts(dependencies);
  if (command === 'pairing status') return reportPairing(home, parsed, ports);
  const guard = await acquireGuard(join(home, instanceGuardFileName), dependencies.guard);
  try {
    return await (command === 'pair' ? pair : unpair)(home, parsed, ports);
  } finally {
    ports.input.end();
    await guard.release();
  }
}

/** A connection command that writes holds the instance guard; one that only reads takes none. */
async function runConnection(
  command: ConnectionCommandName,
  parsed: ParsedArguments,
  selection: HomeSelection,
  dependencies: CommandLineDependencies,
): Promise<number> {
  const { home, installation } = installedAt(selection);
  // Loaded only when needed, so `help` and `version` load none of it.
  const { needsGuard, runConnectionCommand } = await import('./connection-commands.ts');
  const guard = needsGuard(parsed, installation)
    ? await acquireGuard(join(home, instanceGuardFileName), dependencies.guard)
    : undefined;
  try {
    return await runConnectionCommand(command, {
      installation,
      parsed,
      ports: dependencies.connections,
      input: dependencies.input,
      startDeadline: dependencies.startDeadline,
      writeOutput: dependencies.writeOutput,
    });
  } finally {
    dependencies.input.end();
    await guard?.release();
  }
}

/** `run` holds the instance guard until it has stopped. */
async function runForeground(
  parsed: ParsedArguments,
  selection: HomeSelection,
  dependencies: CommandLineDependencies,
): Promise<number> {
  // Loaded only when needed: it brings the engine's client and the provider's.
  const { listenForStops, startWorker, workerSettings } = await import('./run.ts');
  const settings = workerSettings(parsed, dependencies.input);
  const { home, installation } = installedAt(selection);
  requireVerifiedCertificates();
  const stops = listenForStops(dependencies.foreground?.signalSource ?? process);
  const guard = await acquireGuard(join(home, instanceGuardFileName), dependencies.guard);
  try {
    return await startWorker({
      home,
      installation,
      settings,
      stops,
      holder: guard.token,
      pairing: pairingPorts(dependencies),
      connections: dependencies.connections,
      ...(dependencies.foreground?.timers === undefined
        ? {}
        : { timers: dependencies.foreground.timers }),
    });
  } finally {
    dependencies.input.end();
    await guard.release();
  }
}

/** `service` takes its own lock, and never the instance guard, which the agent it loads takes. */
async function runService(
  command: ServiceCommandName,
  parsed: ParsedArguments,
  selection: HomeSelection,
  dependencies: CommandLineDependencies,
): Promise<number> {
  // Loaded only when needed: it brings what `run` checks its arguments with.
  const { runServiceCommand } = await import('./service.ts');
  return runServiceCommand({
    command,
    parsed,
    manager: dependencies.service,
    installed: () => installedAt(selection),
    userHomeDirectory: dependencies.userHomeDirectory,
    input: dependencies.input,
    startDeadline: dependencies.startDeadline,
    connections: dependencies.connections,
    pairing: pairingPorts(dependencies),
    guard: dependencies.guard,
    writeOutput: dependencies.writeOutput,
  });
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
  if (parsed.command === 'doctor') {
    const { runDoctor } = await import('./doctor.ts');
    return runDoctor(parsed, selection, dependencies);
  }
  if (
    parsed.command === 'pair' ||
    parsed.command === 'pairing status' ||
    parsed.command === 'unpair'
  )
    return runPairing(parsed.command, parsed, selection, dependencies);
  if (parsed.command !== undefined && connectionCommands.has(parsed.command))
    return runConnection(parsed.command as ConnectionCommandName, parsed, selection, dependencies);
  if (parsed.command === 'run') return runForeground(parsed, selection, dependencies);
  if (parsed.command?.startsWith('service ') === true)
    return runService(parsed.command as ServiceCommandName, parsed, selection, dependencies);
  const extension = extensions.find(({ name }) => name === parsed.command)!;
  return runExtension(extension, selection, dependencies);
}

/**
 * Runs the command and returns its exit code. Only `pair`, `unpair`, `connect`, `run` and
 * `service install` prompt or read standard input.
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

/**
 * Ends the process with a finished command's exit code once all it printed has been taken. It is
 * not left to end by itself: closing a WebSocket waits for the other end, which holds the process
 * for half a minute when the engine went silent.
 */
export async function endProcess(exitCode: number): Promise<never> {
  // Ended and not only written to: a write is called back before a slow reader has taken it.
  const taken = (stream: NodeJS.WriteStream) =>
    new Promise<void>((resolve) => void stream.end(() => resolve()));
  await Promise.all([taken(process.stdout), taken(process.stderr)]);
  process.exit(exitCode);
}
