import {
  advanceTimersByTime,
  flushMicrotasks,
  restoreRealTimers,
  useFakeTimers,
} from '@lostgradient/testing/fake-timers';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import {
  createMemoryAdmissionStore,
  createProtectedHttpHandler,
  createRequestAdmission,
  type AdmissionStore,
} from './http.ts';

let performanceClock: ReturnType<typeof spyOn<typeof performance, 'now'>> | undefined;
afterEach(() => {
  performanceClock?.mockRestore();
  performanceClock = undefined;
  restoreRealTimers();
});
function useAdmissionClock() {
  useFakeTimers(0);
  performanceClock = spyOn(performance, 'now').mockImplementation(() => Date.now());
}

const grant = {
  issuer: 'https://example.com',
  audience: 'https://example.com/mcp',
  subject: 'owner',
  scopes: [],
  expiresAt: Date.now() + 60_000,
};
function fixture(store = createMemoryAdmissionStore(), overrides: Partial<AdmissionStore> = {}) {
  let verified = 0;
  let dispatched = 0;
  const failures: string[] = [];
  const admission = createRequestAdmission({
    store: { ...store, ...overrides },
    namespace: 'test',
    onStoreFailure: (operation) => {
      failures.push(operation);
    },
    network: { maximumRequests: 120, windowMilliseconds: 1000 },
    request: { maximumRequests: 3, windowMilliseconds: 1000 },
    failedAuthentication: { maximumRequests: 2, windowMilliseconds: 1000 },
    maximumConcurrent: 1,
    leaseMilliseconds: 90,
    clientKey: () => 'trusted-address',
  });
  const handler = (dispatch = () => new Response('ok')) =>
    createProtectedHttpHandler({
      origin: 'https://example.com',
      issuer: grant.issuer,
      resourcePath: '/mcp',
      scopes: [],
      admission,
      verifyAccessToken: async (token) => {
        verified++;
        return token === 'valid' ? grant : null;
      },
      resolvePrincipal: async () => ({ delegableScopes: [] }),
      dispatch: () => {
        dispatched++;
        return dispatch();
      },
    });
  const request = (token = 'valid', signal?: AbortSignal) =>
    new Request('https://example.com/mcp', {
      headers: { authorization: `Bearer ${token}` },
      signal: signal ?? null,
    });
  return { handler, request, failures, verified: () => verified, dispatched: () => dispatched };
}

