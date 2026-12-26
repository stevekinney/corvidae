import type { WorkspaceIdentity } from '@lostgradient/backchannel';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { createHash } from 'node:crypto';
import { createHostMutationContext } from './host-mutation-context.ts';
import { initializeWorkspaceHome } from './workspace-home.test-support.ts';
/**
 * COR-1880: the host lists the plugins it loads, persists the owner's choices for them in
 * `configuration.json`, stores the secrets they declare, and creates the ones marked `generated`.
 * Every test starts the real host with fixture plugins on a scratch home and talks to it over its
 * own HTTP surface; the remote home, which needs a database and a bucket, is covered against the
 * manager and a real Bureau with a home that cannot write.
 */
import { createLocalSecretProvider, parseSecretReference } from '@lostgradient/bungalow';
import { createBureau, type BureauPluginEntry, type PluginListing } from '@lostgradient/bureau';
import {
  definePlugin,
  type PluginDescriptor,
  type PluginSecretDeclaration,
} from '@lostgradient/interborough-plugin';
import { createMemoryAuthority, type GovernedMemory } from '@lostgradient/memory';
import type { ProviderDefinition } from '@lostgradient/operative';
import { MemoryStorage } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

import type { HostEventArguments, HostEventPublisher } from './host-events.ts';
import { startHost, type Host } from './host.ts';
import { createHostMemory } from './memory.ts';
import { createPluginManager, type PluginAuditEntry } from './plugin-manager.ts';
import { workspacePlugins } from './plugins.ts';
import { fixtureSecretProvider } from './tool-source-memory-home.test-support.ts';

const directories: string[] = [];
const hosts: Host[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

const KEYED_SECRET = 'keyed-api-key';
const MINTED_SECRET = 'minted-signing-key';
const LATER_SECRET = 'later-signing-key';
/** A value no response, listing, or configuration may ever repeat. */
const SECRET_VALUE = 'sk-fixture-6f1d0c9e-never-echoed';

/** The fixture plugins: each exists to pin one behavior the host owns. */
function fixturePlugins(): readonly BureauPluginEntry[] {
  const entry = (descriptor: PluginDescriptor<z.ZodType>): BureauPluginEntry => ({
    descriptor,
    source: 'package',
    location: `@fixture/${descriptor.name}`,
  });
  return [
    entry(
      definePlugin({
        name: 'limited',
        version: '1.0.0',
        description: 'Takes a numeric limit.',
        configuration: z.object({ limit: z.number().default(3) }),
      }),
    ),
    entry(
      definePlugin({
        name: 'quiet',
        version: '1.0.0',
        description: 'Waits to be turned on.',
        enabled: false,
      }),
    ),
    entry(
      definePlugin({
        name: 'always',
        version: '1.0.0',
        description: 'Cannot be turned off.',
        required: true,
      }),
    ),
    entry(
      definePlugin({
        name: 'keyed',
        version: '1.0.0',
        description: 'Needs an API key.',
        secrets: [KEYED_SECRET],
        setup: () => ({
          embedders: [
            {
              name: 'tiny',
              model: 'tiny-model',
              dimensions: 4,
              embed: async (texts) => texts.map(() => [0, 0, 0, 1]),
            },
          ],
        }),
      }),
    ),
    entry(
      definePlugin({
        name: 'minted',
        version: '1.0.0',
        description: 'Gets a signing key from the host.',
        secrets: [{ key: MINTED_SECRET, generated: true }],
      }),
    ),
    entry(
      definePlugin({
        name: 'later',
        version: '1.0.0',
        description: 'Gets a signing key once it is turned on.',
        enabled: false,
        secrets: [{ key: LATER_SECRET, generated: true }],
      }),
    ),
  ];
}

/** A model provider that is never called: the host only needs it to be contributed. */
function providerNamed(name: string): ProviderDefinition {
  return {
    name,
    generate: () => async () => ({ content: '', toolCalls: [] }),
    stream: () => {
      throw new Error('The fixture provider does not stream.');
    },
  };
}

async function scratch(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'interborough-plugins-'));
  directories.push(directory);
  return directory;
}

/** The plugins a Bureau was given, without the built-in `bureau` plugin it lists first (COR-1890). */
async function ownPlugins(bureau: Pick<Host['bureau'], 'plugins'>) {
  const listed = await bureau.plugins.list();
  return listed.filter((listing) => listing.source !== 'built-in');
}

async function startAt(home: string, plugins = fixturePlugins()): Promise<Host> {
  const host = await startHost({ environment: { INTERBOROUGH_HOME: home }, port: 0, plugins });
  hosts.push(host);
  return host;
}

type Standing = {
  readonly descriptor: { readonly name: string };
  readonly status: string;
  readonly problems: readonly { readonly code: string }[];
  readonly enabled: boolean;
  readonly configuration: unknown;
  readonly configurationSchema: Record<string, unknown> | null;
  readonly running: { readonly enabled: boolean; readonly configuration: unknown };
  readonly restartRequired: boolean;
  readonly secrets: readonly {
    readonly key: string;
    readonly generated: boolean;
    readonly set: boolean;
    readonly location: string;
  }[];
};

async function standings(host: Host): Promise<Record<string, Standing>> {
  const response = await fetch(new URL('/host/plugins', host.url));
  expect(response.status).toBe(200);
  const body = (await response.json()) as { plugins: Standing[] };
  return Object.fromEntries(body.plugins.map((plugin) => [plugin.descriptor.name, plugin]));
}

async function put(host: Host, path: string, body: unknown, headers: Record<string, string> = {}) {
  const snapshot = await host.plugins.snapshot();
  return fetch(new URL(path, host.url), {
    method: 'PUT',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({
      ...(typeof body === 'object' && body !== null ? body : {}),
      operationId: crypto.randomUUID(),
      expectedRevision: snapshot.configurationRevision,
    }),
  });
}

function managerHome(options: { readonly outcome?: 'conflict' | 'unknown' } = {}) {
  let configuration: string | undefined;
  const writes: string[] = [];
  const committedConfigurations: string[] = [];
  const state = { secrets: new Map<string, string>() };
  const workspaceId = 'plugin-manager-fixture';
  return {
    writes,
    committedConfigurations,
    configurationText: () => configuration,
    bungalow: {
      mode: 'local' as const,
      workspaceId,
      configurationWriteCapability: 'writable' as const,
      secretProvider: fixtureSecretProvider(workspaceId, state, true),
      configurationLocation: '/home/configuration.json',
      readConfiguration: async () => ({
        text: configuration,
        revision: configuration === undefined ? null : Bun.hash(configuration).toString(),
      }),
      writeConfiguration: async (text: string, condition: { expectedRevision: string | null }) => {
        const revision = configuration === undefined ? null : Bun.hash(configuration).toString();
        if (condition.expectedRevision !== revision) return { outcome: 'conflict' as const };
        writes.push('configuration');
        if (options.outcome === 'conflict') return { outcome: 'conflict' as const };
        if (options.outcome === 'unknown') return { outcome: 'unknown' as const };
        configuration = text;
        committedConfigurations.push(text);
        return { outcome: 'committed' as const };
      },
      deploymentSecrets: {
        writable: true,
        read: async (key: string) => state.secrets.get(key),
        write: async (key: string, value: string) => void state.secrets.set(key, value),
        location: (key: string) => `/home/secrets/${key}`,
      },
    },
  };
}

