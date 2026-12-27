/**
 * COR-2861 — the OpenRouter plugin in the host. Without a key the plugin needs setup and the host
 * makes no request; with the key saved at startup the catalog is OpenRouter's list, read through an
 * injected `fetch`. A reference with a second `/` (`openrouter/anthropic/claude-sonnet-4.5`) still
 * names its row after a restart over the same Bungalow, and a run on an OpenRouter row records the
 * cost OpenRouter reports. No test here reaches the network: the list and the model client are
 * stubs.
 */
import { principalFromUnauthenticatedLocal } from '@lostgradient/backchannel';
import { openBungalow } from '@lostgradient/bungalow';
import { createDemoPlugin } from '@lostgradient/plugin-demo';
import { createOpenRouterPlugin } from '@lostgradient/plugin-openrouter';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { enableDemoPlugin } from './demo-plugin-home.ts';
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

/** The address a `fetch` was called with. */
function addressOf(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}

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
    requested.push(addressOf(input));
    return Response.json({ data: ids.map(record) });
  }) as typeof globalThis.fetch;
  return { fetch, requested };
}

/** A `fetch` that refuses every request, and counts them: a catch under the plugin cannot hide a call. */
function noNetwork() {
  const requested: string[] = [];
  const fetch = (async (input: RequestInfo | URL) => {
    requested.push(addressOf(input));
    throw new Error('This test must not reach the network.');
  }) as unknown as typeof globalThis.fetch;
  return { fetch, requested };
}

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

/**
 * A client that asks for `demo:lookup-order` on its first request, and says it is done on the one
 * that follows the tool's answer, noting the model each request asked for.
 */
function toolCallingClient() {
  const models: string[] = [];
  const client = {
    chat: {
      completions: {
        create: async (request: unknown) => {
          const body = request as {
            model: string;
            messages: { role: string }[];
            tools?: { function: { name: string } }[];
          };
          models.push(body.model);
          const afterTool = body.messages.at(-1)?.role === 'tool';
          const message = afterTool
            ? { role: 'assistant', content: 'Looked it up.' }
            : {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: {
                      name: body.tools?.[0]?.function.name ?? 'demo:lookup-order',
                      arguments: JSON.stringify({ orderId: 'order-1001' }),
                    },
                  },
                ],
              };
          return {
            id: `completion-${String(models.length)}`,
            model: body.model,
            choices: [{ index: 0, message, finish_reason: afterTool ? 'stop' : 'tool_calls' }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          };
        },
      },
    },
  };
  return { models, client };
}

async function prepareHome(
  agent: string | undefined,
  withKey = false,
  models?: readonly string[],
): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'interborough-openrouter-'));
  homes.push(home);
  await initializeWorkspaceHome(home);
  if (models !== undefined) {
    await writeFile(
      join(home, 'configuration.json'),
      JSON.stringify({ plugins: { openrouter: { configuration: { models } } } }),
    );
  }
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
  return workspacePlugins().map((entry) => {
    if (entry.descriptor.name === 'openrouter') {
      return { ...entry, descriptor: createOpenRouterPlugin(options) };
    }
    // The demo plugin without its seeding step, for the agent that needs its tool.
    if (entry.descriptor.name === 'demo') {
      return { ...entry, descriptor: createDemoPlugin({ seedOnStart: false }) };
    }
    return entry;
  });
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
    plugins: {
      descriptor: { name: string };
      status: string;
      secrets: unknown[];
      problems: { code: string; field?: string }[];
    }[];
  };
  return body.plugins.find((plugin) => plugin.descriptor.name === 'openrouter');
}

