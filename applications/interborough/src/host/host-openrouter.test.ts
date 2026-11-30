/**
 * COR-2861 — the OpenRouter plugin in the host. Without a key the plugin needs setup and the host
 * makes no request; with the key saved at startup the catalog is OpenRouter's list, read through an
 * injected `fetch`. A reference with a second `/` (`openrouter/anthropic/claude-sonnet-4.5`) still
 * names its row after a restart over the same Bungalow, and a run on an OpenRouter row records the
 * cost OpenRouter reports. No test here reaches the network: the list and the model client are
 * stubs.
 */
import { openBungalow } from '@lostgradient/bungalow';
import { createOpenRouterPlugin } from '@lostgradient/plugin-openrouter';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startHost, type Host } from './host.ts';
import { workspacePlugins } from './plugins.ts';
import { initializeWorkspaceHome } from './workspace-home.test-support.ts';

const REFERENCE = 'openrouter/anthropic/claude-sonnet-4.5';
const MODEL = 'anthropic/claude-sonnet-4.5';
const KEY = 'sk-or-fixture-key-7c1d';
const OWNER = 'anonymous:local';
const AGENT = `---\nname: Router\nmodel: ${REFERENCE}\n---\nAnswer briefly.\n`;

const homes: string[] = [];
const hosts: Host[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

/** One record of OpenRouter's `/models` list that yields a row. */
function record(id: string) {
  return {
    id,
    context_length: 200_000,
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    pricing: { prompt: '0.000003', completion: '0.000015' },
    supported_parameters: ['tools'],
  };
}

/** The `fetch` of the plugin: a stub list, and a record of the addresses it was asked for. */
function liveList(ids: readonly string[] = [MODEL, 'meta-llama/llama-3.3-70b-instruct']) {
  const requested: string[] = [];
  const fetch = (async (input: RequestInfo | URL) => {
    requested.push(String(input));
    return Response.json({ data: ids.map(record) });
  }) as typeof globalThis.fetch;
  return { fetch, requested };
}

const noNetwork = (async () => {
  throw new Error('This test must not reach the network.');
}) as unknown as typeof globalThis.fetch;

/** A client that answers every request at once, reporting `cost` as its price, and notes the model asked for. */
function answeringClient(cost: number | undefined) {
  const models: string[] = [];
  const client = {
    chat: {
      completions: {
        create: async (request: unknown) => {
          const { model } = request as { model: string };
          models.push(model);
          return {
            id: `completion-${String(models.length)}`,
            model,
            choices: [
              { index: 0, message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' },
            ],
            usage: {
              prompt_tokens: 10,
              completion_tokens: 5,
              total_tokens: 15,
              ...(cost === undefined ? {} : { cost }),
            },
          };
        },
      },
    },
  };
  return { models, client };
}

async function prepareHome(agent: string | undefined, withKey = false): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'interborough-openrouter-'));
  homes.push(home);
  await initializeWorkspaceHome(home);
  if (withKey) {
    // The key a remote deployment sets as `INTERBOROUGH_SECRET_OPENROUTER_API_KEY` is this secret.
    const bungalow = await openBungalow({
      name: 'interborough',
      environment: { INTERBOROUGH_HOME: home },
    });
    try {
      await bungalow.deploymentSecrets.write('openrouter-api-key', KEY);
    } finally {
      bungalow.close();
    }
  }
  if (agent !== undefined) {
    await mkdir(join(home, 'agents'), { recursive: true });
    await writeFile(join(home, 'agents', 'router.md'), agent);
  }
  return home;
}

/** The workspace's plugins with OpenRouter built over a stub list and a stub client. */
function pluginsWith(options: Parameters<typeof createOpenRouterPlugin>[0]) {
  return workspacePlugins().map((entry) =>
    entry.descriptor.name === 'openrouter'
      ? { ...entry, descriptor: createOpenRouterPlugin(options) }
      : entry,
  );
}

