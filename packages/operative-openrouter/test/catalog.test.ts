/** `fetchOpenRouterRows` (AC7) and `openRouterSeedRows` (AC8). */
import { describe, expect, it } from 'bun:test';

import {
  fetchOpenRouterRows,
  OpenRouterCatalogError,
  openRouterRowsFromModels,
  openRouterSeedRows,
  type OpenRouterCatalogFailure,
} from '../src/index.ts';
import { OPENROUTER_SEED_RECORDS } from '../src/openrouter-seed.ts';
import recorded from '../src/test/openrouter-models-response.json' with { type: 'json' };
import zdrRecording from '../src/test/openrouter-zdr-response.json' with { type: 'json' };

const recordedRows = openRouterRowsFromModels(recorded).rows;
const seedModels = openRouterSeedRows().map((row) => row.model);

/** The seed rows with the fields that vary between two builds removed. */
function stable(rows: readonly { freshness: string }[]) {
  return rows.map(({ freshness: _freshness, ...row }) => row);
}

function modelList(): Response {
  return Response.json(recorded);
}

describe('fetchOpenRouterRows', () => {
  it('fetches /api/v1/models without a key and returns the live rows', async () => {
    const requests: Array<{ url: string; headers: Headers }> = [];
    const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push({ url: request.url, headers: request.headers });
      return modelList();
    };

    const rows = await fetchOpenRouterRows({ fetch });

    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe('https://openrouter.ai/api/v1/models');
    expect(requests[0]!.headers.has('authorization')).toBe(false);
    expect(stable(rows)).toEqual(stable(recordedRows));
    expect(rows.every((row) => row.source === 'provider-reported')).toBe(true);
  });

  const fallbacks: Array<[string, () => Promise<Response>]> = [
    ['the request fails', () => Promise.reject(new TypeError('fetch failed'))],
    ['the status is not a success', async () => new Response('down', { status: 503 })],
    ['the body is not JSON', async () => new Response('<html>', { status: 200 })],
    ['the body is not a model list', async () => Response.json({ error: 'nope' })],
    ['the body is null', async () => Response.json(null)],
    ['the list is not an array', async () => Response.json({ data: {} })],
  ];
  for (const [name, respond] of fallbacks) {
    it(`returns the seed rows when ${name}`, async () => {
      const rows = await fetchOpenRouterRows({ fetch: respond });

      expect(stable(rows)).toEqual(stable(openRouterSeedRows()));
      expect(rows.every((row) => row.source === 'static')).toBe(true);
    });
  }

  it('returns the seed rows, without a request, when the signal is already aborted', async () => {
    let requests = 0;
    const fetch = async () => {
      requests += 1;
      return modelList();
    };

    const rows = await fetchOpenRouterRows({ fetch, signal: AbortSignal.abort() });

    expect(requests).toBe(0);
    expect(stable(rows)).toEqual(stable(openRouterSeedRows()));
  });

  it('returns the seed rows when the signal aborts a request that never settles', async () => {
    const controller = new AbortController();
    let started!: () => void;
    const requested = new Promise<void>((resolve) => {
      started = resolve;
    });
    // Ignores the signal on purpose: the function must end the wait itself.
    const fetch = () => {
      started();
      return new Promise<Response>(() => {});
    };

    const pending = fetchOpenRouterRows({ fetch, signal: controller.signal });
    await requested;
    controller.abort();
    const rows = await pending;

    expect(stable(rows)).toEqual(stable(openRouterSeedRows()));
  });

  it('returns the seed rows when the signal aborts while the body is being read', async () => {
    const controller = new AbortController();
    let reading!: () => void;
    const started = new Promise<void>((resolve) => {
      reading = resolve;
    });
    const fetch = async () => {
      const response = modelList();
      response.json = () => {
        reading();
        return new Promise(() => {});
      };
      return response;
    };

    const pending = fetchOpenRouterRows({ fetch, signal: controller.signal });
    await started;
    controller.abort();

    expect(stable(await pending)).toEqual(stable(openRouterSeedRows()));
  });

  it('passes its signal to fetch and leaves no abort listener behind', async () => {
    const controller = new AbortController();
    let seen: AbortSignal | null | undefined;
    const fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen = init?.signal;
      return modelList();
    };
    const added: string[] = [];
    const removed: string[] = [];
    const add = controller.signal.addEventListener.bind(controller.signal);
    const remove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.addEventListener = ((type: string, ...rest: [never]) => {
      added.push(type);
      add(type, ...rest);
    }) as typeof controller.signal.addEventListener;
    controller.signal.removeEventListener = ((type: string, ...rest: [never]) => {
      removed.push(type);
      remove(type, ...rest);
    }) as typeof controller.signal.removeEventListener;

    await fetchOpenRouterRows({ fetch, signal: controller.signal });

    expect(seen).toBe(controller.signal);
    expect(added).toEqual(['abort']);
    expect(removed).toEqual(['abort']);
  });
});