describe('the openrouter plugin in the host', () => {
  test('needs setup without a key, offers its seed rows as unavailable, and reads no list', async () => {
    const home = await prepareHome(undefined);
    const { fetch, requested } = noNetwork();
    const host = await startAt(home, { fetch });

    expect(requested).toEqual([]);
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

describe('the allowlist of the openrouter plugin in the host', () => {
  test('offers only the listed rows of the live list', async () => {
    const home = await prepareHome(undefined, true, [MODEL]);
    const host = await startAt(home, { fetch: liveList().fetch });

    expect(await pluginStatus(host)).toMatchObject({ status: 'running' });
    expect(openRouterRows(host).map((row) => row.model)).toEqual([MODEL]);
  });

  test('offers the whole catalog once the allowlist is removed, with no restart', async () => {
    const home = await prepareHome(undefined, true, [MODEL]);
    const host = await startAt(home, { fetch: liveList().fetch });
    expect(openRouterRows(host).map((row) => row.model)).toEqual([MODEL]);

    const snapshot = await host.providers.snapshot();
    const response = await fetch(new URL('/host/providers/openrouter', host.url), {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        apiKey: KEY,
        models: null,
        operationId: crypto.randomUUID(),
        expectedRevision: snapshot.configurationRevision,
      }),
    });

    expect(response.status).toBe(200);
    // The llama model is a seed model, so it leads.
    expect(openRouterRows(host).map((row) => row.model)).toEqual([
      'meta-llama/llama-3.3-70b-instruct',
      MODEL,
    ]);
  });

  // The host's own rule for every provider (`selectCatalogRows`): an entry that matches no row skips
  // the plugin with a `configuration-invalid` problem that names it.
  test('skips the plugin, naming the entry, when a listed ID has no row', async () => {
    const home = await prepareHome(undefined, true, [MODEL, 'no/such-model']);
    const host = await startAt(home, { fetch: liveList().fetch });

    expect(await pluginStatus(host)).toMatchObject({
      status: 'skipped',
      problems: [{ code: 'configuration-invalid', field: 'models[1]' }],
    });
  });

  test('skips the plugin the same way when the live list could not be read and the entry is not a seed model', async () => {
    const home = await prepareHome(undefined, true, [MODEL]);
    const { fetch, requested } = noNetwork();
    const host = await startAt(home, { fetch });

    expect(requested).toEqual(['https://openrouter.ai/api/v1/models']);
    expect(await pluginStatus(host)).toMatchObject({
      status: 'skipped',
      problems: [{ code: 'configuration-invalid', field: 'models[0]' }],
    });
  });

  test('loads with the seed rows and no problem when the live list could not be read and nothing is listed', async () => {
    const home = await prepareHome(undefined, true);
    const host = await startAt(home, { fetch: noNetwork().fetch });

    expect(await pluginStatus(host)).toMatchObject({ status: 'running', problems: [] });
    expect(openRouterRows(host).length).toBeGreaterThan(0);
  });
});

describe('a run parked on an approval', () => {
  const PARKING_AGENT = `---\nname: Router\nmodel: ${REFERENCE}\ntools: [demo:lookup-order]\napprovals:\n  "demo:lookup-order": always\n---\nLook the order up.\n`;

  test('is decided after a restart over the same Bungalow, on an agent that names an OpenRouter row', async () => {
    const home = await prepareHome(PARKING_AGENT, true);
    await enableDemoPlugin(home);
    const { fetch } = liveList();
    const replies = toolCallingClient();
    const first = await startAt(home, { fetch, client: replies.client as never });

    const task = await first.bureau.tasks.start('router', 'Find order order-1001.', {
      principal: OWNER,
    });
    await waitUntil(() => first.bureau.reviews.list().some((review) => review.runId === task.id), {
      message: 'the approval before the restart',
    });
    expect(replies.models).toEqual([MODEL]);
    await first.close();
    hosts.splice(hosts.indexOf(first), 1);

    const second = await startAt(home, { fetch, client: replies.client as never });
    await waitUntil(() => second.bureau.reviews.list().some((review) => review.runId === task.id), {
      message: 'the approval after the restart',
    });
    const review = second.bureau.reviews.list().find((candidate) => candidate.runId === task.id);
    const outcome = await second.bureau.reviews.resolve({
      id: review!.id,
      decision: 'approve',
      principal: OWNER,
      reviewer: principalFromUnauthenticatedLocal(),
    });

    // The approval a run parked on before the restart is decided after it, and the tool runs. The
    // run ended at the approval, so no further model call follows: the pin a run records and
    // resolves again is checked in `packages/bureau` (`agent-file-catalog-nested-model.test.ts`).
    expect(outcome).toMatchObject({ decision: 'approve', result: { outcome: 'success' } });
    expect(review).toMatchObject({ agentName: 'router' });
    expect(replies.models).toEqual([MODEL]);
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
    const firstOutcome = await first.bureau.tasks.wait(task.id);
    expect(firstOutcome?.status).toBe('completed');
    expect(replies.models).toEqual([MODEL]);
    await first.close();
    hosts.splice(hosts.indexOf(first), 1);

    const second = await startAt(home, { fetch, client: replies.client as never });
    expect(second.bureau.agents.list().find((listing) => listing.id === 'router')).toMatchObject({
      state: 'ready',
    });
    const session = await second.bureau.contexts.get(task.contextId);
    expect(session?.agentName).toBe('router');
    // The same session goes on, on the same model.
    const again = await second.bureau.tasks.start('router', 'Again.', {
      principal: OWNER,
      contextId: task.contextId,
    });
    const againOutcome = await second.bureau.tasks.wait(again.id);
    expect(againOutcome?.status).toBe('completed');
    expect(replies.models).toEqual([MODEL, MODEL]);
  });

  test('returns the cost OpenRouter reported as the run’s cost', async () => {
    const home = await prepareHome(AGENT, true);
    const { fetch } = liveList();
    const replies = answeringClient(0.0123);
    const host = await startAt(home, { fetch, client: replies.client as never });

    const task = await host.bureau.tasks.start('router', 'Hello.', { principal: OWNER });
    const outcome = await host.bureau.tasks.wait(task.id);
    expect(outcome?.status).toBe('completed');

    // Read once everything the Bureau wrote for the task has landed.
    await host.bureau.internals.whenTaskRecorded(task.id);
    await host.bureau.internals.taskRegistry.flush();
    const view = await host.bureau.tasks.get(task.id);
    expect(view?.usage?.costUsd).toBeCloseTo(0.0123, 10);
  });
});
