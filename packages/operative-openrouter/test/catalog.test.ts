/** `fetchOpenRouterRows` (AC7) and `openRouterSeedRows` (AC8). */
import { describe, expect, it } from 'bun:test';

import { fetchOpenRouterRows, openRouterRowsFromModels, openRouterSeedRows } from '../src/index.ts';
import { OPENROUTER_SEED_RECORDS } from '../src/openrouter-seed.ts';
import recorded from '../src/test/openrouter-models-response.json' with { type: 'json' };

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