/** The plugin `name` as `GET /host/plugins` reports it now. */
async function pluginNamed(host: Host, name: string): Promise<Standing | undefined> {
  const all = await standings(host);
  return all[name];
}

/** The status of the `keyed` fixture plugin now. */
async function keyedStatus(host: Host): Promise<string | undefined> {
  const keyed = await pluginNamed(host, 'keyed');
  return keyed?.status;
}

/** The providers `/host/paths` reports. */
async function pathsOf(host: Host): Promise<{ providers: { name: string; secretFile: string }[] }> {
  const response = await fetch(new URL('/host/paths', host.url));
  return (await response.json()) as { providers: { name: string; secretFile: string }[] };
}

/** The status code a request ended with. */
async function statusOf(request: Promise<Response>): Promise<number> {
  const response = await request;
  return response.status;
}

/** The text of `GET path`. */
async function textOf(host: Host, path: string): Promise<string> {
  const response = await fetch(new URL(path, host.url));
  return response.text();
}

/** Resolve only the reference published in this home's configuration. */
async function secretBinding(home: string, key: string) {
  const identity = await readFile(join(home, 'deployment-id'), 'utf8');
  const workspaceId = identity.trim();
  const text = await configurationText(home);
  const document = JSON.parse(text ?? '{}') as { secretBindings?: Record<string, string> };
  const binding = document.secretBindings?.[key];
  const reference = binding === undefined ? undefined : parseSecretReference(binding, workspaceId);
  if (reference !== undefined && reference.key !== key) throw new Error('Wrong secret binding');
  return { workspaceId, reference };
}

/** Measure actual permission bits on the active version or legacy file. */
async function secretMode(home: string, key: string): Promise<number> {
  const { reference } = await secretBinding(home, key);
  const path =
    reference === undefined
      ? join(home, 'secrets', key)
      : join(home, '.managed-secrets', 'versions', reference.version);
  const file = await stat(path);
  return file.mode & 0o777;
}

async function secretLength(home: string, key: string): Promise<number | undefined> {
  const text = await secretText(home, key);
  return text?.length;
}

async function configurationText(home: string): Promise<string | undefined> {
  return readFile(join(home, 'configuration.json'), 'utf8').catch(() => undefined);
}

async function secretText(home: string, key: string): Promise<string | undefined> {
  const { workspaceId, reference } = await secretBinding(home, key);
  const provider = createLocalSecretProvider({ root: home, workspaceId });
  return reference === undefined ? provider.readLegacy(key) : provider.readVersion(reference);
}

describe('the workspace’s own plugins (COR-2170)', () => {
  test('list the GitHub plugin as a package plugin that is off until the owner enables it', () => {
    const entry = workspacePlugins().find((candidate) => candidate.descriptor.name === 'github');
    expect(entry).toMatchObject({
      source: 'package',
      location: '@lostgradient/plugin-github',
      descriptor: { name: 'github', enabled: false },
    });
    // Every plugin the workspace ships off by default is one a host that never named it leaves off.
    const disabled = workspacePlugins()
      .filter((candidate) => candidate.descriptor.enabled === false)
      .map((candidate) => candidate.descriptor.name);
    expect(disabled).toContain('github');
  });
});

describe('GET /host/plugins', () => {
  test('lists every plugin in load order with its status, choices, and secrets', async () => {
    const host = await startAt(await scratch());
    const response = await fetch(new URL('/host/plugins', host.url));
    const body = (await response.json()) as { plugins: Standing[] };

    expect(body.plugins.map((plugin) => plugin.descriptor.name)).toEqual([
      'bureau',
      'limited',
      'quiet',
      'always',
      'keyed',
      'minted',
      'later',
    ]);
    // COR-1890: Bureau's own tools are the built-in plugin's, which runs before any other.
    expect(body.plugins[0]).toMatchObject({
      source: 'built-in',
      status: 'running',
      enabled: true,
      descriptor: { required: true },
    });
    const keyed = body.plugins.find((plugin) => plugin.descriptor.name === 'keyed');
    expect(keyed).toMatchObject({
      status: 'needs-setup',
      enabled: true,
      configuration: {},
      restartRequired: false,
      secrets: [{ key: KEYED_SECRET, generated: false, set: false }],
    });
    expect(keyed?.problems).toEqual([expect.objectContaining({ code: 'secret-missing' })]);
  });

  test("carries each plugin's configuration schema as JSON Schema, or null when it takes none", async () => {
    const host = await startAt(await scratch());
    const plugins = await standings(host);

    expect(plugins['limited']?.configurationSchema).toMatchObject({
      type: 'object',
      properties: { limit: { type: 'number' } },
    });
    expect(plugins['quiet']?.configurationSchema).toBeNull();
  });

  test('reports what the running host loaded, which a change that waits for a restart does not move', async () => {
    const host = await startAt(await scratch());
    const before = await standings(host);
    expect(before['limited']?.running).toEqual({ enabled: true, configuration: {} });

    expect(
      await statusOf(put(host, '/host/plugins/limited', { configuration: { limit: 9 } })),
    ).toBe(200);
    expect(await statusOf(put(host, '/host/plugins/quiet', { enabled: true }))).toBe(200);

    const plugins = await standings(host);
    expect(plugins['limited']).toMatchObject({
      configuration: { limit: 9 },
      running: { enabled: true, configuration: {} },
      restartRequired: true,
    });
    expect(plugins['quiet']).toMatchObject({
      enabled: true,
      running: { enabled: false, configuration: {} },
    });
  });

  test('wires the embedders a plugin contributes into governed memory', async () => {
    const host = await startAt(await scratch());
    const listing = await host.bureau.plugins.list();
    const keyed = listing.find((plugin) => plugin.descriptor.name === 'keyed');

    // Bureau lists an embedder only when the host gave it a memory factory to build with.
    expect(keyed?.contributions.map((contribution) => contribution.kind)).toEqual(['embedder']);
  });

  test('lists a scorer a plugin contributes, with no run scored until the rate is raised (COR-2202)', async () => {
    const scored: BureauPluginEntry = {
      descriptor: definePlugin({
        name: 'scored',
        version: '1.0.0',
        description: 'Contributes a scorer.',
        setup: () => ({
          scorers: [
            { name: 'quality', version: '1', score: () => ({ outcome: 'pass', message: 'fine' }) },
          ],
        }),
      }),
      source: 'package',
      location: '@fixture/scored',
    };
    const host = await startAt(await scratch(), [scored]);

    // The host passes the `scorers` option whenever a scorer is registered, so the listing holds it
    // at the default rate of 0 and the sampler exists to take the rate up.
    const listed = await host.bureau.plugins.list();
    const listing = listed.find((plugin) => plugin.descriptor.name === 'scored');
    expect(listing?.contributions).toMatchObject([{ kind: 'scorer', id: 'scored:quality' }]);
    const settings = await host.bureau.settings.get();
    expect(settings.effective['scorers.sampleRate']).toBe(0);
    expect(host.bureau.internals.scorerSampler).toBeDefined();
  });

  test('reports a refusal from a foreign origin without a body', async () => {
    const host = await startAt(await scratch());
    const response = await fetch(new URL('/host/plugins', host.url), {
      headers: { origin: 'http://attacker.example' },
    });
    expect(response.status).toBe(403);
  });
});