async function startAt(
  home: string,
  options: Parameters<typeof createOpenRouterPlugin>[0],
): Promise<Host> {
  const host = await startHost({
    environment: { INTERBOROUGH_HOME: home },
    port: 0,
    plugins: pluginsWith(options),
  });
  hosts.push(host);
  return host;
}

function openRouterRows(host: Host) {
  return host.bureau.models.catalog().descriptors.filter((row) => row.provider === 'openrouter');
}

async function pluginStatus(host: Host) {
  const response = await fetch(new URL('/host/plugins', host.url));
  const body = (await response.json()) as {
    plugins: { descriptor: { name: string }; status: string; secrets: unknown[] }[];
  };
  return body.plugins.find((plugin) => plugin.descriptor.name === 'openrouter');
}

describe('the openrouter plugin in the host', () => {
  test('needs setup without a key, offers its seed rows as unavailable, and reads no list', async () => {
    const home = await prepareHome(undefined);
    const host = await startAt(home, { fetch: noNetwork });

    expect(await pluginStatus(host)).toMatchObject({
      status: 'needs-setup',
      secrets: [{ key: 'openrouter-api-key', set: false }],
    });
    const rows = openRouterRows(host);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.availability === 'unavailable')).toBe(true);
  });

  test('is shipped with the workspace plugins', () => {
    expect(
      workspacePlugins().find((entry) => entry.descriptor.name === 'openrouter'),
    ).toMatchObject({ source: 'package', location: '@lostgradient/plugin-openrouter' });
  });

  test('runs with its key set at startup and offers the live list', async () => {
    const home = await prepareHome(undefined, true);
    const { fetch, requested } = liveList(['zeta/first', MODEL]);
    const host = await startAt(home, { fetch });

    expect(requested).toEqual(['https://openrouter.ai/api/v1/models']);
    expect(await pluginStatus(host)).toMatchObject({ status: 'running' });
    const rows = openRouterRows(host);
    expect(rows.map((row) => row.model)).toEqual(['zeta/first', MODEL]);
    expect(rows.every((row) => row.availability !== 'unavailable')).toBe(true);
  });
});

describe('a run on an OpenRouter row', () => {
  test('keeps naming its row, slash and all, after a restart over the same Bungalow', async () => {
    const home = await prepareHome(AGENT, true);
    const { fetch } = liveList();
    const replies = answeringClient(undefined);
    const first = await startAt(home, { fetch, client: replies.client as never });
    expect(first.bureau.agents.list().find((listing) => listing.id === 'router')).toMatchObject({
      state: 'ready',
    });

    const task = await first.bureau.tasks.start('router', 'Hello.', { principal: OWNER });
    expect((await first.bureau.tasks.wait(task.id))?.status).toBe('completed');
    expect(replies.models).toEqual([MODEL]);
    await first.close();
    hosts.splice(hosts.indexOf(first), 1);

    const second = await startAt(home, { fetch, client: replies.client as never });
    expect(second.bureau.agents.list().find((listing) => listing.id === 'router')).toMatchObject({
      state: 'ready',
    });
    expect((await second.bureau.contexts.get(task.contextId))?.agentName).toBe('router');
    // The same session goes on, on the same model.
    const again = await second.bureau.tasks.start('router', 'Again.', {
      principal: OWNER,
      contextId: task.contextId,
    });
    expect((await second.bureau.tasks.wait(again.id))?.status).toBe('completed');
    expect(replies.models).toEqual([MODEL, MODEL]);
  });

  test('returns the cost OpenRouter reported as the run’s cost', async () => {
    const home = await prepareHome(AGENT, true);
    const { fetch } = liveList();
    const replies = answeringClient(0.0123);
    const host = await startAt(home, { fetch, client: replies.client as never });

    const task = await host.bureau.tasks.start('router', 'Hello.', { principal: OWNER });
    expect((await host.bureau.tasks.wait(task.id))?.status).toBe('completed');

    const view = await host.bureau.tasks.get(task.id);
    expect(view?.usage?.costUsd).toBeCloseTo(0.0123, 10);
  });
});
