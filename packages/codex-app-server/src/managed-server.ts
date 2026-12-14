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
 * Uses Codex's pid-backed daemon. Its native thread outlives a client closing or a host restart.
 * The caller must serialize changes to the home and only rotate credentials when its turns settle.
 */
export async function connectManagedCodex(
  options: ManagedCodexServerOptions,
  mode: 'start' | 'reuse' | 'reattach' = 'start',
): Promise<CodexAppServerClient> {
  const { executable, credential, client } = options;
  if (mode !== 'reattach') await mkdir(options.codexHome, { recursive: true, mode: 0o700 });
  const home = await realpath(options.codexHome);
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
  if (mode === 'start') {
    const configPath = join(home, 'config.toml');
    const currentConfig = (await readPrivateFile(configPath)) ?? '';
    // Earlier Interborough versions let Codex write project trust into this home.
    // Carry it forward without inheriting arbitrary server or credential configuration.
    const configured = parse(currentConfig);
    if (
      !currentConfig.startsWith(CONFIG_MARKER) &&
      Object.keys(configured).some((key) => key !== 'projects')
    ) {
      throw new CodexStartError(
        'The Codex daemon home already has a config file that Interborough does not manage.',
      );
    }
    const projects = configured['projects'];
    const projectConfig = projects === undefined ? '' : stringify({ projects });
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
        projectConfig,
        '',
      ].join('\n'),
    );
    action = previous === undefined || previous === binding ? 'start' : 'restart';
  }
  const unixSocket = socketFrom(await daemonAction(action), home);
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
      maxBuffer: 1024 * 1024,
    });
  } catch {
    throw new CodexStartError('The pinned Codex daemon could not stop.');
  }
  await rm(bindingPath, { force: true });
}
