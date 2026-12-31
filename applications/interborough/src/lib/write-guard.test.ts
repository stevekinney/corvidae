/**
 * What counts as a write, and that a write is refused while the server is unreachable at the
 * request, whoever makes it: the Bureau's client, the Weft client's `fetch`, or a bare `fetch`.
 */
import { rejectionOf } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';

import { bureauClient } from './bureau-api.ts';
import { ServerUnreachableError } from './faults.ts';
import { armWriteGuard, classifyRequest, isReadOperation, READ_OPERATIONS } from './write-guard.ts';

const jsonRpc = (method: string) => JSON.stringify({ jsonrpc: '2.0', id: method, method });

describe('classifyRequest', () => {
  test('a GET, HEAD or OPTIONS reads', () => {
    for (const method of ['GET', 'head', 'OPTIONS']) {
      expect(classifyRequest('http://localhost/v1/workflows', method)).toBe('read');
    }
  });

  test('a JSON-RPC call is a read only when every operation in it is one', () => {
    const url = 'http://localhost/bureau/jsonrpc';
    expect(classifyRequest(url, 'POST', jsonRpc('bureau.reviews.get'))).toBe('read');
    expect(classifyRequest(url, 'POST', jsonRpc('weft.workflows.list'))).toBe('read');
    expect(classifyRequest(url, 'POST', jsonRpc('bureau.reviews.resolve'))).toBe('write');
    expect(classifyRequest(url, 'POST', jsonRpc('bureau.tasks.cancel'))).toBe('write');
    expect(
      classifyRequest(
        url,
        'POST',
        `[${jsonRpc('bureau.tasks.get')},${jsonRpc('bureau.tasks.cancel')}]`,
      ),
    ).toBe('write');
  });

  test('an operation nobody classified, and a body nobody can read, count as writes', () => {
    const url = 'http://localhost/v1/jsonrpc';
    expect(classifyRequest(url, 'POST', jsonRpc('bureau.brand.new.operation'))).toBe('write');
    expect(classifyRequest(url, 'POST', 'not json')).toBe('write');
    expect(classifyRequest(url, 'POST')).toBe('write');
    expect(classifyRequest(url, 'POST', JSON.stringify({ method: 7 }))).toBe('write');
    expect(classifyRequest('http://localhost/v1/anything/new', 'POST')).toBe('write');
    expect(classifyRequest('http://localhost/v1/anything/new', 'PUT')).toBe('write');
    expect(classifyRequest('http://localhost/v1/anything/new', 'DELETE')).toBe('write');
  });

  test('a workflow query is a read although it is a POST', () => {
    expect(classifyRequest('http://localhost/v1/workflows/w-1/query/status', 'POST')).toBe('read');
    expect(classifyRequest('http://localhost/v1/workflows/w-1/signal/status', 'POST')).toBe(
      'write',
    );
  });

  test('every read operation is one lowercase segment', () => {
    for (const name of READ_OPERATIONS) expect(name).toBe(name.toLowerCase());
    expect(isReadOperation('bureau.schedules.subscribeEvents')).toBe(true);
    expect(isReadOperation('bureau.schedules.pause')).toBe(false);
  });

  test('reading the embedding is a read, and canceling its switch is a write', () => {
    expect(isReadOperation('bureau.memory.embedding')).toBe(true);
    expect(isReadOperation('bureau.memory.embedding.cancel')).toBe(false);
  });

  // COR-2227: Home's Agent activity words its events while the server is down too.
  test('formatting events is a read', () => {
    expect(isReadOperation('bureau.events.format')).toBe(true);
  });

  test('archiving and unarchiving a chat are writes', () => {
    const url = 'http://localhost/bureau/jsonrpc';
    for (const method of ['bureau.contexts.archive', 'bureau.contexts.unarchive']) {
      expect(isReadOperation(method)).toBe(false);
      expect(classifyRequest(url, 'POST', jsonRpc(method))).toBe('write');
    }
  });
});

