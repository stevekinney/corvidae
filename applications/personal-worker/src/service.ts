/**
 * `service`: one launchd agent for one home, which runs `run` unchanged. A file under
 * `LaunchAgents` is touched only while it equals the copy the installation kept of what it wrote,
 * and nothing here signals a process: only `launchctl` does, by label.
 *
 * Every write leaves a state the next command finishes. The one that matters: the file under
 * `LaunchAgents` is removed before the copy is replaced, so it is never a file the copy does not
 * equal.
 */
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import type { ParsedArguments } from './arguments.ts';
import { readKey } from './connection-commands.ts';
import { openConnectionHome } from './connection-home.ts';
import type { ProviderName } from './connection-records.ts';
import { ConnectionRefusal } from './connection-refusal.ts';
import { heldState, requirePermitted, type ConnectionPorts } from './connection-session.ts';
import type { CredentialInput, StartDeadline } from './credential-input.ts';
import { CommandFailure, errorCode, exitCodes } from './failure.ts';
import { instanceGuardFileName, type Installation } from './installation.ts';
import { acquireGuard, inspectGuard, type GuardOptions } from './instance-guard.ts';
import { agentFileText, agentLabel, agentPaths, launchctlCalls } from './launch-agent.ts';
import { pairingStates, readEnrollment, type PairingPorts } from './pairing-commands.ts';
import { readPrivateFile, replacePrivateFile } from './private-file.ts';
import { workerSettings, type WorkerSettings } from './run.ts';

/** The service manager and what the agent's file takes from this process. Injected. */
export type ServiceManager = {
  readonly platform: NodeJS.Platform;
  readonly userId: number;
  /** The home folder launchd reads agents from, whatever `HOME` says. */
  readonly accountHomeDirectory: () => string;
  /** The file Bun is running. */
  readonly program: string;
  /** The `bun` on `PATH`, by a path an upgrade keeps. */
  readonly findBun: () => string | null;
  /** Runs `launchctl` with these arguments and returns its exit code. */
  readonly launchctl: (argumentList: readonly string[]) => Promise<number>;
  readonly wait: (milliseconds: number) => Promise<void>;
  /** Runs after each write. For tests, which end the command there. */
  readonly afterWrite?: (() => void) | undefined;
};

export type ServiceCommandName =
  'service install' | 'service status' | 'service stop' | 'service restart' | 'service remove';

export type ServiceContext = {
  readonly command: ServiceCommandName;
  readonly parsed: ParsedArguments;
  readonly manager: ServiceManager;
  /** The installation, looked for only once the platform is known to have a service manager. */
  readonly installed: () => { readonly home: string; readonly installation: Installation };
  readonly userHomeDirectory: () => string;
  readonly input: CredentialInput;
  readonly startDeadline: StartDeadline;
  readonly connections: ConnectionPorts;
  readonly pairing: PairingPorts;
  readonly guard: GuardOptions | undefined;
  readonly writeOutput: (text: string) => unknown;
};

/** What `launchctl print` exits with when nothing is loaded under a label. */
const notLoaded = 113;

/** How often, and how many times, an unloading agent is looked at: a minute, past `ExitTimeOut`. */
const pollMilliseconds = 250;
const polls = 240;

type Agent = {
  readonly context: ServiceContext;
  readonly home: string;
  readonly installation: Installation;
  readonly label: string;
  readonly paths: ReturnType<typeof agentPaths>;
  readonly calls: ReturnType<typeof launchctlCalls>;
};

function refuse(message: string): CommandFailure {
  return new CommandFailure(message);
}

function wrote(agent: Agent): void {
  agent.context.manager.afterWrite?.();
}

function entryAt(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    throw refuse(`${path} cannot be read (${errorCode(error) ?? 'unknown error'}).`);
  }
}

/** The text of a regular file of this person's, or nothing when it is not one. */
function textAt(path: string): string | undefined {
  if (entryAt(path)?.isFile() !== true) return undefined;
  try {
    return readPrivateFile(path);
  } catch {
    return undefined;
  }
}

/** The one rule: the file under `LaunchAgents` is this installation's while it equals the copy. */
function ownership(agent: Agent): 'absent' | 'owned' | 'foreign' {
  if (entryAt(agent.paths.file) === undefined) return 'absent';
  const text = textAt(agent.paths.file);
  return text !== undefined && text === textAt(agent.paths.copy) ? 'owned' : 'foreign';
}