/** A `fetch` serving the trimmed recordings of the model list and the zero-data-retention list. */
function lists(endpoints: () => Response | Promise<Response>, models?: () => Response) {
  const requests: Array<{ url: string; headers: Headers }> = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push({ url: request.url, headers: request.headers });
    if (request.url.endsWith('/endpoints/zdr')) return endpoints();
    return models?.() ?? Response.json(zdrRecording.models);
  };
  return { requests, fetch };
}

const recordedEndpoints = () => Response.json(zdrRecording.endpoints);

/** A well-formed endpoint record that keeps nothing, with `fields` over it. */
function endpoint(model: string, fields: Record<string, unknown> = {}) {
  return {
    model_id: model,
    supported_parameters: ['tools'],
    safety_retention: false,
    context_length: 1000,
    max_completion_tokens: 100,
    pricing: { prompt: '0.000001', completion: '0.000002' },
    ...fields,
  };
}

/** A model list record for `id`, priced and sized unlike any endpoint. */
function listed(id: string) {
  return {
    id,
    context_length: 9_999_999,
    pricing: { prompt: '0.0000001', completion: '0.0000001' },
    architecture: { input_modalities: ['text', 'file'], output_modalities: ['text'] },
    supported_parameters: ['tools', 'structured_outputs'],
  };
}

async function catalogError(run: () => Promise<unknown>): Promise<OpenRouterCatalogError> {
  const error = await run().then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(OpenRouterCatalogError);
  return error as OpenRouterCatalogError;
}

