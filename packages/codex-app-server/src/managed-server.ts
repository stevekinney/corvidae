import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { parse, stringify } from 'smol-toml';

import { CodexAppServerClient, type CodexAppServerOptions } from './client.ts';
import {
  credentialArguments,
  credentialVariable,
  readToken,
  type CodexCredential,
} from './credential.ts';
import { defaultChildEnvironment } from './environment-configuration.ts';
import { CodexStartError } from './errors.ts';
import type { ThreadLoadedListResponse } from './protocol/v2/ThreadLoadedListResponse.ts';
import type { ThreadReadResponse } from './protocol/v2/ThreadReadResponse.ts';
import { PINNED_CODEX_VERSION } from './version.ts';

const execute = promisify(execFile);
const CONFIG_MARKER = '# Managed by Interborough for its local Codex App Server.\n';

export interface ManagedCodexServerOptions {
  readonly executable: string;
  readonly codexHome: string;
  readonly credential: CodexCredential;
  readonly client: Pick<CodexAppServerOptions, 'approvals' | 'clientInfo' | 'onDiagnostic'>;
}

async function readPrivateFile(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function writePrivateFile(file: string, content: string): Promise<void> {
  const staging = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(staging, content, { mode: 0o600, flag: 'wx' });
    await rename(staging, file);
  } finally {
    await rm(staging, { force: true });
  }
}

/** The last work queued on each Codex home, by its real path. */
const queues = new Map<string, Promise<unknown>>();

/** Runs `work` after everything already queued on `home`, so one change to it runs at a time. */
function inQueue<Result>(home: string, work: () => Promise<Result>): Promise<Result> {
  const run = (queues.get(home) ?? Promise.resolve()).then(work);
  queues.set(
    home,
    run.catch(() => undefined),
  );
  return run;
}

/** Present from before a `projects` table is removed until the daemon has restarted without it. */
const restartOwedPath = (home: string) => join(home, 'interborough-daemon-restart-owed');

/**
 * Removes the `projects` table from a managed `config.toml`: one with Interborough's marker, or
 * one holding nothing else. The owed restart is recorded first, so it survives this process.
 */
async function removeProjects(home: string): Promise<void> {
  const configPath = join(home, 'config.toml');
  const content = await readPrivateFile(configPath);
  if (content === undefined) return;
  const marked = content.startsWith(CONFIG_MARKER);
  let configured: Record<string, unknown>;
  try {
    configured = parse(content);
  } catch (error) {
    // Another owner's file is theirs to mend; a marked one that cannot be read stops here.
    if (!marked) return;
    throw new CodexStartError('The Codex daemon home config file cannot be read.', {
      cause: error,
    });
  }
  const { projects, ...rest } = configured;
  if (projects === undefined || (!marked && Object.keys(rest).length > 0)) return;
  await writePrivateFile(restartOwedPath(home), '');
  await writePrivateFile(configPath, `${CONFIG_MARKER}${stringify(rest)}\n`);
}

/**
 * Removes stored project trust from a Codex home this host manages, for a caller about to run its
 * own process there. The next managed connection restarts the daemon before it is used.
 */