/**
 * A link where the service folder belongs leads into another home, whose copy and key this home
 * would then read, replace and delete.
 */
function requireOwnFolder(agent: Agent): void {
  const { service } = agent.paths;
  if (entryAt(service)?.isDirectory() === false)
    throw refuse(
      `${service} is not a directory, so nothing was touched. Move it aside and run the command again.`,
    );
}

/** What every command that changes something asks first, and again before each thing it changes. */
function requireOwned(agent: Agent): 'absent' | 'owned' {
  requireOwnFolder(agent);
  const found = ownership(agent);
  if (found === 'foreign')
    throw refuse(
      `${agent.paths.file} is not the file this installation wrote, so nothing was touched. Move it aside and run the command again.`,
    );
  return found;
}

async function isLoaded(agent: Agent): Promise<boolean> {
  const code = await agent.context.manager.launchctl(agent.calls.print);
  if (code === 0) return true;
  if (code === notLoaded) return false;
  throw refuse(`launchctl print exited ${code}.`);
}

async function guardState(agent: Agent) {
  return inspectGuard(join(agent.home, instanceGuardFileName), agent.context.guard);
}

async function bootstrap(agent: Agent): Promise<void> {
  // Looked at again: a drain can take most of a minute, and this loads whatever is there.
  requireOwned(agent);
  const code = await agent.context.manager.launchctl(agent.calls.bootstrap);
  if (code !== 0)
    throw refuse(
      `launchctl bootstrap exited ${code}. The file is at ${agent.paths.file}; service restart tries again.`,
    );
  wrote(agent);
}

/**
 * Unloads the agent and waits until it is gone, which is after it has drained. Its exit code decides
 * nothing: an agent that is still stopping answers with one that is not zero.
 */
async function unload(agent: Agent): Promise<void> {
  const { manager } = agent.context;
  const code = await manager.launchctl(agent.calls.bootout);
  wrote(agent);
  for (let poll = 0; await isLoaded(agent); poll += 1) {
    if (poll === polls)
      throw refuse(
        `${agent.label} is still loaded; launchctl bootout exited ${code}. Run the command again.`,
      );
    await manager.wait(pollMilliseconds);
  }
}

/** The process still holding the home after the agent's own has had time to leave. */
async function holderAfterUnload(agent: Agent): Promise<number | undefined> {
  for (let poll = 0; ; poll += 1) {
    const guard = await guardState(agent);
    if (guard.state !== 'running') return undefined;
    if (poll === polls) return guard.pid;
    // Nothing here tells the agent's own last moments from a foreground Worker, so it is said.
    if (poll === 0)
      agent.context.writeOutput(
        `Waiting for process ${guard.pid} to let go of the home. If it is a foreground Worker, stop it.\n`,
      );
    await agent.context.manager.wait(pollMilliseconds);
  }
}

const heldMessage = (processIdentifier: number) =>
  `The home is held by process ${processIdentifier}. Stop that Worker or command first.`;

/** Unloads for a new start, and loads the old file again if another process has the home. */
async function unloadForStart(agent: Agent): Promise<void> {
  await unload(agent);
  const holder = await holderAfterUnload(agent);
  if (holder === undefined) return;
  if (ownership(agent) === 'owned') await bootstrap(agent);
  throw refuse(heldMessage(holder));
}

/** One command at a time writes to one home's service. */
async function alone<Value>(agent: Agent, work: () => Promise<Value>): Promise<Value> {
  const lock = await acquireGuard(agent.paths.lock, agent.context.guard);
  try {
    return await work();
  } finally {
    await lock.release();
  }
}

/** The installed command that runs this program, or a refusal when this is not an installed one. */
function installedExecutable(program: string): string {
  const refusal = refuse(
    'service install needs an installed candidate, not the source: build one with package:candidate, install it and run its corvidae-worker.',
  );
  let real: string;
  try {
    real = realpathSync.native(program);
  } catch {
    throw refusal;
  }
  const distribution = dirname(real);
  const executable = join(dirname(distribution), 'bin', 'corvidae-worker');
  if (basename(real) !== 'corvidae-worker.js' || basename(distribution) !== 'dist') throw refusal;
  if (entryAt(executable)?.isFile() !== true) throw refusal;
  return executable;
}