describe('fetchOpenRouterRows with zdr', () => {
  it('lists only models with an endpoint that keeps nothing, from both public lists', async () => {
    const { requests, fetch } = lists(recordedEndpoints);

    const rows = await fetchOpenRouterRows({ fetch, zdr: true });

    // gpt-6.3-astra has only Safety Retention endpoints, and claude-opus-5.6 none on the list.
    expect(rows.map((row) => row.model)).toEqual(['z-ai/glm-5', 'z-ai/glm-5.4', 'tencent/hy4']);
    expect(requests.map((request) => request.url).toSorted()).toEqual([
      'https://openrouter.ai/api/v1/endpoints/zdr',
      'https://openrouter.ai/api/v1/models',
    ]);
    expect(requests.some((request) => request.headers.has('authorization'))).toBe(false);
    expect(Object.isFrozen(rows)).toBe(true);
    expect(rows.every((row) => Object.isFrozen(row))).toBe(true);
  });

  it('reads tool and structured-output support from those endpoints alone', async () => {
    const { fetch } = lists(recordedEndpoints);
    const all = openRouterRowsFromModels(zdrRecording.models).rows;

    const [glm, full] = await fetchOpenRouterRows({ fetch, zdr: true });

    // The model record says glm-5 takes structured output; only an endpoint that keeps data does.
    expect(all.find((row) => row.model === 'z-ai/glm-5')!.structuredOutput).toBe(true);
    expect(glm!.structuredOutput).toBe(false);
    expect(glm!.tools).toBe(true);
    expect(full).toMatchObject({ tools: true, parallelTools: true, structuredOutput: true });
  });

  it('gives no tool support the model record alone claims', async () => {
    const { fetch } = lists(() =>
      Response.json({ data: [endpoint('z-ai/glm-5.4', { supported_parameters: [] })] }),
    );

    const [row] = await fetchOpenRouterRows({ fetch, zdr: true });

    expect(row).toMatchObject({ tools: false, parallelTools: false, structuredOutput: false });
  });

  it('takes the price of the cheapest qualifying endpoint, not the model list price', async () => {
    const { fetch } = lists(recordedEndpoints);
    const all = openRouterRowsFromModels(zdrRecording.models).rows;

    const rows = await fetchOpenRouterRows({ fetch, zdr: true });

    const hy4 = rows.find((row) => row.model === 'tencent/hy4')!;
    expect(all.find((row) => row.model === 'tencent/hy4')!.pricing!.inputPerMillionTokens).toBe(
      0.417,
    );
    expect(hy4.pricing).toMatchObject({
      inputPerMillionTokens: 0.834,
      outputPerMillionTokens: 2.501,
    });
    expect(hy4.maxOutputTokens).toBe(64_000);
    expect(rows[0]!.contextWindowTokens).toBe(202_752);
  });

  it('gives the limits every qualifying endpoint has, and ignores the others', async () => {
    const { fetch } = lists(
      () =>
        Response.json({
          data: [
            endpoint('a/model', { context_length: 800, max_completion_tokens: null }),
            endpoint('a/model', {
              context_length: 900,
              max_completion_tokens: 700,
              pricing: { prompt: '0.000003', completion: '0' },
            }),
            endpoint('a/model', {
              safety_retention: true,
              context_length: 10,
              pricing: { prompt: '0', completion: '0' },
            }),
          ],
        }),
      () => Response.json({ data: [listed('a/model')] }),
    );

    const [row] = await fetchOpenRouterRows({ fetch, zdr: true });

    expect(row).toMatchObject({ contextWindowTokens: 800, maxOutputTokens: 700 });
    expect(row!.pricing).toMatchObject({ inputPerMillionTokens: 1, outputPerMillionTokens: 2 });
    expect(row!.modalities.document.input).toBe(false);
    expect(row!.mimeFamilies).toEqual(['text', 'image']);
  });

  it('never lists a model a zero-data-retention request refuses', async () => {
    const refused = ['a/model:online', 'a/model:tee', 'openrouter/fusion', 'typesafe/jev-router'];
    const models = ['a/model', 'a/model:free', ...refused];
    const { fetch } = lists(
      () => Response.json({ data: models.map((model) => endpoint(model)) }),
      () => Response.json({ data: models.map((model) => listed(model)) }),
    );

    const rows = await fetchOpenRouterRows({ fetch, zdr: true });

    expect(rows.map((row) => row.model)).toEqual(['a/model', 'a/model:free']);
  });

  it('leaves out a model whose records do not say they keep nothing', async () => {
    const { fetch } = lists(() =>
      Response.json({
        data: [
          endpoint('z-ai/glm-5'),
          endpoint('z-ai/glm-5.4', { safety_retention: undefined }),
          endpoint('z-ai/glm-5.4', { safety_retention: 'false' }),
          endpoint('z-ai/glm-5.4', { supported_parameters: undefined }),
          endpoint('z-ai/glm-5.4', { context_length: undefined }),
          endpoint('z-ai/glm-5.4', { pricing: { prompt: '-1', completion: '0' } }),
          null,
        ],
      }),
    );

    const rows = await fetchOpenRouterRows({ fetch, zdr: true });

    expect(rows.map((row) => row.model)).toEqual(['z-ai/glm-5']);
  });

  const TEXT = 'do-not-repeat';
  const failures: Array<[string, OpenRouterCatalogFailure, () => Response | Promise<Response>]> = [
    ['the request fails', 'request-failed', () => Promise.reject(new TypeError(TEXT))],
    ['the status is not a success', 'request-failed', () => new Response(TEXT, { status: 503 })],
    ['the body is not JSON', 'malformed-response', () => new Response(TEXT)],
    ['there is no body', 'malformed-response', () => new Response(null)],
    ['the body is null', 'malformed-response', () => Response.json(null)],
    ['the list is not an array', 'malformed-response', () => Response.json({ data: { TEXT } })],
    ['the list is empty', 'malformed-response', () => Response.json({ data: [] })],
    ['no record is well formed', 'malformed-response', () => Response.json({ data: [TEXT] })],
    [
      'the body passes the size bound',
      'response-too-large',
      () => new Response(new Uint8Array(16 * 1024 * 1024 + 1)),
    ],
  ];
  for (const [name, reason, respond] of failures) {
    it(`throws a typed error and no rows when ${name}`, async () => {
      const error = await catalogError(() =>
        fetchOpenRouterRows({ fetch: lists(respond).fetch, zdr: true }),
      );

      expect(error.reason).toBe(reason);
      expect(error.cause).toBeUndefined();
      expect(error.message).not.toContain(TEXT);
    });
  }

  it('throws, without the seed rows, when the model list cannot be read', async () => {
    for (const models of [
      () => new Response('down', { status: 503 }),
      () => Response.json({ error: 'nope' }),
      () => Response.json({ data: [] }),
      () => Response.json({ data: [{ id: 'a/model' }] }),
    ]) {
      const { fetch } = lists(recordedEndpoints, models);

      await catalogError(() => fetchOpenRouterRows({ fetch, zdr: true }));
    }
  });

  it('throws without a request when the signal is already aborted', async () => {
    const { requests, fetch } = lists(recordedEndpoints);

    const error = await catalogError(() =>
      fetchOpenRouterRows({ fetch, zdr: true, signal: AbortSignal.abort() }),
    );

    expect(error.reason).toBe('aborted');
    expect(requests).toEqual([]);
  });

  it('throws when the signal aborts a request that never settles', async () => {
    const controller = new AbortController();
    let started!: () => void;
    const requested = new Promise<void>((resolve) => {
      started = resolve;
    });
    const fetch = () => {
      started();
      return new Promise<Response>(() => {});
    };

    const pending = catalogError(() =>
      fetchOpenRouterRows({ fetch, zdr: true, signal: controller.signal }),
    );
    await requested;
    controller.abort();

    const error = await pending;
    expect(error.reason).toBe('aborted');
  });

  it('treats a malformed zdr as required', async () => {
    const { fetch } = lists(() => new Response('down', { status: 503 }));

    await catalogError(() => fetchOpenRouterRows({ fetch, zdr: 'false' as unknown as boolean }));
  });
});

