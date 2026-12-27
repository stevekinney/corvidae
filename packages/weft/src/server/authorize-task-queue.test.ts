/**
 * COR-3273: `authorizeTaskQueue` over a real `serve()`, on every route a Worker uses and both of its
 * path prefixes. The caller that is refused holds `workers:write` and a real attempt's own token, so
 * only the option stands between it and the task.
 */
import { principalFromApiKey } from '@lostgradient/backchannel';
import { MemoryStorage } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { bunServerHost } from '@lostgradient/weft/bun';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';

import { Engine } from '../core/engine.ts';
import { RemoteWorker } from '../worker/index.ts';
import { manifestForActivities } from '../worker/registry-fixtures.test-support.ts';
import { serve, type ServeOptions, type WeftServer } from './index.ts';
import type { TaskQueueAuthorizationRequest } from './task-queue-authorization.ts';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

type Options = Pick<ServeOptions, 'authorizeTaskQueue' | 'workerAdmissionPolicy'>;

/** A server whose every API key names its own caller, each holding `workers:write` alone. */
function start(options: Options, authenticated = true) {
  const storage = new MemoryStorage();
  const engine = new Engine({ storage });
  const server = serve({
    host: bunServerHost,
    engine,
    port: 0,
    hostname: '127.0.0.1',
    ...(authenticated
      ? {
          auth: {
            auditSink: () => {},
            resolveApiKeyPrincipal: async (key: string) =>
              principalFromApiKey({ subject: key, scopes: ['workers:write'] }),
          },
        }
      : { unauthenticatedAccess: 'allow' as const }),
    ...options,
  });
  cleanups.push(
    () => engine[Symbol.dispose](),
    () => server.stop(),
  );
  return { server, storage };
}

async function dispatch(server: WeftServer, queue = 'private'): Promise<string> {
  const operationId = crypto.randomUUID();
  await server.dispatchTask({
    operationId,
    activityName: 'checkout.charge',
    workflowType: 'checkout',
    input: { amount: 1 },
    queue,
  });
  return operationId;
}