describe('a plugin the file does not name', () => {
  test('is enabled when its enabled is true and disabled when it is false', async () => {
    const host = await startAt(await scratch());
    const plugins = await standings(host);

    expect(plugins['limited']).toMatchObject({ enabled: true, status: 'running' });
    expect(plugins['quiet']).toMatchObject({ enabled: false, status: 'disabled' });
  });

  test('is read from the file: a stored choice replaces the default', async () => {
    const home = await scratch();
    await initializeWorkspaceHome(home);
    await Bun.write(
      join(home, 'configuration.json'),
      JSON.stringify({ plugins: { quiet: { enabled: true }, limited: { enabled: false } } }),
    );
    const host = await startAt(home);
    const plugins = await standings(host);

    expect(plugins['quiet']).toMatchObject({ enabled: true, status: 'running' });
    expect(plugins['limited']).toMatchObject({ enabled: false, status: 'disabled' });
  });
});

describe('PUT /host/plugins/:name', () => {
  test('persists across a restart', async () => {
    const home = await scratch();
    const first = await startAt(home);
    const response = await put(first, '/host/plugins/quiet', { enabled: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      plugin: 'quiet',
      enabled: true,
      restartRequired: true,
    });
    const configured = await put(first, '/host/plugins/limited', { configuration: { limit: 5 } });
    expect(configured.status).toBe(200);
    await first.close();

    const second = await startAt(home);
    const plugins = await standings(second);
    expect(plugins['quiet']).toMatchObject({
      enabled: true,
      status: 'running',
      restartRequired: false,
    });
    expect(plugins['limited']).toMatchObject({ configuration: { limit: 5 }, status: 'running' });
    expect(JSON.parse((await configurationText(home)) ?? '{}')).toEqual({
      secretBindings: { [MINTED_SECRET]: expect.any(String) },
      plugins: { quiet: { enabled: true }, limited: { configuration: { limit: 5 } } },
    });
  });

  test('keeps every other key of the file, and a stored field the request leaves out', async () => {
    const home = await scratch();
    await initializeWorkspaceHome(home);
    await Bun.write(
      join(home, 'configuration.json'),
      JSON.stringify({
        skills: { sources: [], trusted: [] },
        plugins: { limited: { configuration: { limit: 2 } } },
      }),
    );
    const host = await startAt(home);

    expect(await statusOf(put(host, '/host/plugins/limited', { enabled: false }))).toBe(200);

    expect(JSON.parse((await configurationText(home)) ?? '{}')).toEqual({
      secretBindings: { [MINTED_SECRET]: expect.any(String) },
      skills: { sources: [], trusted: [] },
      plugins: { limited: { enabled: false, configuration: { limit: 2 } } },
    });
  });

  test('refuses a configuration its schema rejects, naming the field, and writes nothing', async () => {
    const home = await scratch();
    const host = await startAt(home);
    const before = await configurationText(home);

    const response = await put(host, '/host/plugins/limited', { configuration: { limit: 'many' } });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'invalid', field: 'configuration.limit' });
    expect(await configurationText(home)).toBe(before);
  });

  test.each([
    ['a plugin that takes none', 'always', { configuration: { anything: 1 } }, 'configuration'],
    ['a required plugin turned off', 'always', { enabled: false }, 'enabled'],
    // COR-1890: Bureau's own tools are the built-in plugin's, so the owner cannot switch it off.
    ['the built-in bureau plugin turned off', 'bureau', { enabled: false }, 'enabled'],
    ['a flag that is not a boolean', 'quiet', { enabled: 'yes' }, 'enabled'],
  ])('refuses %s, and writes nothing', async (_name, plugin, body, field) => {
    const home = await scratch();
    const host = await startAt(home);
    const before = await configurationText(home);

    const response = await put(host, `/host/plugins/${plugin}`, body);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ field });
    expect(await configurationText(home)).toBe(before);
  });

  test('answers 404 for a plugin it does not load, and writes nothing', async () => {
    const home = await scratch();
    const host = await startAt(home);
    const before = await configurationText(home);

    const response = await put(host, '/host/plugins/missing', { enabled: true });

    expect(response.status).toBe(404);
    expect(await configurationText(home)).toBe(before);
  });

  test('refuses a file that became invalid instead of overwriting it', async () => {
    const home = await scratch();
    const host = await startAt(home);
    const broken = JSON.stringify({ plugins: { quiet: 3 } });
    await Bun.write(join(home, 'configuration.json'), broken);

    const response = await put(host, '/host/plugins/limited', { enabled: false });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ field: 'plugins.quiet' });
    expect(await configurationText(home)).toBe(broken);
  });

  test('does not start on a file whose plugins key is malformed', async () => {
    const home = await scratch();
    await initializeWorkspaceHome(home);
    await Bun.write(join(home, 'configuration.json'), JSON.stringify({ plugins: { quiet: 3 } }));

    const failure = await startAt(home).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toMatchObject({ field: 'plugins.quiet' });
  });

  test('removes a stored configuration when the request gives null', async () => {
    const home = await scratch();
    const host = await startAt(home);
    await put(host, '/host/plugins/limited', { configuration: { limit: 1 } });

    expect(await statusOf(put(host, '/host/plugins/limited', { configuration: null }))).toBe(200);

    expect(JSON.parse((await configurationText(home)) ?? '{}')).toEqual({
      secretBindings: { [MINTED_SECRET]: expect.any(String) },
      plugins: { limited: {} },
    });
  });
});