describe('armWriteGuard', () => {
  let release: (() => void) | undefined;
  afterEach(() => {
    release?.();
    release = undefined;
  });

  function arm(initiallyDown: boolean) {
    const state = { down: initiallyDown, sent: [] as string[] };
    const target = {
      fetch: Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = input instanceof Request ? input.url : input.toString();
          state.sent.push(`${init?.method ?? 'GET'} ${url}`);
          return new Response('{}');
        },
        { preconnect: fetch.preconnect },
      ),
    };
    const original = target.fetch;
    release = armWriteGuard(() => state.down, ['http://localhost'], target);
    return { state, target, original };
  }

  test('refuses a write to the server while it is down, sends reads, and sends everything once it is up', async () => {
    const { state, target } = arm(true);
    const refused = await rejectionOf(
      target.fetch('http://localhost/v1/workflows/w-1/cancel', { method: 'POST' }),
    );
    expect(refused).toBeInstanceOf(ServerUnreachableError);
    await target.fetch('http://localhost/v1/workflows');
    await target.fetch('http://localhost/v1/workflows/w-1/query/status', { method: 'POST' });
    expect(state.sent).toEqual([
      'GET http://localhost/v1/workflows',
      'POST http://localhost/v1/workflows/w-1/query/status',
    ]);

    state.down = false;
    await target.fetch('http://localhost/v1/workflows/w-1/cancel', { method: 'POST' });
    expect(state.sent).toHaveLength(3);
  });

  // A navigation cuts the reads in flight, which reads as a server that stopped answering, and the
  // page sends what it held back from `pagehide` right after (COR-3732).
  test('refuses no write once the page is going, and refuses again when it is shown again', async () => {
    let sentAsPageGoes: Promise<unknown> | undefined;
    let bureauCalls = 0;
    // Registered before the guard is armed, and still called after it, because this test's DOM calls
    // capturing listeners first. Chromium calls the listeners on `window` in the order they were
    // added, capturing or not, so there the guard has to be armed before a page adds its own.
    const leave = () => {
      sentAsPageGoes = bureauClient['bureau.tasks.cancel'](
        { taskId: 't' },
        {
          fetch: async () => {
            bureauCalls += 1;
            return Response.json({ jsonrpc: '2.0', id: 'x', result: { ok: true } });
          },
        },
      );
    };
    window.addEventListener('pagehide', leave);
    const { state, target } = arm(true);

    window.dispatchEvent(new window.Event('pagehide'));
    window.removeEventListener('pagehide', leave);
    await sentAsPageGoes;
    await target.fetch('http://localhost/v1/workflows/w-1/cancel', { method: 'POST' });
    expect(bureauCalls).toBe(1);
    expect(state.sent).toEqual(['POST http://localhost/v1/workflows/w-1/cancel']);

    // The back and forward cache shows the page again, and the server is still gone.
    window.dispatchEvent(new window.Event('pageshow'));
    const refused = await rejectionOf(
      target.fetch('http://localhost/v1/workflows/w-1/cancel', { method: 'POST' }),
    );
    expect(refused).toBeInstanceOf(ServerUnreachableError);
    expect(state.sent).toHaveLength(1);
  });

  test('lets a write to another origin through', async () => {
    const { state, target } = arm(true);
    await target.fetch('http://elsewhere.example/hook', { method: 'POST' });
    expect(state.sent).toEqual(['POST http://elsewhere.example/hook']);
  });

  test('makes the Bureau client refuse a write by operation, whatever fetch it was given', async () => {
    const { state } = arm(true);
    let sent = 0;
    const fetcher = async () => {
      sent += 1;
      return Response.json({ jsonrpc: '2.0', id: 'x', result: { ok: true } });
    };
    expect(
      await rejectionOf(bureauClient['bureau.tasks.cancel']({ taskId: 't' }, { fetch: fetcher })),
    ).toBeInstanceOf(ServerUnreachableError);
    expect(sent).toBe(0);
    await bureauClient['bureau.tasks.get']({ taskId: 't' }, { fetch: fetcher });
    expect(sent).toBe(1);
    state.down = false;
    await bureauClient['bureau.tasks.cancel']({ taskId: 't' }, { fetch: fetcher });
    expect(sent).toBe(2);
  });

  test('expires only the current host lifetime on an authentication failure', async () => {
    let expired = 0;
    const target = {
      fetch: Object.assign(
        async (_input: RequestInfo | URL, _init?: RequestInit) =>
          new Response(null, { status: 401 }),
        {
          preconnect: fetch.preconnect,
        },
      ),
    };
    release = armWriteGuard(
      () => false,
      ['http://localhost'],
      target,
      () => {
        expired += 1;
      },
    );
    await target.fetch('http://elsewhere.example/private');
    expect(expired).toBe(0);
    await target.fetch('http://localhost/bureau/jsonrpc');
    expect(expired).toBe(1);
  });

  test('binds requests to the lifetime identity and reports a host identity mismatch', async () => {
    const observed: { expected: string | null } = { expected: null };
    let mismatches = 0;
    const target = {
      fetch: Object.assign(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
          observed.expected = new Headers(init?.headers).get('x-interborough-expected-identity');
          return new Response(null, {
            status: 409,
            headers: { 'x-interborough-identity-mismatch': '1' },
          });
        },
        { preconnect: fetch.preconnect },
      ),
    };
    release = armWriteGuard(() => false, ['http://localhost'], target, undefined, {
      identity: { workspaceId: 'workspace-a', actorId: 'actor-a' },
      onMismatch: () => {
        mismatches += 1;
      },
    });
    await target.fetch('http://localhost/bureau/jsonrpc');
    expect(observed.expected).toBe(encodeURIComponent(JSON.stringify(['workspace-a', 'actor-a'])));
    expect(mismatches).toBe(1);
  });

  test('binds browser requests to the membership revision', async () => {
    const observed: { expected: string | null } = { expected: null };
    const target = {
      fetch: Object.assign(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
          observed.expected = new Headers(init?.headers).get('x-interborough-expected-identity');
          return new Response();
        },
        { preconnect: fetch.preconnect },
      ),
    };
    release = armWriteGuard(() => false, ['http://localhost'], target, undefined, {
      identity: { workspaceId: 'workspace', actorId: 'member', membershipRevision: 'revision-1' },
      onMismatch: () => {},
    });
    await target.fetch('http://localhost/bureau/jsonrpc');
    expect(observed.expected).toBe(
      encodeURIComponent(JSON.stringify(['workspace', 'member', 'revision-1'])),
    );
  });

  test('requests identity revalidation after a forbidden host response, without recursion on the principal probe', async () => {
    let revalidations = 0;
    const target = {
      fetch: Object.assign(
        async (_input: RequestInfo | URL, _init?: RequestInit) =>
          new Response(null, { status: 403 }),
        { preconnect: fetch.preconnect },
      ),
    };
    release = armWriteGuard(() => false, ['http://localhost'], target, undefined, {
      identity: { workspaceId: 'a', actorId: 'a' },
      onMismatch: () => {},
      onForbidden: () => {
        revalidations += 1;
      },
    });
    await target.fetch('http://localhost/bureau/jsonrpc');
    await target.fetch('http://localhost/api/v1/principal');
    expect(revalidations).toBe(1);
  });

  test('puts the previous fetch back', () => {
    const { target, original } = arm(false);
    expect(target.fetch).not.toBe(original);
    release?.();
    release = undefined;
    expect(target.fetch).toBe(original);
  });
});