function searchPath(manager: ServiceManager): string {
  const bun = manager.findBun();
  if (bun === null)
    throw refuse('No bun was found on PATH, so the service could not find one either.');
  const folder = dirname(resolve(bun));
  // A colon would split the folder into two entries.
  if (folder.includes(':')) throw refuse(`The folder of bun holds a colon: ${folder}`);
  return `${folder}:/usr/bin:/bin`;
}

/** Refuses a home that `run` would not start from. Reads, and writes nothing. */
async function requireReadyToRun(agent: Agent, provider: ProviderName): Promise<void> {
  const { pairing, connections } = agent.context;
  const record = await readEnrollment(agent.home, pairing);
  const state = record?.binding.state ?? 'unpaired';
  if (state !== 'active')
    throw refuse(`The service was not installed. Pairing: ${pairingStates[state]}.`);
  requirePermitted(connections, provider);
  const opened = await openConnectionHome({ installation: agent.installation, access: 'read' });
  if (opened === undefined) throw new ConnectionRefusal(provider, 'not_connected');
  try {
    const held = await heldState(opened, connections, provider);
    if (held === 'connected') return;
    if (held === 'newer_version')
      throw refuse(`A newer corvidae-worker wrote the ${provider} connection.`);
    throw new ConnectionRefusal(provider, held === 'unreadable' ? 'reauthorize_required' : held);
  } finally {
    opened.close();
  }
}

function settingsOf(context: ServiceContext): WorkerSettings {
  const { parsed, input } = context;
  if (parsed.model === undefined)
    throw new CommandFailure(
      'service install needs --model <model-id>. Run corvidae-worker --help.',
      exitCodes.usage,
    );
  // A dry run reads no key, so it needs no way to be given one.
  return workerSettings(parsed, parsed.dryRun ? { ...input, isTerminal: true } : input);
}

async function readEngineKey(context: ServiceContext, settings: WorkerSettings) {
  try {
    return await readKey(context, settings.keySource, settings.seconds, {
      name: 'engine key',
      prompt: 'Engine key: ',
      consequence: 'Nothing changed.',
    });
  } finally {
    context.input.end();
  }
}

function describeCall(argumentList: readonly string[]): string {
  return `  launchctl ${argumentList.join(' ')}`;
}

function dryRun(agent: Agent, text: string | undefined, calls: readonly string[]): number {
  const { writeOutput } = agent.context;
  writeOutput(
    [
      'Dry run: nothing is written and launchctl is not run.',
      `File: ${agent.paths.file}`,
      text ?? '(no file)\n',
      'Calls:',
      ...calls,
      '',
    ].join('\n'),
  );
  return exitCodes.ok;
}

/** The home's service folder, which only its owner can open. */
function makeServiceFolder(agent: Agent): void {
  const { service } = agent.paths;
  if (entryAt(service) !== undefined) return;
  mkdirSync(service, { mode: 0o700 });
  chmodSync(service, 0o700);
  wrote(agent);
}

function removeFile(agent: Agent, path: string): void {
  if (entryAt(path) === undefined) return;
  unlinkSync(path);
  wrote(agent);
}

/**
 * Puts the file under `LaunchAgents`, whole or not at all, and never over one that is there: it is
 * written beside the folder and linked into place.
 */