async function call(
  server: WeftServer,
  caller: string,
  method: string,
  path: string,
  body?: object,
  headers: Record<string, string> = {},
) {
  const response = await fetch(new URL(path, server.url), {
    method,
    headers: { 'x-api-key': caller, 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return {
    status: response.status,
    json: text === '' ? undefined : (JSON.parse(text) as Record<string, unknown>),
  };
}

const manifest = manifestForActivities(['checkout.charge']);

function remote(server: WeftServer, caller: string, prefix: string, queue = 'private') {
  const worker = new RemoteWorker({
    serverUrl: `${server.url.replace(/^http/, 'ws').replace(/\/$/, '')}${prefix}/tasks/${queue}/stream`,
    workerId: `${caller}-worker`,
    headers: { 'x-api-key': caller },
    deploymentName: 'checkout',
    buildId: 'b1',
    workflows: { checkout: { name: 'checkout', activities: { charge: async () => 1 } } },
  });
  cleanups.push(() => worker[Symbol.dispose]());
  return worker;
}

/** Only `owner` may use the queue named `private`. */
const onlyOwner = ({ principal, queue }: TaskQueueAuthorizationRequest): boolean =>
  queue !== 'private' || (principal.method !== 'unauthenticated' && principal.subject === 'owner');

async function ledger(storage: MemoryStorage): Promise<string[]> {
  const rows: string[] = [];
  for await (const [key, value] of storage.scan('task-'))
    rows.push(`${key} ${Buffer.from(value).toString('base64')}`);
  return rows;
}

describe.each(['/v1', '/api/v1'])('`authorizeTaskQueue` on %s', (prefix) => {
  it('refuses a poll, a heartbeat and a result with 403, before the task is read or changed', async () => {
    const { server, storage } = start({ authorizeTaskQueue: onlyOwner });
    const operationId = await dispatch(server);
    const poll = `${prefix}/tasks/private?activity=checkout.charge&timeout=0`;

    let before = await ledger(storage);
    const read = spyOn(storage, 'get');
    expect(await call(server, 'other', 'GET', poll)).toEqual({
      status: 403,
      json: { error: 'Forbidden' },
    });
    expect(read).not.toHaveBeenCalled();
    expect(await ledger(storage)).toEqual(before);

    const claimed = await call(server, 'owner', 'GET', poll);
    expect(claimed.status).toBe(200);
    const { workerId, attemptToken } = claimed.json!;
    const attempt = { operationId, workerId, attemptToken };
    before = await ledger(storage);
    read.mockClear();
    for (const [path, body] of [
      ['heartbeat', attempt],
      ['result', { ...attempt, status: 'completed', value: 'forged' }],
    ] as const) {
      expect(
        await call(server, 'other', 'POST', `${prefix}/tasks/private/${path}`, body),
        path,
      ).toEqual({ status: 403, json: { error: 'Forbidden' } });
    }
    expect(read).not.toHaveBeenCalled();
    expect(await ledger(storage)).toEqual(before);

    const settled = await call(server, 'owner', 'POST', `${prefix}/tasks/private/result`, {
      ...attempt,
      status: 'completed',
      value: 'real',
    });
    expect(settled.status).toBe(200);
  });

  it('refuses a long-poll session, and every call on one the host no longer admits', async () => {
    let closed = false;
    const { server, storage } = start({
      authorizeTaskQueue: (request) => !closed && onlyOwner(request),
    });
    const sessions = `${prefix}/worker-sessions`;
    const registration = { queue: 'private', manifest };
    expect(await call(server, 'other', 'POST', sessions, registration)).toMatchObject({
      status: 403,
    });
    expect(server.registry.getAll()).toEqual([]);

    const opened = await call(server, 'owner', 'POST', sessions, registration);
    expect(opened.status).toBe(200);
    const session = `${sessions}/${opened.json!['sessionId'] as string}`;
    const token = { 'Weft-Worker-Session-Token': opened.json!['sessionToken'] as string };
    await dispatch(server);
    const before = await ledger(storage);
    closed = true;
    const attempt = { operationId: 'any', attemptToken: 'any', status: 'completed' };
    for (const [method, path, body] of [
      ['GET', 'tasks?timeout=0', undefined],
      ['POST', 'heartbeat', {}],
      ['POST', 'heartbeat', attempt],
      ['POST', 'results', attempt],
    ] as const) {
      const answered = await call(server, 'owner', method, `${session}/${path}`, body, token);
      expect(answered, path).toEqual({ status: 403, json: { error: 'Forbidden' } });
    }
    expect(await ledger(storage)).toEqual(before);
  });

  it('refuses a WebSocket at its upgrade', async () => {
    const { server } = start({ authorizeTaskQueue: onlyOwner });
    expect(await rejectionOf(remote(server, 'other', prefix).connect())).toBeInstanceOf(Error);
    expect(server.registry.getAll()).toEqual([]);
    await remote(server, 'owner', prefix).connect();
    await remote(server, 'other', prefix, 'shared').connect();
    expect(server.registry.getAll().map(({ queue }) => queue)).toEqual(['private', 'shared']);
  });

  it('is told the queue, the transport and the Worker each request states', async () => {
    const asked: Omit<TaskQueueAuthorizationRequest, 'principal'>[] = [];
    const { server } = start({
      authorizeTaskQueue: ({ principal: _principal, ...request }) => {
        asked.push(request);
        return true;
      },
    });
    await call(
      server,
      'owner',
      'GET',
      `${prefix}/tasks/private?activity=checkout.charge&timeout=0`,
    );
    await call(server, 'owner', 'POST', `${prefix}/tasks/private/heartbeat`, { workerId: 'w-1' });
    await call(server, 'owner', 'POST', `${prefix}/tasks/private/result`, { workerId: 'w-1' });
    const opened = await call(server, 'owner', 'POST', `${prefix}/worker-sessions`, {
      queue: 'private',
      manifest,
    });
    await remote(server, 'owner', prefix).connect();
    const queue = 'private';
    expect(asked).toEqual([
      { queue, transport: 'long-poll' },
      { queue, transport: 'long-poll', workerId: 'w-1' },
      { queue, transport: 'long-poll', workerId: 'w-1' },
      { queue, transport: 'long-poll', workerId: opened.json!['sessionId'] as string },
      { queue, transport: 'websocket' },
    ]);
  });
});

describe('`authorizeTaskQueue`', () => {
  it('left out, admits every caller that holds the scope', async () => {
    const { server } = start({});
    const operationId = await dispatch(server);
    const claimed = await call(
      server,
      'other',
      'GET',
      '/v1/tasks/private?activity=checkout.charge&timeout=0',
    );
    expect(claimed.json).toMatchObject({ operationId });
    await remote(server, 'other', '/v1').connect();
  });

  it('refuses when it throws, and when it answers anything but `true`', async () => {
    const reported = spyOn(console, 'error').mockImplementation(() => {});
    cleanups.push(() => reported.mockRestore());
    for (const authorizeTaskQueue of [
      () => {
        throw new Error('the directory is down');
      },
      (async () => true) as unknown as () => boolean,
    ]) {
      const { server } = start({ authorizeTaskQueue });
      const answered = await call(server, 'owner', 'GET', '/v1/tasks/private?activity=a&timeout=0');
      expect(answered).toEqual({ status: 403, json: { error: 'Forbidden' } });
    }
    expect(reported).toHaveBeenCalledTimes(1);
  });

  it('is given the shared local caller when the server authenticates nobody', async () => {
    const methods: string[] = [];
    const { server } = start(
      {
        authorizeTaskQueue: ({ principal }) => {
          methods.push(principal.method);
          return true;
        },
      },
      false,
    );
    await call(server, 'anyone', 'GET', '/v1/tasks/private?activity=a&timeout=0');
    await remote(server, 'anyone', '/v1').connect();
    expect(methods).toEqual(['unauthenticated-local', 'unauthenticated-local']);
  });
});
