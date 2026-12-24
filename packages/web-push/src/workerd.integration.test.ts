import { startWorker, withWorker, type RunningWorker } from '@lostgradient/workerd-testing';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { RFC_8291 } from './rfc8291.test-support.ts';
import type { Scenario } from './workerd-fixture.ts';

const entry = new URL('./workerd-fixture.ts', import.meta.url).pathname;

/** Every request the Worker's platform `fetch` made. */
const outbound: string[] = [];
let worker: RunningWorker;

beforeAll(async () => {
  worker = await startWorker({
    entry,
    outboundService: (request) => {
      outbound.push(request.url);
      return new Response(null, {
        status: 307,
        headers: { Location: 'https://elsewhere.example.com/a' },
      });
    },
  });
});

afterAll(async () => {
  await worker.dispose();
});

async function run(scenario: Scenario): Promise<unknown> {
  const response = await worker.dispatchFetch('https://web-push.test/', {
    method: 'POST',
    body: JSON.stringify(scenario),
  });
  return response.json();
}

test('reproduces the RFC 8291 example under workerd', async () => {
  expect(await run({ kind: 'rfc' })).toEqual({ body: RFC_8291.body });
});

describe('each answer of the push service', () => {
  test.each([200, 201, 202, 204])('%d is delivered', async (status) => {
    expect(await run({ kind: 'answer', status })).toEqual({ outcome: 'delivered' });
  });

  test.each([404, 410])('%d is gone', async (status) => {
    expect(await run({ kind: 'answer', status })).toEqual({ outcome: 'gone', statusCode: status });
  });

  test.each([429, 500, 502, 503, 599])('%d is retry later', async (status) => {
    expect(await run({ kind: 'answer', status })).toEqual({
      outcome: 'retry-later',
      statusCode: status,
    });
  });

  test.each([
    ['30', 30],
    ['999999999999', 86_400],
    ['Thu, 01 Jan 1970 00:00:00 GMT', 0],
    ['Fri, 31 Dec 9999 23:59:59 GMT', 86_400],
  ])('reports Retry-After %s as %d seconds', async (retryAfter, retryAfterSeconds) => {
    expect(await run({ kind: 'answer', status: 429, retryAfter })).toEqual({
      outcome: 'retry-later',
      statusCode: 429,
      retryAfterSeconds,
    });
  });

  test.each(['-1', 'soon', '1.5'])('gives no delay for Retry-After %s', async (retryAfter) => {
    expect(await run({ kind: 'answer', status: 503, retryAfter })).toEqual({
      outcome: 'retry-later',
      statusCode: 503,
    });
  });

  test.each([301, 302, 307, 308, 400, 401, 403, 413, 418])('%d is rejected', async (status) => {
    expect(await run({ kind: 'answer', status })).toEqual({
      outcome: 'rejected',
      statusCode: status,
    });
  });

  test('a failed request is retry later, carrying nothing of the error', async () => {
    expect(await run({ kind: 'failure' })).toEqual({ outcome: 'retry-later' });
  });
});

test.each([false, true])(
  'the platform fetch does not follow a redirect (passed as the option: %p)',
  async (passed) => {
    outbound.length = 0;
    expect(await run({ kind: 'platform', passed })).toEqual({
      outcome: 'rejected',
      statusCode: 307,
    });
    expect(outbound).toEqual(['https://push.example.net/push/secret-capability']);
  },
);

test('an aborted signal ends a request the service never answers', async () => {
  let received = 0;
  await withWorker(
    {
      entry,
      outboundService: () => {
        received += 1;
        return new Promise<Response>(() => {});
      },
    },
    async ({ dispatchFetch }) => {
      const response = await dispatchFetch('https://web-push.test/', {
        method: 'POST',
        body: JSON.stringify({ kind: 'abort' } satisfies Scenario),
      });
      expect(await response.json()).toEqual({ outcome: 'retry-later' });
    },
  );
  expect(received).toBe(1);
});

test('refuses every refused endpoint under workerd, including on an old compatibility date', async () => {
  expect(await run({ kind: 'refusals' })).toEqual({ requests: 0, accepted: [] });
  // Before standard URL parsing, workerd keeps a numeric host as written.
  await withWorker({ entry, compatibilityDate: '2021-01-01' }, async ({ dispatchFetch }) => {
    const response = await dispatchFetch('https://web-push.test/', {
      method: 'POST',
      body: JSON.stringify({ kind: 'refusals' } satisfies Scenario),
    });
    expect(await response.json()).toEqual({ requests: 0, accepted: [] });
  });
});