function publish(agent: Agent, text: string): void {
  const { agents, file, staged } = agent.paths;
  mkdirSync(agents, { recursive: true });
  // A killed command can leave this as a second name of the real file, so it is never truncated.
  removeFile(agent, staged);
  const descriptor = openSync(staged, 'wx', 0o600);
  try {
    writeFileSync(descriptor, text);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  wrote(agent);
  try {
    linkSync(staged, file);
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error;
    unlinkSync(staged);
    throw refuse(`${file} appeared while the service was being installed. It was left as it is.`);
  }
  wrote(agent);
  removeFile(agent, staged);
}

/**
 * Refuses before the agent is unloaded or anything written when the file could not be put in place:
 * it is staged in `Library` and linked into `LaunchAgents`.
 */
function requireWritable(agent: Agent): void {
  const { agents } = agent.paths;
  for (const folder of [dirname(agents), agents]) {
    if (entryAt(folder) === undefined) continue;
    try {
      accessSync(folder, constants.W_OK | constants.X_OK);
    } catch {
      throw refuse(
        `${folder} cannot be written, so nothing was changed. Give yourself write access to it (ls -ld shows who owns it), then run service install again.`,
      );
    }
  }
}

/** Closes a key file that was opened to others since it was written. */
function restrictKey(agent: Agent): void {
  const { engineKey } = agent.paths;
  const entry = entryAt(engineKey);
  if (entry?.isFile() !== true || (entry.mode & 0o777) === 0o600) return;
  chmodSync(engineKey, 0o600);
  wrote(agent);
}

/** The order is the copy, the key and then the file, after the old file has gone. */
function write(agent: Agent, text: string, engineKey: string | undefined): void {
  const { copy, engineKey: keyFile, errorLog } = agent.paths;
  makeServiceFolder(agent);
  requireOwned(agent);
  removeFile(agent, agent.paths.file);
  replacePrivateFile(copy, text, { staged: `${copy}.tmp`, durable: true });
  wrote(agent);
  if (engineKey === undefined) {
    removeFile(agent, `${keyFile}.tmp`);
    removeFile(agent, keyFile);
  } else {
    // Made with mode 0600, never opened to others first.
    replacePrivateFile(keyFile, `${engineKey}\n`, { staged: `${keyFile}.tmp`, durable: true });
    wrote(agent);
  }
  if (entryAt(errorLog) === undefined) {
    writeFileSync(errorLog, '', { flag: 'wx', mode: 0o600 });
    chmodSync(errorLog, 0o600);
    wrote(agent);
  }
  publish(agent, text);
}

async function install(agent: Agent, settings: WorkerSettings): Promise<number> {
  const { context, paths, calls, label } = agent;
  const { parsed, manager, writeOutput } = context;
  const { provider, model, engine } = settings;
  const executable = installedExecutable(manager.program);
  const path = searchPath(manager);
  await requireReadyToRun(agent, provider);
  const text = agentFileText({
    label,
    programArguments: [
      executable,
      'run',
      '--home',
      agent.home,
      '--provider',
      provider,
      '--model',
      model,
      ...(engine === undefined ? [] : ['--engine', engine, '--key-stdin']),
    ],
    path,
    standardInput: engine === undefined ? undefined : paths.engineKey,
    standardError: paths.errorLog,
  });
  requireOwned(agent);
  if (parsed.dryRun)
    return dryRun(agent, text, [
      `${describeCall(calls.bootout)}  (if it is loaded with other values)`,
      describeCall(calls.bootstrap),
    ]);
  // Read before the lock, so nothing is held while a person types.
  const engineKey = engine === undefined ? undefined : await readEngineKey(context, settings);

  return alone(agent, async () => {
    const found = requireOwned(agent);
    const loaded = await isLoaded(agent);
    const unchanged =
      found === 'owned' &&
      textAt(paths.file) === text &&
      textAt(paths.engineKey) === (engineKey === undefined ? undefined : `${engineKey}\n`);
    if (unchanged) restrictKey(agent);
    if (unchanged && loaded) {
      writeOutput(`Unchanged: ${label} is installed and loaded.\n`);
      return exitCodes.ok;
    }
    if (!loaded) {
      const guard = await guardState(agent);
      if (guard.state === 'running') throw refuse(heldMessage(guard.pid));
    }
    if (!unchanged) requireWritable(agent);
    writeOutput(
      engineKey === undefined
        ? `Your approval of ${provider} and ${model} now lasts until you run corvidae-worker service remove.\n`
        : `Your approval of ${provider} and ${model}, and the engine key, stored in ${paths.engineKey} for you alone, now last until you run corvidae-worker service remove.\n`,
    );
    if (loaded) await unloadForStart(agent);
    // A killed install can leave the second name of the file it linked into place.
    removeFile(agent, paths.staged);
    if (!unchanged) write(agent, text, engineKey);
    await bootstrap(agent);
    writeOutput(
      `Installed and loaded ${label}.\nFile: ${paths.file}\nError log: ${paths.errorLog}\n`,
    );
    return exitCodes.ok;
  });
}

async function status(agent: Agent): Promise<number> {
  const { paths, label } = agent;
  const found = ownership(agent);
  const loaded = await isLoaded(agent);
  const guard = await guardState(agent);
  const state =
    found === 'foreign'
      ? 'changed by someone else'
      : loaded
        ? 'loaded'
        : found === 'owned'
          ? 'installed, not loaded'
          : 'absent';
  const held =
    guard.state === 'running'
      ? `held by process ${guard.pid}`
      : guard.state === 'stale'
        ? `not held (process ${guard.pid} is gone)`
        : 'not held';
  agent.context.writeOutput(
    `Service: ${label}\nState: ${state}\nHome: ${held}\nFile: ${paths.file}\nError log: ${paths.errorLog}\n`,
  );
  return exitCodes.ok;
}

async function stop(agent: Agent): Promise<number> {
  const { context, calls, paths, label } = agent;
  requireOwned(agent);
  if (context.parsed.dryRun)
    return dryRun(agent, textAt(paths.file), [describeCall(calls.bootout)]);
  return alone(agent, async () => {
    const found = requireOwned(agent);
    const loaded = await isLoaded(agent);
    if (loaded) await unload(agent);
    context.writeOutput(
      found === 'owned'
        ? `Stopped ${label} until your next sign-in. To end it for good, run corvidae-worker service remove.\n`
        : loaded
          ? `Unloaded ${label}; its file was already gone, so it does not start again.\n`
          : 'No service is installed.\n',
    );
    return exitCodes.ok;
  });
}

async function restart(agent: Agent): Promise<number> {
  const { context, calls, paths, label } = agent;
  const present = () => {
    if (requireOwned(agent) === 'absent')
      throw refuse('No service is installed. Run corvidae-worker service install.');
  };
  present();
  if (context.parsed.dryRun)
    return dryRun(agent, textAt(paths.file), [
      `${describeCall(calls.bootout)}  (if it is loaded)`,
      describeCall(calls.bootstrap),
    ]);
  return alone(agent, async () => {
    present();
    if (await isLoaded(agent)) await unloadForStart(agent);
    else {
      const guard = await guardState(agent);
      if (guard.state === 'running') throw refuse(heldMessage(guard.pid));
    }
    await bootstrap(agent);
    context.writeOutput(`Restarted ${label}.\n`);
    return exitCodes.ok;
  });
}

async function remove(agent: Agent): Promise<number> {
  const { context, calls, paths, label } = agent;
  requireOwned(agent);
  if (context.parsed.dryRun)
    return dryRun(agent, textAt(paths.file), [describeCall(calls.bootout)]);
  return alone(agent, async () => {
    requireOwned(agent);
    if (await isLoaded(agent)) await unload(agent);
    removeFile(agent, paths.staged);
    requireOwned(agent);
    removeFile(agent, paths.file);
    // The key goes first of what the folder holds.
    removeFile(agent, `${paths.engineKey}.tmp`);
    removeFile(agent, paths.engineKey);
    if (entryAt(paths.service) !== undefined) {
      rmSync(paths.service, { recursive: true });
      wrote(agent);
    }
    context.writeOutput(
      `Removed ${label}. The pairing, the connections and the receipts are as they were.\n`,
    );
    return exitCodes.ok;
  });
}

/** Refuses a machine whose service manager this command does not drive, before it reads anything. */
function requireServiceManager(context: ServiceContext): string {
  const { manager, userHomeDirectory } = context;
  if (manager.platform !== 'darwin')
    throw new CommandFailure(
      'service works with launchd, on macOS. Here, run the Worker in the foreground: corvidae-worker run --provider <provider> --model <model-id> (reason: service_manager_unsupported)',
      exitCodes.ineligible,
    );
  const userHome = resolve(userHomeDirectory());
  if (userHome !== resolve(manager.accountHomeDirectory()))
    throw refuse(
      `HOME names ${userHome}, which is not this account's home folder, so launchd would not read an agent there.`,
    );
  return userHome;
}

export async function runServiceCommand(context: ServiceContext): Promise<number> {
  const userHome = requireServiceManager(context);
  const settings = context.command === 'service install' ? settingsOf(context) : undefined;
  const { installation } = context.installed();
  // The real path, so the same home named through a link is the same service.
  const { home } = installation;
  const label = agentLabel(installation.installationId);
  const paths = agentPaths(userHome, home, label);
  const calls = launchctlCalls({ userId: context.manager.userId, label, file: paths.file });
  const agent: Agent = { context, home, installation, label, paths, calls };
  switch (context.command) {
    case 'service install':
      return install(agent, settings!);
    case 'service status':
      return status(agent);
    case 'service stop':
      return stop(agent);
    case 'service restart':
      return restart(agent);
    case 'service remove':
      return remove(agent);
  }
}
