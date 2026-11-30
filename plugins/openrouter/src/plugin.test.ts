import { createPluginTestHost } from '@lostgradient/bureau/testing';
import { pluginContract } from '@lostgradient/interborough-plugin/testing';
import { openRouterSeedRows } from '@lostgradient/operative-openrouter';
import { afterEach, describe, expect, test } from 'bun:test';

import plugin, {
  createOpenRouterPlugin,
  OPENROUTER_API_KEY_SECRET,
  OPENROUTER_CATALOG_TIMEOUT_MILLISECONDS,
} from './plugin.ts';

pluginContract(plugin, { createHost: createPluginTestHost });

/** One record of OpenRouter's `/models` list that yields a row. */
function record(id: string) {
  return {
    id,
    context_length: 100_000,
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    pricing: { prompt: '0.000001', completion: '0.000002' },
    supported_parameters: ['tools'],
  };
}

const seedModels = openRouterSeedRows().map((row) => row.model);

/** A live list: three models OpenRouter lists first, then two seed models, out of seed order. */
const liveIds = ['zeta/first', 'alpha/second', seedModels[2]!, seedModels[0]!, 'beta/third'];

const withKey = { get: async () => 'sk-or-test' };
const withoutKey = { get: async () => undefined };

function context(secrets: { get: () => Promise<string | undefined> }, configuration = {}) {
  return { secrets, configuration: plugin.configuration!.parse(configuration) } as never;
}

/** The address a `fetch` was called with. */
function addressOf(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}

function liveFetch(ids: readonly string[]) {
  const calls: string[] = [];
  const fetch = (async (input: RequestInfo | URL) => {
    calls.push(addressOf(input));
    return Response.json({ data: ids.map(record) });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

/** A `fetch` that refuses every request, and counts them: a catch in the code under test cannot hide a call. */
function refusingFetch() {
  const calls: string[] = [];
  const fetch = (async (input: RequestInfo | URL) => {
    calls.push(addressOf(input));
    throw new Error('no request was expected');
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

const realTimeout = AbortSignal.timeout;
afterEach(() => {
  AbortSignal.timeout = realTimeout;
});

describe('the openrouter plugin', () => {
  test('is titled OpenRouter and declares the openrouter API key as its one secret', () => {
    expect(plugin.name).toBe('openrouter');
    expect(plugin.title).toBe('OpenRouter');
    expect(plugin.secrets).toEqual([OPENROUTER_API_KEY_SECRET]);
    expect(OPENROUTER_API_KEY_SECRET).toBe('openrouter-api-key');
  });

  test('takes an allowlist and a data-collection policy, defaulting to deny, and nothing else', () => {
    const schema = plugin.configuration!;
    expect(schema.parse({})).toEqual({ dataCollection: 'deny' });
    expect(schema.parse({ dataCollection: 'allow' }).dataCollection).toBe('allow');
    expect(schema.safeParse({ dataCollection: 'maybe' }).success).toBe(false);
    expect(schema.safeParse({ models: ['a/b'] }).success).toBe(true);
    expect(schema.safeParse({ models: [] }).success).toBe(false);
    expect(schema.safeParse({ other: 1 }).success).toBe(false);
  });

  test('without a key contributes the seed rows and makes no network request', async () => {
    const { fetch, calls } = refusingFetch();
    const result = await createOpenRouterPlugin({ fetch }).setup?.(context(withoutKey));
    expect(calls).toEqual([]);
    expect(result?.providers?.map((provider) => provider.name)).toEqual(['openrouter']);
    expect(result?.providers?.[0]?.rows?.map((row) => row.model)).toEqual(seedModels);
  });

  test('with a key reads the live list and puts the seed models first, in seed order', async () => {
    const { fetch, calls } = liveFetch(liveIds);
    const result = await createOpenRouterPlugin({ fetch }).setup?.(context(withKey));
    expect(calls).toEqual(['https://openrouter.ai/api/v1/models']);
    const models = result?.providers?.[0]?.rows?.map((row) => row.model);
    expect(models).toEqual([
      seedModels[0]!,
      seedModels[2]!,
      'zeta/first',
      'alpha/second',
      'beta/third',
    ]);
    expect(result?.providers?.[0]?.rows?.every((row) => row.source === 'provider-reported')).toBe(
      true,
    );
  });

  test('bounds the live read by the exported timeout', async () => {
    expect(OPENROUTER_CATALOG_TIMEOUT_MILLISECONDS).toBe(5000);
    const requested: number[] = [];
    AbortSignal.timeout = (milliseconds: number) => {
      requested.push(milliseconds);
      return realTimeout.call(AbortSignal, milliseconds);
    };
    await createOpenRouterPlugin({ fetch: liveFetch(liveIds).fetch }).setup?.(context(withKey));
    expect(requested).toEqual([OPENROUTER_CATALOG_TIMEOUT_MILLISECONDS]);
  });

  test('settles for the seed rows, with no problem, when the read fails', async () => {
    const { fetch, calls } = refusingFetch();
    const result = await createOpenRouterPlugin({ fetch }).setup?.(context(withKey));
    expect(calls).toEqual(['https://openrouter.ai/api/v1/models']);
    expect(result?.providers?.[0]?.rows?.map((row) => row.model)).toEqual(seedModels);
  });

  test('settles for the seed rows when the read never settles and the signal aborts', async () => {
    const aborted = new AbortController();
    aborted.abort();
    AbortSignal.timeout = () => aborted.signal;
    const neverSettles = (() =>
      new Promise<Response>(() => {})) as unknown as typeof globalThis.fetch;
    const result = await createOpenRouterPlugin({ fetch: neverSettles }).setup?.(context(withKey));
    expect(result?.providers?.[0]?.rows?.map((row) => row.model)).toEqual(seedModels);
  });

  test('contributes the whole catalog whatever the allowlist says, for the host to filter', async () => {
    const { fetch } = liveFetch(liveIds);
    const plain = await createOpenRouterPlugin({ fetch }).setup?.(context(withKey));
    const listed = await createOpenRouterPlugin({ fetch }).setup?.(
      context(withKey, { models: ['beta/third'] }),
    );
    expect(listed?.providers?.[0]?.rows?.map((row) => row.model)).toEqual(
      plain?.providers?.[0]?.rows?.map((row) => row.model),
    );
    expect(listed?.providers?.[0]?.rows).toHaveLength(liveIds.length);
  });
});