describe('openRouterSeedRows', () => {
  it('builds every row from a record that deep-equals the record with the same id in the recording', () => {
    const recordedById = new Map(
      (recorded.data as Array<{ id: string }>).map((record) => [record.id, record]),
    );

    expect(OPENROUTER_SEED_RECORDS.length).toBeGreaterThan(0);
    for (const record of OPENROUTER_SEED_RECORDS as Array<{ id: string }>) {
      expect(recordedById.has(record.id)).toBe(true);
      expect(record).toEqual(recordedById.get(record.id)!);
    }
    expect(seedModels).toEqual((OPENROUTER_SEED_RECORDS as Array<{ id: string }>).map((r) => r.id));
  });

  it('holds at least one model from each of the six vendors', () => {
    for (const vendor of ['anthropic', 'openai', 'google', 'meta-llama', 'mistralai', 'deepseek']) {
      expect(seedModels.some((model) => model.startsWith(`${vendor}/`))).toBe(true);
    }
  });

  it('starts with a priced, non-free model that takes tools', () => {
    const [first] = openRouterSeedRows();

    expect(first!.model.endsWith(':free')).toBe(false);
    expect(first!.pricing!.inputPerMillionTokens).toBeGreaterThan(0);
    expect(first!.pricing!.outputPerMillionTokens).toBeGreaterThan(0);
    expect(first!.tools).toBe(true);
  });

  it('stamps every row static, declares no decision kinds, and freezes the result', () => {
    const rows = openRouterSeedRows();

    expect(Object.isFrozen(rows)).toBe(true);
    for (const row of rows) {
      expect(row.source).toBe('static');
      expect(row.decisions).toBeUndefined();
      expect(Object.isFrozen(row)).toBe(true);
    }
  });

  it('is the live builder run over the seed records, so the two share one code path', () => {
    const live = openRouterRowsFromModels({ data: OPENROUTER_SEED_RECORDS }, {});

    expect(live.skipped).toBe(0);
    expect(stable(openRouterSeedRows())).toEqual(
      stable(live.rows).map((row) => ({ ...row, source: 'static' })),
    );
  });

  it('has the same rows as the recording for each seed model', () => {
    for (const row of openRouterSeedRows()) {
      const live = recordedRows.find((candidate) => candidate.model === row.model)!;

      expect(stable([{ ...row, source: 'provider-reported' } as typeof row])).toEqual(
        stable([live]),
      );
    }
  });
});