export async function removeManagedCodexProjects(codexHome: string): Promise<void> {
  let home: string;
  try {
    home = await realpath(codexHome);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  await inQueue(home, () => removeProjects(home));
}

function socketFrom(value: unknown, home: string): string {
  if (typeof value === 'object' && value !== null && 'socketPath' in value) {
    const { socketPath } = value;
    const version = 'appServerVersion' in value ? value.appServerVersion : undefined;
    if (typeof socketPath === 'string' && isAbsolute(socketPath)) {
      const suffix = relative(home, socketPath);
      if (
        suffix !== '' &&
        !isAbsolute(suffix) &&
        suffix !== '..' &&
        !suffix.startsWith(`..${sep}`)
      ) {
        if (version === PINNED_CODEX_VERSION) return socketPath;
      }
    }
  }
  throw new CodexStartError('The pinned Codex daemon did not report a socket in this home.');
}

/**
 * What the server says its loaded threads are doing: `running` if any turn is at work, `waiting`
 * if every unfinished turn waits for a person, `idle` otherwise. Only the server knows: this
 * process may have restarted since a turn began.
 */
async function threadActivity(
  unixSocket: string,
  home: string,
): Promise<'idle' | 'waiting' | 'running'> {
  // A reader is sent no approvals. Should one arrive, it stays unanswered for its owner.
  const unanswered = () => new Promise<never>(() => undefined);
  const reader = await CodexAppServerClient.start({
    unixSocket,
    codexHome: home,
    approvals: { commandExecution: unanswered, fileChange: unanswered },
  });
  try {
    let activity: 'idle' | 'waiting' = 'idle';
    let cursor: string | null = null;
    do {
      const page: ThreadLoadedListResponse = await reader.request('thread/loaded/list', { cursor });
      for (const threadId of page.data) {
        const { thread }: ThreadReadResponse = await reader.request('thread/read', { threadId });
        if (thread.status.type !== 'active') continue;
        if (thread.status.activeFlags.length === 0) return 'running';
        activity = 'waiting';
      }
      cursor = page.nextCursor;
    } while (cursor !== null);
    return activity;
  } finally {
    await reader.close();
  }
}

/**
 * Uses Codex's pid-backed daemon. Its native thread outlives a client closing or a host restart.
 * Connections to one home run one at a time; the caller only rotates credentials when its turns
 * settle. A stored `projects` table is removed first, and the daemon then restarted before any
 * thread starts or resumes. That restart waits for an unfinished turn: a `reattach` connects and
 * any other mode throws. It does not wait for a turn that only awaits a person when the credential
 * has changed, because no connection can rejoin that turn.
 */
export async function connectManagedCodex(
  options: ManagedCodexServerOptions,
  mode: 'start' | 'reuse' | 'reattach' = 'start',
): Promise<CodexAppServerClient> {
  // Read the caller's options before anything waits.
  const given = { ...options };
  if (mode !== 'reattach') await mkdir(given.codexHome, { recursive: true, mode: 0o700 });
  const home = await realpath(given.codexHome);
  return inQueue(home, () => connectInQueue(given, mode, home));
}

async function connectInQueue(
  options: ManagedCodexServerOptions,
  mode: 'start' | 'reuse' | 'reattach',
  home: string,
): Promise<CodexAppServerClient> {
  const { executable, credential, client } = options;
  const token = await readToken(credential);
  const environment = {
    ...defaultChildEnvironment(),
    CODEX_HOME: home,
    [credentialVariable(credential)]: token,
  };
  async function daemonAction(action: 'start' | 'restart' | 'version'): Promise<unknown> {
    try {
      const { stdout } = await execute(executable, ['app-server', 'daemon', action], {
        env: environment,
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      });
      return JSON.parse(
        stdout.split('\n').find((line) => line.trimStart().startsWith('{')) ?? 'null',
      ) as unknown;
    } catch {
      // Native diagnostics include process configuration. Keep that output private.
      throw new CodexStartError(
        `The pinned Codex daemon could not ${action === 'version' ? 'report its status' : action}.`,
      );
    }
  }

  let action: 'start' | 'restart' | 'version' = 'version';
  const bindingPath = join(home, 'interborough-daemon-binding');
  const digest = createHash('sha256')
    .update(credential.kind)
    .update('\0')
    .update(token)
    .digest('hex');
  const binding = `${credential.kind}:${digest}`;
  const previous = await readPrivateFile(bindingPath);
  if (mode !== 'start' && previous !== binding) {
    throw new CodexStartError(
      'The Codex credential changed while it was working. Wait for the active turn to finish.',
    );
  }
  await removeProjects(home);
  if (mode === 'start') {
    const configPath = join(home, 'config.toml');
    const currentConfig = (await readPrivateFile(configPath)) ?? '';
    const configured = parse(currentConfig);
    if (
      !currentConfig.startsWith(CONFIG_MARKER) &&
      Object.keys(configured).some((key) => key !== 'projects')
    ) {
      throw new CodexStartError(
        'The Codex daemon home already has a config file that Interborough does not manage.',
      );
    }
    const daemonSettings = join(home, 'app-server-daemon');
    await mkdir(daemonSettings, { recursive: true, mode: 0o700 });
    await writePrivateFile(
      join(daemonSettings, 'settings.json'),
      JSON.stringify({
        remoteControlEnabled: false,
        shutdownGraceSeconds: 0,
        updater: { autoUpdateEnabled: false, updateIntervalMinutes: 120 },
      }),
    );
    const providerConfig = credentialArguments(credential).filter((arg) => arg !== '-c');
    await writePrivateFile(
      configPath,
      [
        CONFIG_MARKER.trimEnd(),
        'approval_policy = "on-request"',
        'analytics.enabled = false',
        ...providerConfig,
        'shell_environment_policy.exclude = ["ACCESS_TOKEN", "OPENAI_API_KEY"]',
        '',
      ].join('\n'),
    );
    action = previous === undefined || previous === binding ? 'start' : 'restart';
  }
  let unixSocket: string | undefined;
  if ((await readPrivateFile(restartOwedPath(home))) !== undefined) {
    // `start` leaves a running server alone, and gives the socket to ask what it is doing.
    const running = socketFrom(await daemonAction('start'), home);
    const activity = await threadActivity(running, home);
    // A `reattach` needs the saved credential, so none can rejoin after the credential changes.
    if (activity === 'idle' || (activity === 'waiting' && action === 'restart')) {
      unixSocket = socketFrom(await daemonAction('restart'), home);
      await rm(restartOwedPath(home));
    } else if (mode !== 'reattach') {
      const wait =
        activity === 'running'
          ? 'Wait for the running turn to finish.'
          : 'An earlier turn is waiting for an approval. Answer it in its chat. If you can’t, sign out of ChatGPT or save a different OpenAI API key.';
      throw new CodexStartError(`Codex has to restart before it can continue. ${wait}`);
    }
  }
  unixSocket ??= socketFrom(await daemonAction(action), home);
  if (mode === 'start') await writePrivateFile(bindingPath, binding);
  return CodexAppServerClient.start({
    ...client,
    unixSocket,
    codexHome: home,
    credential: { kind: credential.kind, token: () => token },
  });
}

/** Stops the daemon in the supplied private Codex home without reading or supplying a credential. */
export async function stopManagedCodex(
  executable: string,
  codexHome: string,
  kind: CodexCredential['kind'],
): Promise<void> {
  const bindingPath = join(codexHome, 'interborough-daemon-binding');
  const binding = await readPrivateFile(bindingPath);
  if (binding?.startsWith(`${kind}:`) !== true) return;
  const home = await realpath(codexHome);
  try {
    await execute(executable, ['app-server', 'daemon', 'stop'], {
      env: { ...defaultChildEnvironment(), CODEX_HOME: home },
      timeout: 30_000,
      // A command that ignores the end signal would outlive the limit, and its caller would wait on.
      killSignal: 'SIGKILL',
      maxBuffer: 1024 * 1024,
    });
  } catch {
    throw new CodexStartError('The pinned Codex daemon could not stop.');
  }
  await rm(bindingPath, { force: true });
}
