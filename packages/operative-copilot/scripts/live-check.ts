/**
 * The check no test can make: whether the real Copilot runtime, told not to fall back, ignores a
 * token it finds in an environment, and which `authType` it reports for a token the client passes.
 * Run it on a disposable machine, with no account:
 *
 * `bun run live-check <path to the installed @microsoft/copilot-sdk>`
 *
 * Every token here is made up and invalid. No session is created.
 *
 * @module live-check
 */

import { mkdir, mkdtemp, readdir, readFile, readlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

interface LiveClient {
  start(): Promise<void>;
  getAuthStatus(): Promise<unknown>;
  listModels(): Promise<unknown>;
  getStatus(): Promise<unknown>;
  forceStop(): Promise<void>;
}

function describe(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  return { message: error.message, code: Reflect.get(error, 'code') };
}

/** The command line and environment variable names of every process started under `marker`. */
async function childProcesses(marker: string): Promise<unknown[]> {
  const found: unknown[] = [];
  for (const identifier of await readdir('/proc').catch(() => [])) {
    if (!/^\d+$/.test(identifier) || identifier === String(process.pid)) continue;
    const environment = await readFile(`/proc/${identifier}/environ`, 'utf8').catch(() => '');
    if (!environment.includes(marker)) continue;
    const commandLine = await readFile(`/proc/${identifier}/cmdline`, 'utf8').catch(() => '');
    found.push({
      // The file the kernel started, so another installed runtime cannot answer unnoticed.
      executable: await readlink(`/proc/${identifier}/exe`).catch(() => 'unknown'),
      arguments: commandLine
        .split('\0')
        .filter((part) => part !== '')
        .slice(1),
      environment: environment
        .split('\0')
        .filter((entry) => entry !== '')
        .map((entry) => entry.slice(0, entry.indexOf('=')))
        .toSorted(),
    });
  }
  return found;
}

const boundMilliseconds = 90_000;
const tokenVariables = ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'] as const;
const clientToken = `gho_${'c'.repeat(36)}`;
const plantedToken = `gho_${'p'.repeat(36)}`;

async function bounded<Value>(label: string, work: Promise<Value>): Promise<Value> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} did not answer`)), boundMilliseconds);
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
}

function redact(value: unknown): string {
  return (value === undefined ? 'undefined' : JSON.stringify(value))
    .replaceAll(clientToken, '<client token>')
    .replaceAll(plantedToken, '<planted token>');
}

const planted = Object.fromEntries(tokenVariables.map((name) => [name, plantedToken]));

interface Case {
  readonly label: string;
  readonly inParent?: boolean;
  readonly inChild?: boolean;
  readonly token?: string;
  readonly useLoggedInUser: boolean;
}

const cases: readonly Case[] = [
  { label: 'nothing-planted', useLoggedInUser: false },
  { label: 'planted-in-parent', inParent: true, useLoggedInUser: false },
  { label: 'planted-in-child', inChild: true, useLoggedInUser: false },
  { label: 'control-planted-in-child-logged-in-user', inChild: true, useLoggedInUser: true },
  { label: 'client-token', token: clientToken, useLoggedInUser: false },
  {
    label: 'client-token-planted-in-child',
    token: clientToken,
    inChild: true,
    useLoggedInUser: false,
  },
  // Says whether auto-login alone writes the runtime's user cache.
  { label: 'logged-in-user-nothing-planted', useLoggedInUser: true },
];

/** Where the runtime writes what it looked up about a credential it holds. */
const userCache = 'home/.cache/copilot/copilot-user-cache.json';

const argument = process.argv[2];
if (argument === undefined) throw new Error('usage: live-check <installed SDK path>');
const entry = Bun.resolveSync(argument, process.cwd());
const module = (await import(entry)) as {
  readonly CopilotClient?: new (options: Record<string, unknown>) => LiveClient;
  readonly RuntimeConnection?: {
    forSpawnedStdio(options: Record<string, unknown>): Record<string, unknown>;
  };
};
const { CopilotClient, RuntimeConnection } = module;
if (CopilotClient === undefined || RuntimeConnection === undefined) {
  throw new Error('the installed SDK exports no CopilotClient and RuntimeConnection');
}
const manifest = (await Bun.file(join(argument, 'package.json')).json()) as {
  readonly version?: unknown;
  readonly copilotCliVersion?: unknown;
};
console.log('sdk', redact(manifest.version), 'runtime', redact(manifest.copilotCliVersion));
console.log('spawned-stdio connection', redact(RuntimeConnection.forSpawnedStdio({})));

const root = await mkdtemp(join(tmpdir(), 'copilot-live-check-'));
try {
  for (const each of process.argv[3] === 'reverse' ? cases.toReversed() : cases) {
    const state = join(root, each.label);
    const directories = {
      home: join(state, 'home'),
      work: join(state, 'work'),
      copilot: join(state, 'copilot'),
    };
    for (const directory of Object.values(directories)) {
      await mkdir(directory, { recursive: true });
    }
    for (const name of tokenVariables) delete process.env[name];
    if (each.inParent === true) {
      for (const [name, value] of Object.entries(planted)) process.env[name] = value;
    }
    const client = new CopilotClient({
      mode: 'empty',
      observability: { logLevel: 'debug' },
      runtime: {
        kind: 'spawned-stdio',
        env: { HOME: directories.home, ...(each.inChild === true ? planted : {}) },
        workingDirectory: directories.work,
        baseDirectory: directories.copilot,
      },
      github: {
        ...(each.token === undefined ? {} : { token: each.token }),
        useLoggedInUser: each.useLoggedInUser,
      },
    });
    console.log(`== ${each.label}`);
    try {
      await bounded('start', client.start());
      console.log('child processes', redact(await childProcesses(state)));
      console.log('runtime status', redact(await bounded('getStatus', client.getStatus())));
      console.log('status', redact(await bounded('getAuthStatus', client.getAuthStatus())));
      // Asking for models makes the runtime resolve a credential, if it holds one.
      await bounded('listModels', client.listModels()).then(
        (models) => console.log('models', redact(models)),
        (error: unknown) => console.log('models failed', redact(describe(error))),
      );
      console.log('status after listModels', redact(await client.getAuthStatus()));
    } catch (error) {
      console.log('failed', redact(describe(error)));
    } finally {
      console.log(
        'runtime stderr',
        redact(String(Reflect.get(client, 'stderrBuffer')).slice(-600)),
      );
      await client.forceStop();
      const cached = await readFile(join(state, userCache), 'utf8').catch(() => undefined);
      console.log(
        'user cache',
        cached === undefined ? 'absent' : `${cached.length} bytes ${redact(cached)}`,
      );
      console.log(
        'state files',
        redact(await readdir(state, { recursive: true }).then((files) => files.toSorted())),
      );
    }
  }
} finally {
  for (const name of tokenVariables) delete process.env[name];
  await rm(root, { recursive: true, force: true });
}
process.exit(0);
