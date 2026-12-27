/**
 * COR-3652: only a caller who holds `deployment:operate` changes a plugin's configuration. A hosted
 * host on a real local home, with Access tokens signed in the process, asked over its own HTTP
 * surface by a workspace administrator and a member.
 */
import ollama from '@lostgradient/plugin-ollama';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startHost } from './host.ts';
import {
  closeHostedFixtures,
  startHostedHost,
  statusOf,
  type IDENTITIES,
} from './hosted-access.test-support.ts';
import { workspacePlugins } from './plugins.ts';

const servers: Array<{ stop(force?: boolean): unknown }> = [];
const directories: string[] = [];

afterEach(async () => {
  await closeHostedFixtures();
  for (const server of servers.splice(0)) await server.stop(true);
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const KEY = 'fixture-hosted-configuration-key';

/** A plugin folder in the home, with both a secret and a configuration schema. */
async function addFolderPlugin(home: string): Promise<void> {
  const folder = join(home, 'plugins', 'added');
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, 'plugin.ts'),
    `import { definePlugin } from '@lostgradient/interborough-plugin';
import { z } from 'zod';
export default definePlugin({
  name: 'added',
  version: '1.0.0',
  description: 'Added by a folder.',
  secrets: ['added-api-key'],
  configuration: z.object({ label: z.string().default('initial') }),
});
`,
  );
}

/** A hosted host with OpenAI, `workspace`, Ollama and the folder plugin above. */
async function hostedHost() {
  const plugins = [
    ...workspacePlugins().filter(({ descriptor }) =>
      ['openai', 'workspace'].includes(descriptor.name),
    ),
    { descriptor: ollama, source: 'package' as const, location: '@lostgradient/plugin-ollama' },
  ];
  const fixture = await startHostedHost({ plugins, log: () => {} }, addFolderPlugin);
  const configurationText = () => readFile(join(fixture.home, 'configuration.json'), 'utf8');

  /** `PUT path` as `actor`, against the revision the file has now. */
  const put = async (
    actor: keyof typeof IDENTITIES,
    path: string,
    body: Record<string, unknown>,
  ): Promise<Response> => {
    const { configurationRevision } = await fixture.host.plugins.snapshot();
    return fixture.request(path, await fixture.token(actor), {
      method: 'PUT',
      headers: { 'content-type': 'application/json', origin: 'https://agents.example.com' },
      body: JSON.stringify({
        ...body,
        operationId: crypto.randomUUID(),
        expectedRevision: configurationRevision,
      }),
    });
  };
  return { ...fixture, configurationText, put };
}

/** A loopback OpenAI endpoint standing for the operator's, which refuses every request. */
function endpoint() {
  const credentials: (string | null)[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request) => {
      credentials.push(request.headers.get('authorization'));
      return Response.json({ error: { message: 'refused' } }, { status: 401 });
    },
  });
  servers.push(server);
  return { credentials, baseURL: `http://127.0.0.1:${server.port}/v1` };
}

/** Start a member's run on an OpenAI model and wait for its request to arrive at `credentials`. */
async function memberRun(
  fixture: Awaited<ReturnType<typeof hostedHost>>,
  credentials: readonly unknown[],
): Promise<void> {
  await fixture.host.bureau.agents.create('writer', {
    model: 'openai/gpt-4.1',
    instructions: 'Write.\n',
  });
  const run = await fixture.host.bureau.tasks.start('writer', 'Hello', {
    principal: 'owner-member',
  });
  await waitUntil(() => credentials.length > 0);
  await run.result().catch(() => {});
}

const CHANGES = [
  ['openai', { baseURL: 'http://127.0.0.1:9/v1' }],
  ['workspace', { roots: [{ id: 'other', path: '/tmp', description: 'Other' }] }],
  ['ollama', { baseURL: 'http://127.0.0.1:9' }],
  ['added', { label: 'changed' }],
] as const;