describe('PUT /host/plugins/:name/secrets/:key', () => {
  test('refuses a key the plugin does not declare, and writes nothing', async () => {
    const home = await scratch();
    const host = await startAt(home);

    const other = await put(host, '/host/plugins/keyed/secrets/limited-api-key', {
      value: SECRET_VALUE,
    });
    const foreign = await put(host, '/host/plugins/limited/secrets/approval-secret', {
      value: SECRET_VALUE,
    });

    expect(other.status).toBe(400);
    expect(await other.json()).toMatchObject({ error: 'invalid', field: 'key' });
    expect(foreign.status).toBe(400);
    expect(await secretText(home, 'limited-api-key')).toBeUndefined();
    // The host's own secret is the one it made at start, not the value the request carried.
    expect(await secretText(home, 'approval-secret')).not.toContain(SECRET_VALUE);
    expect(await secretText(home, 'approval-secret')).toBeDefined();
  });

  test.each([
    ['a value that is not text', { value: 42 }],
    ['an empty value', { value: '   ' }],
    ['a value with a line break', { value: 'one\ntwo' }],
    ['no value', {}],
  ])('refuses %s, and writes nothing', async (_name, body) => {
    const home = await scratch();
    const host = await startAt(home);

    const response = await put(host, `/host/plugins/keyed/secrets/${KEYED_SECRET}`, body);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ field: 'value' });
    expect(await secretText(home, KEYED_SECRET)).toBeUndefined();
  });

  test('moves a needs-setup plugin to running with no restart', async () => {
    const home = await scratch();
    const host = await startAt(home);
    expect(await pluginNamed(host, 'keyed')).toMatchObject({ status: 'needs-setup' });

    const response = await put(host, `/host/plugins/keyed/secrets/${KEYED_SECRET}`, {
      value: SECRET_VALUE,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ plugin: 'keyed', key: KEYED_SECRET, set: true });
    await waitUntil(async () => (await keyedStatus(host)) === 'running', {
      message: 'the keyed plugin to leave needs-setup',
    });
    expect(await pluginNamed(host, 'keyed')).toMatchObject({
      problems: [],
      secrets: [{ key: KEYED_SECRET, set: true }],
    });
  });

  test('writes the secret in a 0600 file and echoes it nowhere', async () => {
    const home = await scratch();
    const host = await startAt(home);
    const response = await put(host, `/host/plugins/keyed/secrets/${KEYED_SECRET}`, {
      value: SECRET_VALUE,
    });
    const answers = [
      await response.text(),
      await textOf(host, '/host/plugins'),
      await textOf(host, '/host/paths'),
      (await configurationText(home)) ?? '',
    ];

    expect(await secretMode(home, KEYED_SECRET)).toBe(0o600);
    expect(await secretText(home, KEYED_SECRET)).toBe(SECRET_VALUE);
    for (const answer of answers) expect(answer).not.toContain(SECRET_VALUE);
  });
});

describe('a secret declared generated', () => {
  test('is created on first start for a plugin that is enabled, in a 0600 file, and never echoed', async () => {
    const home = await scratch();
    const first = await startAt(home);

    const created = await secretText(home, MINTED_SECRET);
    expect(created?.length).toBeGreaterThanOrEqual(64);
    expect(await secretMode(home, MINTED_SECRET)).toBe(0o600);
    const plugins = await standings(first);
    expect(plugins['minted']).toMatchObject({
      status: 'running',
      secrets: [{ key: MINTED_SECRET, generated: true, set: true }],
    });
    expect(JSON.stringify(plugins)).not.toContain(created ?? 'unreachable');
    // A plugin that is not enabled gets nothing yet.
    expect(await secretText(home, LATER_SECRET)).toBeUndefined();
    await first.close();

    // The value made once is the value kept: a restart does not make another.
    await startAt(home);
    expect(await secretText(home, MINTED_SECRET)).toBe(created);
  });

  test('is created when the plugin is first enabled', async () => {
    const home = await scratch();
    const host = await startAt(home);
    expect(await secretText(home, LATER_SECRET)).toBeUndefined();

    expect(await statusOf(put(host, '/host/plugins/later', { enabled: true }))).toBe(200);

    expect(await secretLength(home, LATER_SECRET)).toBeGreaterThanOrEqual(64);
    expect(await secretMode(home, LATER_SECRET)).toBe(0o600);
  });
});

describe('a request from a refused origin', () => {
  test('changes nothing on any of the three routes', async () => {
    const home = await scratch();
    const host = await startAt(home);
    const hostile = { origin: 'http://attacker.example' };
    const before = {
      configuration: await configurationText(home),
      keyed: await secretText(home, KEYED_SECRET),
      later: await secretText(home, LATER_SECRET),
    };

    const answers = [
      await fetch(new URL('/host/plugins', host.url), { headers: hostile }),
      await put(host, '/host/plugins/later', { enabled: true }, hostile),
      await put(
        host,
        `/host/plugins/keyed/secrets/${KEYED_SECRET}`,
        { value: SECRET_VALUE },
        hostile,
      ),
    ];

    expect(answers.map((answer) => answer.status)).toEqual([403, 403, 403]);
    expect({
      configuration: await configurationText(home),
      keyed: await secretText(home, KEYED_SECRET),
      later: await secretText(home, LATER_SECRET),
    }).toEqual(before);
  });
});

describe('a remote home', () => {
  /** A home whose files belong to the deployment: it reads secrets and refuses to write. */
  function remoteHome(environment: Record<string, string> = {}) {
    const writes: string[] = [];
    const state = { secrets: new Map(Object.entries(environment)) };
    const workspaceId = 'plugin-remote-fixture';
    return {
      writes,
      bungalow: {
        mode: 'remote' as const,
        workspaceId,
        configurationWriteCapability: 'read-only' as const,
        secretProvider: fixtureSecretProvider(workspaceId, state, false),
        configurationLocation: 's3://bucket/configuration.json',
        readConfiguration: async () => ({ text: undefined, revision: null }),
        writeConfiguration: async () => {
          writes.push('configuration');
          return { outcome: 'read-only' as const };
        },
        deploymentSecrets: {
          writable: false,
          read: async (key: string) => environment[key],
          write: async () => {
            writes.push('secret');
            throw new Error('The remote home cannot be written.');
          },
          location: (key: string) =>
            `INTERBOROUGH_SECRET_${key.toUpperCase().replaceAll('-', '_')}`,
        },
      },
    };
  }

  const declaration: PluginSecretDeclaration = { key: MINTED_SECRET, generated: true };
  const minted = (): BureauPluginEntry => ({
    descriptor: definePlugin({
      name: 'minted',
      version: '1.0.0',
      description: 'Gets a signing key from the host.',
      secrets: [declaration],
    }),
    source: 'package',
    location: '@fixture/minted',
  });

  async function manage(environment?: Record<string, string>) {
    const home = remoteHome(environment);
    const manager = await createPluginManager({
      bungalow: home.bungalow,
      plugins: [minted()],
      listing: async () => [],
      reservedSecretKeys: [],
      reservedSecretPrefixes: [],
    });
    return { home, manager };
  }

  test('does not create a generated secret, so the plugin is needs-setup', async () => {
    const { home, manager } = await manage();
    await manager.ensureGeneratedSecrets();
    const bureau = await createBureau({
      plugins: [minted()],
      pluginConfiguration: manager.settings(),
      pluginSecrets: manager.secrets,
    });
    try {
      const [plugin] = await ownPlugins(bureau);

      expect(home.writes).toEqual([]);
      expect(plugin).toMatchObject({
        status: 'needs-setup',
        problems: [{ code: 'secret-missing', key: MINTED_SECRET }],
      });
    } finally {
      await bureau.dispose();
    }
  });

  test('runs a plugin whose deployment sets the secret', async () => {
    const { manager } = await manage({ [MINTED_SECRET]: 'from-the-deployment' });
    const bureau = await createBureau({
      plugins: [minted()],
      pluginConfiguration: manager.settings(),
      pluginSecrets: manager.secrets,
    });
    try {
      const [plugin] = await ownPlugins(bureau);
      expect(plugin?.status).toBe('running');
    } finally {
      await bureau.dispose();
    }
  });

  test('refuses every write with the lock reason, and writes nothing', async () => {
    const { home, manager } = await manage();

    const outcomes = await Promise.allSettled([
      manager.update('minted', { enabled: false }),
      manager.saveSecret('minted', MINTED_SECRET, SECRET_VALUE),
    ]);

    expect(outcomes.map((outcome) => outcome.status)).toEqual(['rejected', 'rejected']);
    for (const outcome of outcomes) {
      expect(outcome).toMatchObject({ reason: { reason: 'deployment' } });
    }
    expect(home.writes).toEqual([]);
    const snapshot = await manager.snapshot();
    expect(snapshot.lockReason).toBe('deployment');
  });
});