describe('shared request admission', () => {
  test('sliding windows and leases expire without resurrecting stale holders', async () => {
    let now = 0;
    const store = createMemoryAdmissionStore(() => now);
    expect(await store.consume('window', 2, 100)).toBe(0);
    now = 50;
    expect(await store.consume('window', 2, 100)).toBe(0);
    expect(await store.consume('window', 2, 100)).toBe(50);
    now = 100;
    expect(await store.count('window', 100)).toBe(1);
    const old = await store.acquire('slot', 1, 100);
    now = 200;
    const fresh = await store.acquire('slot', 1, 100);
    expect(fresh).not.toBeNull();
    expect(await store.renew('slot', old!, 100)).toBe(false);
    await store.release('slot', old!);
    expect(await store.acquire('slot', 1, 100)).toBeNull();
  });
  test('failed authentication budget is shared and prevents verification', async () => {
    const store = createMemoryAdmissionStore();
    const first = fixture(store);
    const second = fixture(store);
    expect(
      await first
        .handler()(first.request('bad'))
        .then((response) => response.status),
    ).toBe(401);
    expect(
      await second
        .handler()(second.request('bad'))
        .then((response) => response.status),
    ).toBe(401);
    expect(
      await first
        .handler()(first.request())
        .then((response) => response.status),
    ).toBe(429);
    expect(first.verified()).toBe(1);
  });
  test('holds concurrency through the stream and releases on cancellation', async () => {
    const value = fixture();
    const handler = value.handler(() => new Response(new ReadableStream()));
    const first = await handler(value.request());
    expect(await handler(value.request()).then((response) => response.status)).toBe(429);
    await first.body!.cancel();
    const third = await handler(value.request());
    expect(third.status).toBe(200);
    await third.body!.cancel();
  });
  test('releases on abort and dispatch exceptions', async () => {
    const value = fixture();
    const controller = new AbortController();
    const first = await value.handler(() => new Response(new ReadableStream()))(
      value.request('valid', controller.signal),
    );
    controller.abort();
    await first.body!.cancel();
    const failed = await value.handler(() => {
      throw new Error('private');
    })(value.request());
    expect(failed.status).toBe(503);
    const success = await value.handler()(value.request());
    expect(await success.text()).toBe('ok');
  });
  test('lease loss cancels an unfinished upload and frees the slot without dispatch', async () => {
    useAdmissionClock();
    let cancelled = false;
    const reading = Promise.withResolvers<void>();
    const value = fixture(createMemoryAdmissionStore(), { renew: async () => false });
    const upload = new ReadableStream<Uint8Array>(
      {
        pull() {
          reading.resolve();
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const pending = value.handler()(new Request(value.request(), { method: 'POST', body: upload }));
    await reading.promise;
    await advanceTimersByTime(30);
    await flushMicrotasks();
    expect(cancelled).toBe(true);
    const refused = await pending;
    expect(refused.status).toBe(503);
    expect(value.dispatched()).toBe(0);
    const next = await value.handler()(value.request());
    expect(await next.text()).toBe('ok');
  });
  test('a failed renewal aborts an idle subscription and frees its slot', async () => {
    useAdmissionClock();
    let cancelled = false;
    const value = fixture(createMemoryAdmissionStore(), { renew: async () => false });
    const response = await value.handler(
      () =>
        new Response(
          new ReadableStream({
            cancel() {
              cancelled = true;
            },
          }),
        ),
    )(value.request());
    await advanceTimersByTime(30);
    await flushMicrotasks();
    expect(cancelled).toBe(true);
    expect(await response.text()).toBe('');
  });
  test('renews an idle subscription beyond its original lease', async () => {
    useAdmissionClock();
    let renewals = 0;
    let cancelled = false;
    const store = createMemoryAdmissionStore();
    const value = fixture(store, {
      renew: async (...arguments_) => {
        renewals++;
        return store.renew(...arguments_);
      },
    });
    const response = await value.handler(
      () =>
        new Response(
          new ReadableStream({
            cancel() {
              cancelled = true;
            },
          }),
        ),
    )(value.request());
    await advanceTimersByTime(30);
    await flushMicrotasks();
    await advanceTimersByTime(30);
    await flushMicrotasks();
    await advanceTimersByTime(30);
    await flushMicrotasks();
    await advanceTimersByTime(30);
    await flushMicrotasks();
    expect(renewals).toBeGreaterThanOrEqual(3);
    expect(cancelled).toBe(false);
    await response.body!.cancel();
    expect(cancelled).toBe(true);
  });
  test('a hung renewal cannot keep an expired subscription alive', async () => {
    useAdmissionClock();
    let cancelled = false;
    const value = fixture(createMemoryAdmissionStore(), { renew: () => new Promise(() => {}) });
    const response = await value.handler(
      () =>
        new Response(
          new ReadableStream({
            cancel() {
              cancelled = true;
            },
          }),
        ),
    )(value.request());
    await advanceTimersByTime(90);
    await flushMicrotasks();
    expect(cancelled).toBe(true);
    expect(await response.text()).toBe('');
  });
  test('successful responses release their slots on completion', async () => {
    const value = fixture();
    const first = await value.handler()(value.request());
    expect(await first.text()).toBe('ok');
    const second = await value.handler()(value.request());
    expect(await second.text()).toBe('ok');
  });
  test('does not dispatch a slot whose acquisition reply arrives after its lease', async () => {
    useAdmissionClock();
    const store = createMemoryAdmissionStore();
    const value = fixture(store, {
      acquire: async (...arguments_) => {
        const identifier = await store.acquire(...arguments_);
        await advanceTimersByTime(100);
        return identifier;
      },
    });
    const response = await value.handler()(value.request());
    expect(response.status).toBe(503);
    expect(value.dispatched()).toBe(0);
  });
  test('validates a lower bearer cap and refuses oversize credentials before verification', async () => {
    let verifications = 0;
    const options = {
      origin: 'https://example.com',
      issuer: grant.issuer,
      resourcePath: '/mcp',
      scopes: [],
      verifyAccessToken: async () => {
        verifications++;
        return grant;
      },
      resolvePrincipal: async () => ({ delegableScopes: [] }),
      dispatch: () => new Response(),
    };
    for (const limit of [0, -1, 1.5, NaN, Infinity]) {
      expect(() =>
        createProtectedHttpHandler({ ...options, maximumBearerTokenLength: limit }),
      ).toThrow();
    }
    const handler = createProtectedHttpHandler({ ...options, maximumBearerTokenLength: 4096 });
    const tooLong = await handler(
      new Request('https://example.com/mcp', {
        headers: { authorization: `Bearer ${'a'.repeat(4097)}` },
      }),
    );
    expect(tooLong.status).toBe(401);
    expect(verifications).toBe(0);
    const admitted = await handler(
      new Request('https://example.com/mcp', {
        headers: { authorization: `Bearer ${'a'.repeat(4096)}` },
      }),
    );
    expect(admitted.status).toBe(200);
    expect(verifications).toBeGreaterThan(0);
  });
  test('store failure refuses access without leaking details', async () => {
    const value = fixture(createMemoryAdmissionStore(), {
      count: async () => {
        throw new Error('secret redis key');
      },
    });
    const response = await value.handler()(value.request());
    expect(response.status).toBe(503);
    expect(await response.text()).toBe('');
    expect(value.dispatched()).toBe(0);
    expect(value.failures).toEqual(['count']);
  });
});
