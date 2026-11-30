import { describe, expect, it, jest } from 'bun:test';
import type { ClientMetadataDocumentFetchDependencies } from './client-metadata-documents.ts';
import { createDnsOverHttpsLookup } from './dns-over-https-lookup.ts';
import { safeFetchPublicHttpsUrl } from './safe-public-https-fetch.ts';

type Answer = { name?: string; type: number; TTL?: number; data: string };
type QueryType = 'A' | 'AAAA';

const options = { all: true, verbatim: true } as const;

function answerBody(answers: Answer[] | undefined, status = 0) {
  return { Status: status, ...(answers === undefined ? {} : { Answer: answers }) };
}

/** A fake `fetch` that answers each query type from `responses` and records every request. */
function fakeDns(responses: Partial<Record<QueryType, () => Response | Promise<Response>>>) {
  const requests: { url: URL; accept: string | null; method: string | undefined }[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    requests.push({
      url,
      accept: new Headers(init?.headers).get('accept'),
      method: init?.method,
    });
    const respond = responses[url.searchParams.get('type') as QueryType];
    if (!respond) throw new Error('unexpected query');
    return respond();
  };
  return { fetchImpl, requests };
}

const json = (body: unknown, init?: ResponseInit) => Response.json(body, init);
const publicIpv4: Answer = { type: 1, data: '93.184.216.34' };
const publicIpv6: Answer = { type: 28, data: '2606:2800:220:1:248:1893:25c8:1946' };

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('createDnsOverHttpsLookup', () => {
  it('is assignable to clientMetadataDocumentFetch.lookupImpl', () => {
    const dependencies: ClientMetadataDocumentFetchDependencies = {
      lookupImpl: createDnsOverHttpsLookup(),
    };
    expect(typeof dependencies.lookupImpl).toBe('function');
  });

  it('sends exactly one A and one AAAA GET query with the JSON accept header', async () => {
    const { fetchImpl, requests } = fakeDns({
      A: () => json(answerBody([publicIpv4])),
      AAAA: () => json(answerBody([publicIpv6])),
    });
    await createDnsOverHttpsLookup({ fetchImpl })('upstream.test', options);
    expect(requests).toHaveLength(2);
    expect(
      requests
        .map((request) => request.url.searchParams.get('type'))
        .toSorted((left, right) => String(left).localeCompare(String(right))),
    ).toEqual(['A', 'AAAA']);
    for (const request of requests) {
      expect(request.method).toBe('GET');
      expect(request.accept).toBe('application/dns-json');
      expect(request.url.searchParams.get('name')).toBe('upstream.test');
      expect(`${request.url.origin}${request.url.pathname}`).toBe(
        'https://cloudflare-dns.com/dns-query',
      );
    }
  });

  it('does not route its queries through safeFetchPublicHttpsUrl', async () => {
    // The guard resolves hostnames itself; a DNS query through it would recurse.
    const { fetchImpl } = fakeDns({
      A: () => json(answerBody([publicIpv4])),
      AAAA: () => json(answerBody([])),
    });
    let lookups = 0;
    const lookup = createDnsOverHttpsLookup({ fetchImpl });
    await safeFetchPublicHttpsUrl('https://upstream.test/metadata', {
      lookupImpl: async (hostname, lookupOptions) => {
        lookups += 1;
        return lookup(hostname, lookupOptions);
      },
      fetchImpl: async () => new Response('ok'),
    });
    expect(lookups).toBe(1);
  });

  it('uses options.endpoint, and rejects a non-https endpoint at creation', async () => {
    const { fetchImpl, requests } = fakeDns({
      A: () => json(answerBody([publicIpv4])),
      AAAA: () => json(answerBody([])),
    });
    await createDnsOverHttpsLookup({ fetchImpl, endpoint: 'https://dns.example/resolve' })(
      'upstream.test',
      options,
    );
    expect(requests.map((request) => request.url.origin + request.url.pathname)).toEqual([
      'https://dns.example/resolve',
      'https://dns.example/resolve',
    ]);
    expect(() => createDnsOverHttpsLookup({ endpoint: 'http://dns.example/resolve' })).toThrow(
      TypeError,
    );
    expect(() => createDnsOverHttpsLookup({ endpoint: 'not a url' })).toThrow(TypeError);
  });

  it('returns every A and AAAA answer from both queries and skips CNAME records', async () => {
    const { fetchImpl } = fakeDns({
      A: () =>
        json(
          answerBody([
            { type: 5, data: 'target.example.' },
            { type: 5, data: 'edge.example.' },
            { type: 1, data: '93.184.216.34' },
            { type: 1, data: '93.184.216.35' },
          ]),
        ),
      AAAA: () =>
        json(
          answerBody([
            { type: 5, data: 'target.example.' },
            { type: 28, data: '2606:2800:220:1:248:1893:25c8:1946' },
            { type: 28, data: '2606:2800:220:1:248:1893:25c8:1947' },
            { type: 16, data: '"v=spf1"' },
          ]),
        ),
    });
    const records = await createDnsOverHttpsLookup({ fetchImpl })('upstream.test', options);
    expect(records).toEqual([
      { address: '93.184.216.34', family: 4 },
      { address: '93.184.216.35', family: 4 },
      { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
      { address: '2606:2800:220:1:248:1893:25c8:1947', family: 6 },
    ]);
  });

  it('accepts a family with no records when the other has some', async () => {
    const { fetchImpl } = fakeDns({
      A: () => json(answerBody([publicIpv4])),
      AAAA: () => json(answerBody(undefined)),
    });
    expect(await createDnsOverHttpsLookup({ fetchImpl })('upstream.test', options)).toEqual([
      { address: '93.184.216.34', family: 4 },
    ]);
  });

  describe('rejects', () => {
    const ok = () => json(answerBody([publicIpv4]));
    const okIpv6 = () => json(answerBody([publicIpv6]));
    const cases: [string, Partial<Record<QueryType, () => Response | Promise<Response>>>][] = [
      ['a non-2xx response', { A: () => new Response('boom', { status: 500 }), AAAA: okIpv6 }],
      ['a body that is not JSON', { A: () => new Response('<html>'), AAAA: okIpv6 }],
      ['a body without a numeric Status', { A: () => json({ Answer: [] }), AAAA: okIpv6 }],
      ['a string Status', { A: () => json({ Status: '0' }), AAAA: okIpv6 }],
      ['Status 3 on the A query', { A: () => json(answerBody([], 3)), AAAA: okIpv6 }],
      ['Status 2 on the AAAA query', { A: ok, AAAA: () => json(answerBody([], 2)) }],
      [
        'a throwing fetchImpl',
        {
          A: () => {
            throw new Error('network down');
          },
          AAAA: okIpv6,
        },
      ],
      [
        'a type-1 answer that is not an IPv4 literal',
        { A: () => json(answerBody([{ type: 1, data: 'not-an-ip' }])), AAAA: okIpv6 },
      ],
      [
        'a type-1 answer holding an IPv6 literal',
        { A: () => json(answerBody([{ type: 1, data: '::1' }])), AAAA: okIpv6 },
      ],
      [
        'a type-28 answer that is not an IPv6 literal',
        { A: ok, AAAA: () => json(answerBody([{ type: 28, data: '10.0.0.1' }])) },
      ],
      [
        'both queries answering with no records',
        {
          A: () => json(answerBody([])),
          AAAA: () => json(answerBody(undefined)),
        },
      ],
    ];
    for (const [name, responses] of cases) {
      it(name, async () => {
        const { fetchImpl } = fakeDns(responses);
        await rejection(createDnsOverHttpsLookup({ fetchImpl })('upstream.test', options));
      });
    }

    it("never returns the other query's addresses when one query fails", async () => {
      const { fetchImpl } = fakeDns({
        A: () => json(answerBody([publicIpv4])),
        AAAA: () => new Response('boom', { status: 503 }),
      });
      const lookup = createDnsOverHttpsLookup({ fetchImpl });
      let result: unknown;
      try {
        result = await lookup('upstream.test', options);
      } catch {
        // expected
      }
      expect(result).toBeUndefined();
      const reverse = fakeDns({
        A: () => new Response('boom', { status: 503 }),
        AAAA: () => json(answerBody([publicIpv6])),
      });
      expect(
        await rejection(
          createDnsOverHttpsLookup({ fetchImpl: reverse.fetchImpl })('upstream.test', options),
        ),
      ).toBeInstanceOf(Error);
    });

    it('does not put the hostname in the error', async () => {
      const { fetchImpl } = fakeDns({
        A: () => new Response('boom', { status: 500 }),
        AAAA: () => json(answerBody([publicIpv6])),
      });
      const error = await rejection(
        createDnsOverHttpsLookup({ fetchImpl })('secret-host.test', options),
      );
      expect(String(error)).not.toContain('secret-host.test');
    });
  });

  it('rejects at the deadline and aborts the request signal', async () => {
    const signals: AbortSignal[] = [];
    const fetchImpl = (_input: string | URL | Request, init?: RequestInit) => {
      signals.push(init!.signal!);
      return new Promise<Response>(() => {});
    };
    const started = performance.now();
    await rejection(
      createDnsOverHttpsLookup({ fetchImpl, timeoutMilliseconds: 50 })('upstream.test', options),
    );
    const elapsed = performance.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(40);
    expect(signals).toHaveLength(2);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });

  it('defaults the deadline to five seconds', async () => {
    jest.useFakeTimers();
    try {
      const fetchImpl = () => new Promise<Response>(() => {});
      let settled = false;
      const pending = createDnsOverHttpsLookup({ fetchImpl })('upstream.test', options).then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      const flush = async () => {
        for (let tick = 0; tick < 25; tick += 1) await Promise.resolve();
      };
      jest.advanceTimersByTime(4_999);
      await flush();
      expect(settled).toBe(false);
      jest.advanceTimersByTime(1);
      await flush();
      expect(settled).toBe(true);
      await pending;
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('the default lookup of safeFetchPublicHttpsUrl', () => {
  /** Runs `body` with `navigator.userAgent` and the global `fetch` replaced, then restores both. */
  async function withRuntime(
    userAgent: string,
    dnsFetch: (url: URL) => Response,
    body: () => Promise<void>,
  ) {
    const originalFetch = globalThis.fetch;
    const descriptor = Object.getOwnPropertyDescriptor(globalThis.navigator, 'userAgent');
    Object.defineProperty(globalThis.navigator, 'userAgent', {
      value: userAgent,
      configurable: true,
    });
    globalThis.fetch = (async (input: string | URL | Request) =>
      dnsFetch(new URL(input instanceof Request ? input.url : input))) as typeof fetch;
    try {
      await body();
    } finally {
      globalThis.fetch = originalFetch;
      if (descriptor) Object.defineProperty(globalThis.navigator, 'userAgent', descriptor);
      else delete (globalThis.navigator as { userAgent?: string }).userAgent;
    }
  }

  it('uses DNS over HTTPS when the runtime is Cloudflare Workers', async () => {
    const queried: string[] = [];
    let documentFetched = false;
    await withRuntime(
      'Cloudflare-Workers',
      (url) => {
        if (url.hostname === 'cloudflare-dns.com') {
          queried.push(url.searchParams.get('type')!);
          return json(
            answerBody(url.searchParams.get('type') === 'A' ? [{ type: 1, data: '10.0.0.1' }] : []),
          );
        }
        documentFetched = true;
        return new Response('ok');
      },
      async () => {
        expect(
          await rejection(safeFetchPublicHttpsUrl('https://upstream.test/metadata')),
        ).toMatchObject({ reason: 'blocked_address' });
      },
    );
    expect(queried.toSorted((left, right) => left.localeCompare(right))).toEqual(['A', 'AAAA']);
    expect(documentFetched).toBe(false);
  });

  it('keeps the system resolver elsewhere', async () => {
    const hostnames: string[] = [];
    await withRuntime(
      'Bun/1.4.4',
      (url) => {
        hostnames.push(url.hostname);
        return new Response('ok');
      },
      async () => {
        // The system resolver answers `localhost` with loopback addresses, which the guard blocks.
        expect(
          await rejection(safeFetchPublicHttpsUrl('https://localhost/metadata')),
        ).toMatchObject({ reason: 'blocked_address' });
      },
    );
    expect(hostnames).toEqual([]);
  });

  it('always uses an explicit lookupImpl as given', async () => {
    let calls = 0;
    await withRuntime(
      'Cloudflare-Workers',
      () => new Response('dns must not be queried'),
      async () => {
        await rejection(
          safeFetchPublicHttpsUrl('https://upstream.test/metadata', {
            lookupImpl: async () => {
              calls += 1;
              return [{ address: '10.0.0.1', family: 4 }];
            },
            fetchImpl: async () => new Response('never'),
          }),
        );
      },
    );
    expect(calls).toBe(1);
  });
});