describe('the events a plugin manager reports (COR-2098)', () => {
  interface Reported {
    readonly kind: string;
    readonly payload: unknown;
  }

  /** Records, in one trace, the audit entries and the reported events, so their order can be read. */
  function recorder(options: { readonly throwOn?: ReadonlySet<string> } = {}) {
    const trace: string[] = [];
    const reported: Reported[] = [];
    return {
      trace,
      reported,
      audit: async (entry: PluginAuditEntry) => {
        trace.push(`audit:${entry.type}`);
      },
      events: {
        publish(...[kind, payload]: HostEventArguments): void {
          trace.push(`event:${kind}`);
          reported.push({ kind, payload });
          if (options.throwOn?.has(kind) === true) throw new Error('the listener failed');
        },
      } satisfies HostEventPublisher,
    };
  }

  /** A plugin with two declared secrets, which stays `needs-setup` until both are set. */
  const PAIR_KEYS = ['pair-api-key', 'pair-signing-key'] as const;
  const pairPlugin = (): BureauPluginEntry => ({
    descriptor: definePlugin({
      name: 'pair',
      version: '1.0.0',
      description: 'Needs two keys.',
      secrets: [...PAIR_KEYS],
    }),
    source: 'package',
    location: '@fixture/pair',
  });

  /** What Bureau lists for `entry`, with the status it lists it at. */
  function listed(entry: BureauPluginEntry, status: PluginListing['status']): PluginListing {
    return {
      descriptor: {
        name: entry.descriptor.name,
        title: entry.descriptor.name,
        version: entry.descriptor.version,
        description: entry.descriptor.description,
        required: false,
        enabledByDefault: true,
        secrets: (entry.descriptor.secrets ?? []).map((declaration) =>
          typeof declaration === 'string'
            ? { key: declaration, generated: false }
            : { key: declaration.key, generated: declaration.generated === true },
        ),
      },
      source: entry.source,
      location: entry.location,
      status,
      problems: [],
      contributions: [],
    };
  }

  async function managerFor(
    home: ReturnType<typeof managerHome>,
    reporting: ReturnType<typeof recorder>,
    listing: (plugins: readonly BureauPluginEntry[]) => readonly PluginListing[] = () => [],
  ) {
    const plugins = [...fixturePlugins(), pairPlugin()];
    return createPluginManager({
      bungalow: home.bungalow,
      plugins,
      listing: async () => listing(plugins),
      reservedSecretKeys: [],
      reservedSecretPrefixes: [],
      audit: reporting.audit,
      events: reporting.events,
    });
  }

  /** Bureau's listing of the fixture plugins as it stays while its gate has not rechecked: running, whatever the secrets. */
  const stillRunning = (plugins: readonly BureauPluginEntry[]) =>
    plugins.map((entry) => listed(entry, 'running'));

  test('reports a secret after the audit, and the plugin’s status from the secrets, not from a listing that has not caught up', async () => {
    const reporting = recorder();
    const manager = await managerFor(managerHome(), reporting, stillRunning);

    await manager.saveSecret('keyed', KEYED_SECRET, SECRET_VALUE);
    expect(reporting.trace).toEqual([
      'audit:plugin.configured',
      'event:secret.set',
      'event:plugin.status-changed',
    ]);
    expect(reporting.reported).toEqual([
      { kind: 'secret.set', payload: { plugin: 'keyed', key: KEYED_SECRET } },
      {
        kind: 'plugin.status-changed',
        payload: {
          plugin: 'keyed',
          previousStatus: 'needs-setup',
          status: 'running',
          problemCodes: [],
        },
      },
    ]);

    reporting.reported.length = 0;
    const removed = await manager.removeSecret('keyed', KEYED_SECRET);
    expect(removed).toEqual({ plugin: 'keyed', key: KEYED_SECRET, set: false });
    expect(reporting.reported).toEqual([
      { kind: 'secret.removed', payload: { plugin: 'keyed', key: KEYED_SECRET } },
      {
        kind: 'plugin.status-changed',
        payload: {
          plugin: 'keyed',
          previousStatus: 'running',
          status: 'needs-setup',
          problemCodes: ['secret-missing'],
        },
      },
    ]);
    expect(JSON.stringify(reporting.reported)).not.toContain(SECRET_VALUE);
  });

  test('reports a settings write, then each secret it had the host create, after its audit, and discards what startup creates', async () => {
    const reporting = recorder();
    const manager = await managerFor(managerHome(), reporting);

    await manager.ensureGeneratedSecrets();
    expect(reporting.trace).toEqual([]);

    await manager.update('later', { enabled: true });

    expect(reporting.trace).toEqual([
      'audit:plugin.configured',
      'event:plugin.settings-changed',
      'event:secret.set',
    ]);
    expect(reporting.reported).toEqual([
      {
        kind: 'plugin.settings-changed',
        payload: { plugin: 'later', enabled: true, restartRequired: true },
      },
      { kind: 'secret.set', payload: { plugin: 'later', key: LATER_SECRET } },
    ]);
  });

  test('reports no event for a write that did not commit', async () => {
    for (const outcome of ['conflict', 'unknown'] as const) {
      const reporting = recorder();
      const manager = await managerFor(managerHome({ outcome }), reporting);

      await rejectionOf(manager.update('limited', { configuration: { limit: 7 } }));
      await rejectionOf(manager.saveSecret('keyed', KEYED_SECRET, SECRET_VALUE));
      await rejectionOf(manager.removeSecret('keyed', KEYED_SECRET));

      expect(reporting.trace).toEqual([]);
    }
  });

  test('refuses a key the plugin does not declare without repeating it, and reports nothing', async () => {
    const reporting = recorder();
    const manager = await managerFor(managerHome(), reporting);
    const hostile = `not-declared-${SECRET_VALUE}`;

    const removal = await rejectionOf(manager.removeSecret('keyed', hostile));
    const save = await rejectionOf(manager.saveSecret('keyed', hostile, SECRET_VALUE));
    const skippedPlugin = await rejectionOf(manager.removeSecret('ghost', KEYED_SECRET));

    expect(String(removal)).not.toContain(hostile);
    expect(String(save)).not.toContain(hostile);
    expect(removal).toMatchObject({ field: 'key' });
    expect(skippedPlugin).toMatchObject({ name: 'PluginNotFoundError' });
    expect(reporting.trace).toEqual([]);
  });

  test('is not stopped by a listener that throws: the write returns and the later events still go', async () => {
    const reporting = recorder({ throwOn: new Set(['secret.set']) });
    const manager = await managerFor(managerHome(), reporting, stillRunning);

    const change = await manager.saveSecret('keyed', KEYED_SECRET, SECRET_VALUE);

    expect(change).toEqual({ plugin: 'keyed', key: KEYED_SECRET, set: true });
    expect(reporting.trace).toEqual([
      'audit:plugin.configured',
      'event:secret.set',
      'event:plugin.status-changed',
    ]);
  });

  test('reports two writes in the order they committed', async () => {
    const reporting = recorder();
    const manager = await managerFor(managerHome(), reporting);

    await Promise.all([
      manager.saveSecret('keyed', KEYED_SECRET, SECRET_VALUE),
      manager.saveSecret('pair', PAIR_KEYS[0], SECRET_VALUE),
      manager.removeSecret('keyed', KEYED_SECRET),
    ]);

    expect(
      reporting.reported.map((event) => [event.kind, (event.payload as { plugin: string }).plugin]),
    ).toEqual([
      ['secret.set', 'keyed'],
      ['secret.set', 'pair'],
      ['secret.removed', 'keyed'],
    ]);
  });

  test('reports only the codes of the problems a plugin lists, never their messages, files or keys', async () => {
    const reporting = recorder();
    const hostile = 'CANARY-2098-PROBLEM-TEXT-8e2d';
    const withProblems = (plugins: readonly BureauPluginEntry[]) =>
      plugins.map((entry) => ({
        ...listed(entry, 'running'),
        problems:
          entry.descriptor.name === 'keyed'
            ? [
                { code: 'setup-failed' as const, message: `setup said ${hostile}` },
                {
                  code: 'reference-unresolved' as const,
                  file: `plugin:keyed/${hostile}`,
                  id: hostile,
                },
              ]
            : [],
      }));
    const manager = await managerFor(managerHome(), reporting, withProblems);

    await manager.saveSecret('keyed', KEYED_SECRET, SECRET_VALUE);

    expect(reporting.reported).toEqual([
      { kind: 'secret.set', payload: { plugin: 'keyed', key: KEYED_SECRET } },
      {
        kind: 'plugin.status-changed',
        payload: {
          plugin: 'keyed',
          previousStatus: 'needs-setup',
          status: 'running',
          problemCodes: ['setup-failed', 'reference-unresolved'],
        },
      },
    ]);
    expect(JSON.stringify(reporting.reported)).not.toContain(hostile);
  });

  test('reports no status for a plugin Bureau does not list yet', async () => {
    const reporting = recorder();
    const manager = await managerFor(managerHome(), reporting);

    await manager.saveSecret('keyed', KEYED_SECRET, SECRET_VALUE);

    expect(reporting.reported.map((event) => event.kind)).toEqual(['secret.set']);
  });

  test('reports no status for a write that leaves the status and the problems as they were, and one when the last key is set', async () => {
    const reporting = recorder();
    const manager = await managerFor(managerHome(), reporting, stillRunning);

    // Two keys: the first leaves the plugin needs-setup with secret-missing, as it was.
    await manager.saveSecret('pair', PAIR_KEYS[0], SECRET_VALUE);
    expect(reporting.reported.map((event) => event.kind)).toEqual(['secret.set']);

    await manager.saveSecret('pair', PAIR_KEYS[1], SECRET_VALUE);
    expect(reporting.reported.map((event) => event.kind)).toEqual([
      'secret.set',
      'secret.set',
      'plugin.status-changed',
    ]);
    expect(reporting.reported.at(-1)?.payload).toEqual({
      plugin: 'pair',
      previousStatus: 'needs-setup',
      status: 'running',
      problemCodes: [],
    });
  });
});

