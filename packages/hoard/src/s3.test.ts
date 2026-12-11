import { describe, expect, test } from 'bun:test';

import { ObjectStoreError } from './operations.ts';
import { createS3ObjectOperations } from './s3.ts';

function operations(response: Response) {
  return createS3ObjectOperations({
    bucket: 'bucket',
    contentType: 'text/plain',
    presigner: () => 'https://objects.example.test/bucket?credential=secret',
    fetch: (async () => response) as unknown as typeof globalThis.fetch,
  });
}

async function rejectionOf(action: Promise<unknown>): Promise<unknown> {
  return action.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe('S3 object operations', () => {
  test.each([
    '<ListBucketResult><Extension><IsTruncated>false</IsTruncated></Extension></ListBucketResult>',
    '<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult><',
    '<ListBucketResult><IsTruncated>false</IsTruncated><KeyCount>1</KeyCount></ListBucketResult>',
  ])('rejects malformed listings before a caller can treat them as empty: %s', async (body) => {
    const error = await rejectionOf(operations(new Response(body)).list('definitions/'));
    expect(error).toBeInstanceOf(ObjectStoreError);
    expect((error as ObjectStoreError).code).toBe('MalformedListing');
  });

  test('retains the object prefix while redacting the signed request', async () => {
    const error = await rejectionOf(
      operations(new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 })).list(
        'definitions/',
      ),
    );
    expect(error).toBeInstanceOf(ObjectStoreError);
    expect(String(error)).toContain('definitions/');
    expect(String(error)).not.toContain('objects.example.test');
    expect(String(error)).not.toContain('secret');
  });

  test('decodes XML entities once and keeps the continuation token opaque', async () => {
    const queries: Array<Record<string, string> | undefined> = [];
    const responses = [
      new Response(
        '<ListBucketResult><IsTruncated>true</IsTruncated><KeyCount>2</KeyCount><Contents><Key>research&amp;amp;dev</Key></Contents><Contents><Key>standard&amp;key</Key></Contents><NextContinuationToken>cursor&amp;amp;next</NextContinuationToken></ListBucketResult>',
      ),
      new Response(
        '<ListBucketResult><IsTruncated>false</IsTruncated><KeyCount>0</KeyCount></ListBucketResult>',
      ),
    ];
    const store = createS3ObjectOperations({
      bucket: 'bucket',
      contentType: 'text/plain',
      presigner: (_key, options) => {
        queries.push(options?.query);
        return 'https://objects.example.test/bucket';
      },
      fetch: (async () =>
        responses.shift() ?? new Response('', { status: 500 })) as unknown as typeof fetch,
    });

    const first = await store.list('research/');
    expect(first.objects.map(({ key }) => key)).toEqual(['research&amp;dev', 'standard&key']);
    expect(first.nextContinuationToken).toBe('cursor&amp;next');
    await store.list('research/', first.nextContinuationToken);
    expect(queries[1]?.['continuation-token']).toBe('cursor&amp;next');
  });
});

describe('integrity and retries', () => {
  const sequence = (responses: readonly (Response | 'network')[]) => {
    const remaining = [...responses];
    const requests: Array<{ method: string; headers: Headers }> = [];
    const fetch = (async (_input: unknown, init?: RequestInit) => {
      requests.push({ method: init?.method ?? 'GET', headers: new Headers(init?.headers) });
      const next = remaining.shift();
      if (next === 'network') throw new TypeError('fetch failed');
      return next ?? new Response('', { status: 500 });
    }) as unknown as typeof globalThis.fetch;
    const delays: number[] = [];
    const store = createS3ObjectOperations({
      bucket: 'bucket',
      contentType: 'text/plain',
      presigner: () => 'https://objects.example.test/bucket/k',
      fetch,
      retry: { maximumRetries: 2, delay: async (retry) => void delays.push(retry) },
    });
    return { store, requests, delays };
  };
  const body = new TextEncoder().encode('payload');
  const checksum = '8Upe3sXOOSX/mGGmOjJTj1ETWpKCaAEo3nZDxcgi8zE=';

  test('signs a SHA-256 of the body into a write and surfaces a rejected checksum as an error, not a refusal', async () => {
    const { store, requests } = sequence([
      new Response('<Error><Code>BadDigest</Code></Error>', { status: 400 }),
    ]);
    const error = await rejectionOf(store.put('k', body, { kind: 'absent' }));
    expect((error as ObjectStoreError).code).toBe('BadDigest');
    expect((error as ObjectStoreError).status).toBe(400);
    expect(requests[0]?.headers.get('x-amz-checksum-sha256')).toBe(
      Buffer.from(new Bun.CryptoHasher('sha256').update(body).digest()).toString('base64'),
    );
  });

  test('verifies a read against the reported checksum and trusts a response without one', async () => {
    const reported = Buffer.from(new Bun.CryptoHasher('sha256').update(body).digest()).toString(
      'base64',
    );
    const good = new Response(body, {
      headers: { 'x-amz-checksum-sha256': reported, etag: '"e"' },
    });
    const goodRead = await sequence([good]).store.read('k');
    expect(goodRead?.etag).toBe('"e"');
    const altered = new Response(new TextEncoder().encode('payloaX'), {
      headers: { 'x-amz-checksum-sha256': reported },
    });
    const error = await rejectionOf(sequence([altered]).store.read('k'));
    expect((error as ObjectStoreError).code).toBe('ChecksumMismatch');
    const composite = new Response(body, { headers: { 'x-amz-checksum-sha256': `${checksum}-2` } });
    const compositeRead = await sequence([composite]).store.read('k');
    expect(compositeRead?.bytes).toEqual(body);
    const unreported = await sequence([new Response(body)]).store.read('k');
    expect(unreported?.bytes).toEqual(body);
  });

  test('retries a read through transient failures with the injected delay, and stops at the maximum', async () => {
    const flaky = sequence(['network', new Response('', { status: 503 }), new Response(body)]);
    const flakyRead = await flaky.store.read('k');
    expect(flakyRead?.bytes).toEqual(body);
    expect(flaky.delays).toEqual([1, 2]);
    const down = sequence([503, 503, 503, 503].map((status) => new Response('', { status })));
    const error = await rejectionOf(down.store.read('k'));
    expect((error as ObjectStoreError).status).toBe(503);
    expect(down.requests).toHaveLength(3);
  });

  test('never retries a 4xx, and rejects a retry bound out of range', async () => {
    const denied = sequence([new Response('', { status: 403 }), new Response(body)]);
    expect(((await rejectionOf(denied.store.read('k'))) as ObjectStoreError).status).toBe(403);
    expect(denied.requests).toHaveLength(1);
    expect(() =>
      createS3ObjectOperations({
        bucket: 'b',
        contentType: 'text/plain',
        presigner: () => 'https://objects.example.test/b/k',
        retry: { maximumRetries: 11 },
      }),
    ).toThrow(TypeError);
  });

  test('does not re-issue a write after a 4xx and reads the key after a lost response', async () => {
    const lost = sequence(['network', new Response(body, { headers: { etag: '"mine"' } })]);
    expect(await lost.store.put('k', body, { kind: 'absent' })).toEqual({
      outcome: 'written',
      etag: '"mine"',
    });
    expect(lost.requests.map(({ method }) => method)).toEqual(['PUT', 'GET']);
    const forbidden = sequence([new Response('', { status: 403 })]);
    await rejectionOf(forbidden.store.put('k', body, { kind: 'absent' }));
    expect(forbidden.requests).toHaveLength(1);
  });
});