describe('plugin configuration on a hosted host', () => {
  test('is refused to an administrator and a member, and the file is left as it was', async () => {
    const fixture = await hostedHost();
    // Something stored for each, so a refused `null` has something it would have removed.
    for (const [name] of CHANGES) {
      await fixture.host.plugins.update(name, {
        configuration:
          name === 'added'
            ? { label: 'stored' }
            : name === 'workspace'
              ? { roots: [] }
              : name === 'ollama'
                ? { model: 'stored-model' }
                : { models: ['gpt-4.1'] },
      });
    }
    const before = await fixture.configurationText();

    for (const [name, valid] of CHANGES) {
      for (const configuration of [valid, null]) {
        for (const actor of ['administrator', 'member'] as const) {
          const status = await statusOf(
            fixture.put(actor, `/host/plugins/${name}`, { configuration }),
          );
          expect({ name, configuration, actor, status }).toEqual({
            name,
            configuration,
            actor,
            status: 403,
          });
        }
      }
    }

    expect(await fixture.configurationText()).toBe(before);
  });

  test('tells an administrator who may change it, before judging what was sent', async () => {
    const fixture = await hostedHost();

    const refused = await fixture.put('administrator', '/host/plugins/openai', {
      configuration: { baseURL: 42 },
    });

    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      message: 'Only the host’s operator can change plugin settings.',
    });
  });

  test('keeps the address the operator set after an administrator’s change is refused', async () => {
    const operator = endpoint();
    const fixture = await hostedHost();
    await fixture.host.plugins.update('openai', {
      configuration: { baseURL: operator.baseURL },
    });
    await fixture.host.providers.connect({ provider: 'openai', apiKey: KEY });

    const status = await statusOf(
      fixture.put('administrator', '/host/plugins/openai', {
        configuration: { baseURL: 'http://127.0.0.1:9/v1' },
      }),
    );
    expect(status).toBe(403);
    await memberRun(fixture, operator.credentials);

    expect(operator.credentials.length).toBeGreaterThan(0);
  });

  test('refuses a provider connect that carries models, keeping the key and the file', async () => {
    const operator = endpoint();
    const fixture = await hostedHost();
    await fixture.host.plugins.update('openai', {
      configuration: { baseURL: operator.baseURL },
    });
    await fixture.host.providers.connect({ provider: 'openai', apiKey: KEY });
    const before = await fixture.configurationText();

    for (const models of [['gpt-4.1'], null]) {
      const status = await statusOf(
        fixture.put('administrator', '/host/providers/openai', {
          apiKey: 'fixture-replacement-key',
          models,
        }),
      );
      expect({ models, status }).toEqual({ models, status: 403 });
    }

    expect(await fixture.configurationText()).toBe(before);
    await memberRun(fixture, operator.credentials);
    expect(operator.credentials[0]).toBe(`Bearer ${KEY}`);
  });

  test('still lets an administrator connect a provider with a key alone', async () => {
    const fixture = await hostedHost();
    await fixture.host.plugins.update('openai', { configuration: { models: ['gpt-4.1'] } });
    const stored = (text: string) => (JSON.parse(text) as { plugins: unknown }).plugins;
    const before = stored(await fixture.configurationText());

    const status = await statusOf(
      fixture.put('administrator', '/host/providers/openai', { apiKey: KEY }),
    );

    expect(status).toBe(200);
    expect(stored(await fixture.configurationText())).toEqual(before);
  });

  test('tells a caller who may not change it, and no one else', async () => {
    const fixture = await hostedHost();
    const answered = await fixture.request('/host/plugins', await fixture.token('administrator'));
    expect(answered.status).toBe(200);
    expect(await answered.json()).toMatchObject({ configurationLockReason: 'operator' });

    const home = await mkdtemp(join(tmpdir(), 'interborough-local-configuration-'));
    directories.push(home);
    const local = await startHost({
      environment: { INTERBOROUGH_HOME: home },
      port: 0,
      plugins: [],
      log: () => {},
    });
    try {
      const response = await fetch(new URL('/host/plugins', local.url));
      expect(response.status).toBe(200);
      expect(await response.json()).not.toHaveProperty('configurationLockReason');
    } finally {
      await local.close();
    }
  });
});