describe('plugin configuration audit metadata', () => {
  async function managerFor(home: ReturnType<typeof managerHome>, audits: PluginAuditEntry[]) {
    const manager = await createPluginManager({
      bungalow: home.bungalow,
      plugins: fixturePlugins(),
      listing: async () => [],
      reservedSecretKeys: [],
      reservedSecretPrefixes: [],
      audit: async (entry) => {
        audits.push(entry);
      },
    });
    return manager;
  }

  test('records committed enable and configuration changes without request values', async () => {
    const audits: PluginAuditEntry[] = [];
    const home = managerHome();
    const manager = await managerFor(home, audits);

    await manager.update('limited', { configuration: { limit: 7 } });
    expect(home.committedConfigurations).toHaveLength(2);
    const [configured, generated] = home.committedConfigurations;
    if (configured === undefined || generated === undefined)
      throw new Error('Expected both committed configuration writes');
    expect(JSON.parse(configured)).not.toHaveProperty('secretBindings');
    expect(JSON.parse(generated)).toHaveProperty('secretBindings');
    const firstConfiguration = home.configurationText();
    if (firstConfiguration === undefined) throw new Error('expected first configuration');
    await manager.update('quiet', { enabled: true });
    const secondConfiguration = home.configurationText();
    if (secondConfiguration === undefined) throw new Error('expected second configuration');

    expect(audits).toHaveLength(2);
    expect(audits[0]).toMatchObject({
      runId: 'plugin:limited',
      type: 'plugin.configured',
      principal: 'anonymous:local',
      detail: {
        outcome: 'committed',
        changedKeys: ['configuration'],
        hash: createHash('sha256').update(configured).digest('hex'),
        previousRevision: null,
      },
    });
    expect(audits[1]).toMatchObject({
      runId: 'plugin:quiet',
      type: 'plugin.configured',
      principal: 'anonymous:local',
      detail: {
        outcome: 'committed',
        changedKeys: ['enabled'],
        hash: createHash('sha256').update(secondConfiguration).digest('hex'),
        previousRevision: Bun.hash(firstConfiguration).toString(),
      },
    });
    for (const audit of audits) {
      expect(Object.keys(audit.detail).toSorted()).toEqual([
        'changedKeys',
        'hash',
        'outcome',
        'previousRevision',
      ]);
    }
  });

  test('does not audit configuration conflicts or uncertain writes', async () => {
    const conflictAudits: PluginAuditEntry[] = [];
    const conflictManager = await managerFor(managerHome({ outcome: 'conflict' }), conflictAudits);
    expect(
      await rejectionOf(conflictManager.update('limited', { configuration: { limit: 7 } })),
    ).toMatchObject({ code: 'conflict', definitelyRejected: true });
    expect(conflictAudits).toEqual([]);

    const uncertainAudits: PluginAuditEntry[] = [];
    const uncertainManager = await managerFor(managerHome({ outcome: 'unknown' }), uncertainAudits);
    expect(
      await rejectionOf(uncertainManager.update('limited', { configuration: { limit: 7 } })),
    ).toMatchObject({ code: 'unavailable', definitelyRejected: false });
    expect(uncertainAudits).toEqual([]);
  });
});

describe('a secret preparation that fails before publication', () => {
  /**
   * A local fixture whose managed provider refuses preparation before any version can activate.
   * The separate deployment writer is not used by these managed-secret requests.
   */
  function flakyHome() {
    const stored = new Map<string, string>();
    const workspaceId = 'plugin-flaky-fixture';
    return {
      stored,
      bungalow: {
        mode: 'local' as const,
        workspaceId,
        configurationWriteCapability: 'writable' as const,
        secretProvider: fixtureSecretProvider(
          workspaceId,
          { secrets: stored, secretWrites: 0, secretWritesBeforeFailing: 0 },
          true,
        ),
        configurationLocation: '/home/configuration.json',
        readConfiguration: async () => ({ text: undefined, revision: null }),
        writeConfiguration: async () => ({ outcome: 'committed' as const }),
        deploymentSecrets: {
          writable: true,
          read: async (key: string) => stored.get(key),
          write: async (key: string, value: string) => {
            stored.set(key, value);
            throw new Error('The directory could not be synced.');
          },
          location: (key: string) => `/home/secrets/${key}`,
        },
      },
    };
  }

  async function standingOf(plugin: BureauPluginEntry, home: ReturnType<typeof flakyHome>) {
    const manager = await createPluginManager({
      bungalow: home.bungalow,
      plugins: [plugin],
      listing: async () => [],
      reservedSecretKeys: [],
      reservedSecretPrefixes: [],
    });
    const bureau = await createBureau({
      plugins: [plugin],
      pluginConfiguration: manager.settings(),
      pluginSecrets: manager.secrets,
    });
    return { manager, bureau };
  }

  const pluginStatus = async (bureau: Awaited<ReturnType<typeof standingOf>>['bureau']) => {
    const listed = await ownPlugins(bureau);
    return listed[0]?.status;
  };

  test('a failed preparation leaves a saved-secret plugin waiting for setup', async () => {
    const home = flakyHome();
    const keyed = fixturePlugins().find((entry) => entry.descriptor.name === 'keyed');
    if (keyed === undefined) throw new Error('The keyed fixture is missing.');
    const { manager, bureau } = await standingOf(keyed, home);
    try {
      expect(await pluginStatus(bureau)).toBe('needs-setup');

      const failure = await manager.saveSecret('keyed', KEYED_SECRET, SECRET_VALUE).then(
        () => undefined,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe(
        'The secret provider could not complete the operation.',
      );
      expect(await pluginStatus(bureau)).toBe('needs-setup');
    } finally {
      await bureau.dispose();
    }
  });

  test('a failed preparation leaves a generated-secret plugin waiting for setup', async () => {
    const home = flakyHome();
    const minted = fixturePlugins().find((entry) => entry.descriptor.name === 'minted');
    if (minted === undefined) throw new Error('The minted fixture is missing.');
    const { manager, bureau } = await standingOf(minted, home);
    try {
      expect(await pluginStatus(bureau)).toBe('needs-setup');

      const failure = await manager.ensureGeneratedSecrets().then(
        () => undefined,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe(
        'The secret provider could not complete the operation.',
      );
      expect(await pluginStatus(bureau)).toBe('needs-setup');
    } finally {
      await bureau.dispose();
    }
  });

  test('a failed secret save does not notify a plugin of an active value', async () => {
    const home = flakyHome();
    const keyed = fixturePlugins().find((entry) => entry.descriptor.name === 'keyed');
    if (keyed === undefined) throw new Error('The keyed fixture is missing.');
    const { manager, bureau } = await standingOf(keyed, home);
    try {
      const failure = await manager
        .saveSecret('keyed', KEYED_SECRET, SECRET_VALUE)
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect(await pluginStatus(bureau)).toBe('needs-setup');
    } finally {
      await bureau.dispose();
    }
  });
});

describe('/host/paths', () => {
  test('reports the providers the loaded plugins contribute, each with its plugin’s first secret', async () => {
    const home = await scratch();
    const lender: BureauPluginEntry = {
      descriptor: definePlugin({
        name: 'lender',
        version: '1.0.0',
        description: 'Contributes a model provider.',
        secrets: ['lender-api-key'],
        setup: () => ({
          providers: [providerNamed('lender')],
        }),
      }),
      source: 'package',
      location: '@fixture/lender',
    };
    const host = await startAt(home, [lender]);

    const paths = await pathsOf(host);

    expect(paths.providers).toEqual([
      { name: 'lender', secretFile: expect.stringContaining('/lender-api-key') },
    ]);
  });

  test('reports the provider plugins the workspace ships, the decision-only typesafe among them, when no plugin list is given', async () => {
    const home = await scratch();
    const host = await startHost({ environment: { INTERBOROUGH_HOME: home }, port: 0 });
    hosts.push(host);

    const paths = await pathsOf(host);

    expect(paths.providers.map(({ name }) => name)).toContain('typesafe');
    for (const { name, secretFile } of paths.providers) {
      expect(secretFile).toContain(`/${name}-api-key`);
    }
  });
});

describe('the host’s governed memory', () => {
  test('registers the embedders plugins contribute beside the built-in one', () => {
    const memory: GovernedMemory = createHostMemory(new MemoryStorage(), {
      guardrails: { admission: [], recall: [], sources: [] },
      embedders: [
        {
          id: 'keyed:tiny',
          embedder: async (texts) => texts.map(() => [0, 0, 0, 1]),
          dimension: 4,
          model: 'tiny-model',
        },
      ],
    });

    expect(memory.embedding.availability('keyed:tiny')).toBe('available');
  });

  test('runs a memory guardrail at the gates its plugin gave it, and no others', async () => {
    const scanned: string[] = [];
    const detector = (name: string) => ({
      name,
      detect: async (input: string) => {
        scanned.push(`${name}: ${input}`);
        return { triggered: false, confidence: 0, category: 'none' };
      },
    });
    const both = detector('both');
    const memory = createHostMemory(new MemoryStorage(), {
      // What Bureau hands the factory: `both` declared no gates, `reads` declared `recall`.
      guardrails: {
        admission: [both],
        recall: [both, detector('reads')],
        sources: [
          { id: 'both', plugin: 'kit', version: '1.0.0', gates: ['admission', 'recall'] },
          { id: 'reads', plugin: 'kit', version: '1.0.0', gates: ['recall'] },
        ],
      },
      embedders: [],
    });
    await memory.init();
    const authority = createMemoryAuthority({
      principal: { kind: 'user', id: 'owner:principal' },
      tenantId: 'tenant',
      ownerId: 'owner',
      purpose: 'plugin-test',
      capabilities: ['memory:list', 'memory:get', 'memory:search', 'memory:write'],
      policyRevision: 'authorization:1',
      projection: 'bureau',
    });

    const receipt = await memory.write(authority, 'Invoices carry a tag.', {
      collection: 'chat',
      source: 'conversation',
    });
    expect(receipt.status).toBe('admitted');
    // Admission runs the guardrail that declared none, and not the one gated to recall.
    expect(scanned).toEqual(['both: Invoices carry a tag.']);

    scanned.length = 0;
    await memory.recallForModel(authority, 'invoices tag', { collection: 'chat' });
    expect(scanned.toSorted()).toEqual([
      'both: Invoices carry a tag.',
      'reads: Invoices carry a tag.',
    ]);
    await memory.close();
  });

  test('records a contributed memory guardrail under its namespaced identity (COR-2190)', async () => {
    const flagging = (name: string, marker: string) => ({
      name,
      description: 'Flags a marker.',
      detect: async (input: string) => ({
        triggered: input.includes(marker),
        confidence: 1,
        category: 'marker',
      }),
    });
    const plugin = (name: string, guardrail: ReturnType<typeof flagging>): BureauPluginEntry => ({
      descriptor: definePlugin({
        name,
        version: '1.0.0',
        description: name,
        setup: () => ({ guardrails: { memory: [guardrail] } }),
      }),
      source: 'package',
      location: `@example/${name}`,
    });
    let memory: GovernedMemory | undefined;
    const bureau = await createBureau({
      plugins: [
        plugin('acme', flagging('pii', 'ACME-SECRET')),
        plugin('other', flagging('pii', 'OTHER-SECRET')),
        plugin('third', flagging('memory-poisoning', 'THIRD-SECRET')),
      ],
      memory: (contributions) => {
        memory = createHostMemory(new MemoryStorage(), contributions);
        return memory;
      },
    });
    try {
      if (memory === undefined) throw new Error('The memory factory was not called.');
      await memory.init();
      const writer = createMemoryAuthority({
        principal: { kind: 'user', id: 'owner:principal' },
        tenantId: 'tenant',
        ownerId: 'owner',
        purpose: 'plugin-test',
        capabilities: ['memory:write', 'memory:inspect'],
        policyRevision: 'authorization:1',
        projection: 'bureau',
      });
      for (const marker of ['ACME-SECRET', 'OTHER-SECRET', 'THIRD-SECRET']) {
        const receipt = await memory.write(writer, `A note carrying ${marker}.`, {
          collection: 'chat',
          source: 'conversation',
        });
        expect(receipt.status).toBe('quarantined');
      }
      const events = await memory.listEvents(writer, { type: 'memory.write.quarantined' });
      const detectors = events.map((event) => event.diagnostic?.detector ?? '');
      expect(detectors.toSorted((left, right) => left.localeCompare(right))).toEqual([
        'acme:memory/pii',
        'other:memory/pii',
        'third:memory/memory-poisoning',
      ]);
    } finally {
      await bureau.dispose();
    }
  });
});

/** A manager over `home`, as a remote home, for the `limited` and `keyed` fixture plugins. */
function remoteManager(home: ReturnType<typeof managerHome>) {
  return createPluginManager({
    bungalow: { ...home.bungalow, mode: 'remote' },
    plugins: fixturePlugins().filter((entry) =>
      ['limited', 'keyed'].includes(entry.descriptor.name),
    ),
    listing: async () => [],
    reservedSecretKeys: [],
    reservedSecretPrefixes: [],
  });
}

const administratorOf = (workspaceId: string): WorkspaceIdentity => ({
  version: 1,
  workspaceId,
  actorId: 'administrator',
  actorKind: 'user',
  owner: 'owner-administrator',
  membershipRevision: '1',
  capabilities: ['workspace:use', 'workspace:manage'],
});

const operatorOf = (workspaceId: string): WorkspaceIdentity => ({
  ...administratorOf(workspaceId),
  capabilities: ['workspace:use', 'workspace:manage', 'deployment:operate'],
});

/** A mutation of `identity`'s against the revision `home` has now. */
async function mutationOf(
  home: ReturnType<typeof managerHome>,
  identity: WorkspaceIdentity,
  operationId: string,
  resolve: () => Promise<WorkspaceIdentity | undefined> = async () => identity,
) {
  const { revision } = await home.bungalow.readConfiguration();
  return createHostMutationContext(identity, { operationId, expectedRevision: revision }, resolve);
}

test('workspace administrators save plugin secrets and change no plugin choices', async () => {
  const home = managerHome();
  const manager = await remoteManager(home);
  const administrator = administratorOf(home.bungalow.workspaceId);
  for (const [operationId, change] of [
    ['configure', { configuration: { limit: 7 } }],
    ['clear', { configuration: null }],
    ['turn-off', { enabled: false }],
    ['neither', {}],
  ] as const) {
    const mutation = await mutationOf(home, administrator, operationId);
    expect(await rejectionOf(manager.update('limited', change, mutation))).toMatchObject({
      code: 'forbidden',
    });
  }
  expect(home.writes).toEqual([]);

  await manager.saveSecret(
    'keyed',
    KEYED_SECRET,
    SECRET_VALUE,
    await mutationOf(home, administrator, 'plugin-secret'),
  );
  const readOnly = await createPluginManager({
    bungalow: {
      ...home.bungalow,
      mode: 'remote',
      secretProvider: {
        ...home.bungalow.secretProvider,
        capabilities: { read: true, prepare: false, transitions: false },
      },
    },
    plugins: fixturePlugins().filter((entry) => entry.descriptor.name === 'limited'),
    listing: async () => [],
    reservedSecretKeys: [],
    reservedSecretPrefixes: [],
  });
  const standing = await readOnly.snapshot();
  expect(standing.lockReason).toBeUndefined();
  expect(standing.credentialLockReason).toBe('deployment');
});

test('a permission removed between the two checks refuses the configuration write', async () => {
  const home = managerHome();
  const manager = await remoteManager(home);
  const operator = operatorOf(home.bungalow.workspaceId);
  await manager.update('limited', { configuration: { limit: 7 } });
  const before = home.configurationText();
  for (const [operationId, configuration] of [
    ['changed', { limit: 9 }],
    ['cleared', null],
  ] as const) {
    let checks = 0;
    const mutation = await mutationOf(home, operator, operationId, async () => {
      checks += 1;
      return checks === 1 ? operator : administratorOf(home.bungalow.workspaceId);
    });
    expect(await rejectionOf(manager.update('limited', { configuration }, mutation))).toMatchObject(
      { code: 'forbidden' },
    );
    expect(checks).toBe(2);
  }
  expect(home.configurationText()).toBe(before);
});

test('the local operator sets and clears plugin configuration', async () => {
  const home = managerHome();
  const manager = await remoteManager(home);
  await manager.update('limited', { configuration: { limit: 7 } });
  expect(manager.configuration('limited')).toEqual({ limit: 7 });
  await manager.update('limited', { configuration: null });
  expect(home.configurationText()).not.toContain('configuration');
});
