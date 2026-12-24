/**
 * What each transport does when a registration is refused, answered wrongly, answered late or cut
 * off: the caller's `connect()` rejects or stays pending, the worker never reports ready, and no
 * activity runs. The servers that answer wrongly offer a task, so an activity would run if the
 * worker accepted it.
 */
import { waitForCondition } from '@lostgradient/testing/fake-timers';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { quietFor } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { bunServerHost } from '../bun-host.ts';
import { activity, Engine, workflow } from '../index.ts';
import { serve } from '../server/index.ts';
import { LongPollWorker, RemoteWorker, type RemoteWorkerOptions } from './index.ts';

const ran: unknown[] = [];
const identity = {
  deploymentName: 'refusal',
  buildId: '1',
  workerId: 'refusal-worker',
  workflows: {
    greeting: {
      name: 'greeting',
      activities: {
        greet: async (input: unknown) => {
          ran.push(input);
          return 'done';
        },
      },
    },
  },
} satisfies Omit<RemoteWorkerOptions, 'serverUrl'>;

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  ran.length = 0;
});

function track<T extends Disposable>(worker: T): T {
  cleanups.push(() => worker[Symbol.dispose]());
  return worker;
}

const acknowledgement = {
  type: 'registerAck',
  protocolVersion: 8,
  workerId: identity.workerId,
  queue: 'default',
  concurrency: 10,
  acceptedManifestDigest: 'sha256:accepted',
  serverCapabilities: [],
  sessionGeneration: 1,
};
const task = {
  type: 'task',
  operationId: 'operation',
  attemptToken: 'attempt',
  activityName: 'greeting.greet',
  input: 'offered',
};

/** A WebSocket server that answers a `register` frame however the case says. */
function webSocketServer(answer: (socket: Bun.ServerWebSocket<unknown>) => void) {
  const received: Array<{ type: string }> = [];
  const server = Bun.serve({
    port: 0,
    fetch: (request, bunServer) =>
      bunServer.upgrade(request, { data: undefined })
        ? undefined
        : new Response('no', { status: 400 }),
    websocket: {
      message(socket, message) {
        const frame = JSON.parse(String(message)) as { type: string };
        received.push(frame);
        if (frame.type === 'register') answer(socket);
      },
    },
  });
  cleanups.push(() => server.stop(true));
  return { url: `ws://localhost:${String(server.port)}`, received };
}

const send = (socket: Bun.ServerWebSocket<unknown>, ...frames: object[]) => {
  for (const frame of frames) socket.send(JSON.stringify(frame));
};

describe('RemoteWorker registration', () => {
  const refusals: Array<[string, (socket: Bun.ServerWebSocket<unknown>) => void, string]> = [
    [
      'another protocol version is refused',
      (socket) =>
        send(socket, {
          type: 'registerError',
          code: 'unsupported_protocol_version',
          message: 'upgrade the worker SDK',
          supportedProtocolVersions: [9],
        }),
      'upgrade the worker SDK',
    ],
    [
      'the acknowledgement names another protocol version',
      (socket) => send(socket, { ...acknowledgement, protocolVersion: 9 }, task),
      'Server sent an unreadable registerAck: registerAck.protocolVersion must be 8',
    ],
    [
      'the acknowledgement is incomplete',
      (socket) => send(socket, { type: 'registerAck', protocolVersion: 8 }, task),
      'Server sent an unreadable registerAck',
    ],
    [
      'the refusal is unreadable',
      (socket) => send(socket, { type: 'registerError', code: 'from-the-future' }, task),
      'Server sent an unreadable registerError',
    ],
    [
      'the server answers with a protocol error',
      (socket) =>
        send(socket, { type: 'protocolError', code: 'invalid_message', message: 'no' }, task),
      'Server rejected the registration: no',
    ],
    [
      'the answer is not JSON',
      (socket) => {
        socket.send('hello');
        send(socket, task);
      },
      'Server sent an unreadable answer',
    ],
    [
      'the answer is of an unknown type',
      (socket) => send(socket, { type: 'welcome' }, task),
      'Server sent an unreadable answer',
    ],
    [
      'the answer is null',
      (socket) => {
        socket.send('null');
        send(socket, task);
      },
      'Server sent an unreadable answer',
    ],
    [
      'the connection closes during registration',
      (socket) => socket.close(),
      'WebSocket closed before worker registration completed',
    ],
  ];

  it.each(refusals)('rejects connect() when %s', async (_, answer, message) => {
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    cleanups.push(() => warnSpy.mockRestore());
    const { url, received } = webSocketServer(answer);
    const worker = track(new RemoteWorker({ ...identity, serverUrl: url }));

    expect(await throwingRejectionOf(worker.connect())).toThrow(message);
    expect(worker.ready).toBe(false);
    await quietFor(20);
    expect(ran).toEqual([]);
    expect(received.map((frame) => frame.type)).toEqual(['register']);
  });

  it('runs nothing and never reports ready while the registration is unacknowledged', async () => {
    const { url } = webSocketServer((socket) => send(socket, task));
    const worker = track(new RemoteWorker({ ...identity, serverUrl: url }));
    let settled = false;
    const connecting = worker.connect().finally(() => (settled = true));
    const rejection = throwingRejectionOf(connecting);

    await waitForCondition(() => worker.connected, { label: 'socket open' });
    await quietFor(20);

    expect(ran).toEqual([]);
    expect(settled).toBe(false);
    expect(worker.ready).toBe(false);
    await worker.disconnect();
    expect(await rejection).toThrow('disconnected before worker registration');
  });

  it('sends no activity heartbeat on a connection that is not acknowledged yet', async () => {
    const running = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let connections = 0;
    let first: Bun.ServerWebSocket<unknown> | undefined;
    const { url, received } = webSocketServer((socket) => {
      connections += 1;
      if (connections > 1) return;
      first = socket;
      send(socket, acknowledgement, task);
    });
    const worker = track(
      new RemoteWorker({
        ...identity,
        serverUrl: url,
        workflows: {
          greeting: {
            name: 'greeting',
            activities: {
              greet: async (_, context) => {
                running.resolve();
                await resume.promise;
                context?.heartbeat('progress');
                return 'done';
              },
            },
          },
        },
      }),
    );
    await worker.connect();
    await running.promise;
    first!.close();
    await waitForCondition(() => !worker.connected, { label: 'first socket closed' });
    const connecting = throwingRejectionOf(worker.connect());
    await waitForCondition(() => connections === 2, { label: 'second register' });

    resume.resolve();
    await quietFor(20);

    expect(received.map((frame) => frame.type)).toEqual(['register', 'register']);
    worker[Symbol.dispose]();
    expect(await connecting).toThrow('disposed');
  });

  it('reports ready only when a late acknowledgement arrives', async () => {
    let socket: Bun.ServerWebSocket<unknown> | undefined;
    const { url } = webSocketServer((accepted) => (socket = accepted));
    const worker = track(new RemoteWorker({ ...identity, serverUrl: url }));
    const connecting = worker.connect();

    await waitForCondition(() => socket !== undefined, { label: 'register received' });
    expect(worker.ready).toBe(false);
    send(socket!, acknowledgement);
    await connecting;

    expect(worker.ready).toBe(true);
  });
});

/** An HTTP server that answers a registration however the case says, and counts later requests. */
function longPollServer(answer: () => Response | Promise<Response>) {
  const requests: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      requests.push(`${request.method} ${new URL(request.url).pathname}`);
      return request.method === 'POST' && request.url.endsWith('/api/v1/worker-sessions')
        ? answer()
        : new Response(null, { status: 204 });
    },
  });
  cleanups.push(() => server.stop(true));
  return { url: `http://localhost:${String(server.port)}`, requests, server };
}

const session = () => Response.json({ sessionId: 'session', sessionToken: 'token' });

describe('LongPollWorker registration', () => {
  const refusals: Array<[string, () => Response, string]> = [
    [
      'another protocol version is refused',
      () => Response.json({ error: 'Unsupported worker protocol version' }, { status: 400 }),
      'HTTP 400 Unsupported worker protocol version',
    ],
    ['the credentials are refused', () => new Response('no', { status: 401 }), 'HTTP 401'],
    ['the answer carries no session', () => Response.json({ sessionId: 'session' }), 'session'],
    ['the answer is not JSON', () => new Response('<html></html>'), 'without a session'],
    ['the answer is null', () => new Response('null'), 'without a session'],
  ];

  it.each(refusals)('rejects connect() when %s', async (_, answer, message) => {
    const { url, requests } = longPollServer(answer);
    const worker = track(new LongPollWorker({ ...identity, serverUrl: url }));

    expect(await throwingRejectionOf(worker.connect())).toThrow(message);
    expect(worker.ready).toBe(false);
    expect(worker.running).toBe(false);
    await quietFor(20);
    expect(requests).toEqual(['POST /api/v1/worker-sessions']);
  });

  it('rejects connect() when the connection closes during registration', async () => {
    const held = Promise.withResolvers<Response>();
    const { url, requests, server } = longPollServer(() => held.promise);
    cleanups.push(() => held.resolve(session()));
    const worker = track(new LongPollWorker({ ...identity, serverUrl: url }));
    const rejection = throwingRejectionOf(worker.connect());

    await waitForCondition(() => requests.length === 1, { label: 'register received' });
    void server.stop(true);

    expect(await rejection).toThrow('LongPollWorker registration failed');
    expect(worker.ready).toBe(false);
    expect(worker.running).toBe(false);
  });

  it('reports ready only when a late acceptance arrives, then polls', async () => {
    const held = Promise.withResolvers<Response>();
    const { url, requests } = longPollServer(() => held.promise);
    const worker = track(new LongPollWorker({ ...identity, serverUrl: url }));
    const connecting = worker.connect();

    expect(worker.connect()).toBe(connecting);
    await waitForCondition(() => requests.length === 1, { label: 'register received' });
    await quietFor(20);
    expect(worker.ready).toBe(false);
    expect(requests).toHaveLength(1);
    held.resolve(session());
    await connecting;

    expect(worker.ready).toBe(true);
    await worker.connect();
    await waitForCondition(() => requests.some((line) => line.endsWith('/tasks')), {
      label: 'first poll',
    });
    await worker.stop();
  });

  it('rejects a pending connect() on stop() and stays unready', async () => {
    const held = Promise.withResolvers<Response>();
    const { url, requests } = longPollServer(() => held.promise);
    const worker = track(new LongPollWorker({ ...identity, serverUrl: url }));
    const rejection = throwingRejectionOf(worker.connect());

    await waitForCondition(() => requests.length === 1, { label: 'register received' });
    await worker.stop();
    held.resolve(session());

    expect(await rejection).toThrow('stopped before registration completed');
    expect(worker.ready).toBe(false);
    expect(requests).toHaveLength(1);
  });

  it('rejects a connect() made while start() is retrying, and start() keeps trying', async () => {
    const { url } = longPollServer(() => new Response(null, { status: 503 }));
    const worker = track(new LongPollWorker({ ...identity, serverUrl: url }));
    worker.start();

    expect(await throwingRejectionOf(worker.connect())).toThrow('HTTP 503');
    expect(worker.running).toBe(true);
    await worker.stop();
  });
});

describe('a rejection never repeats a credential', () => {
  const secret = 'SENTINELSECRET';
  const headers = { 'X-API-Key': `${secret}\nOTHER=1` };

  async function message(connecting: () => Promise<unknown>): Promise<string> {
    try {
      await connecting();
    } catch (error) {
      return (error as Error).message;
    }
    return 'resolved';
  }

  it.each([
    [
      'a long-polling header with a line break',
      () =>
        track(
          new LongPollWorker({ ...identity, serverUrl: 'http://localhost:1', headers }),
        ).connect(),
    ],
    [
      'a WebSocket header with a line break',
      () =>
        track(new RemoteWorker({ ...identity, serverUrl: 'ws://localhost:1', headers })).connect(),
    ],
    [
      'a long-polling URL that cannot be parsed',
      () =>
        track(new LongPollWorker({ ...identity, serverUrl: `localhost?key=${secret}` })).connect(),
    ],
    [
      'a WebSocket URL that cannot be parsed',
      async () => new RemoteWorker({ ...identity, serverUrl: `ws://user:${secret}@[` }),
    ],
    [
      'a WebSocket URL whose queue conflicts',
      async () =>
        new RemoteWorker({
          ...identity,
          queue: 'b',
          serverUrl: `ws://user:${secret}@localhost/v1/tasks/a/stream?key=${secret}`,
        }),
    ],
  ])('for %s', async (_, connecting) => {
    const said = await message(connecting);

    expect(said).not.toBe('resolved');
    expect(said).not.toContain(secret);
  });
});

describe('a served engine', () => {
  const greet = activity({ name: 'greet', execute: async (input: string) => input });
  const greeting = workflow({ name: 'greeting' })
    .activities({ greet })
    .execute(async function* (context, input: string) {
      return yield* context.run(greet, input);
    });

  async function served() {
    const engine = new Engine({ activityExecution: { mode: 'remote', queue: 'default' } });
    engine.register(greeting);
    const server = serve({
      host: bunServerHost,
      engine,
      port: 0,
      auth: { apiKeys: ['fake-key-not-a-secret'], defaultApiKeyScopes: ['workers:write'] },
    });
    cleanups.push(async () => {
      await server[Symbol.asyncDispose]();
      await engine[Symbol.asyncDispose]();
    });
    await engine.start('greeting', 'offered');
    return `localhost:${String(server.port)}`;
  }

  it('refuses a wrong key on both transports before any work starts', async () => {
    const host = await served();
    const headers = { 'X-API-Key': 'another-fake-key' };
    const socket = track(new RemoteWorker({ ...identity, serverUrl: `ws://${host}`, headers }));
    const poller = track(new LongPollWorker({ ...identity, serverUrl: `http://${host}`, headers }));

    await throwingRejectionOf(socket.connect());
    expect(await throwingRejectionOf(poller.connect())).toThrow('HTTP 401');
    expect([socket.ready, poller.ready]).toEqual([false, false]);
    expect(ran).toEqual([]);
  });

  it('refuses to start over storage without conditionalBatch', async () => {
    const engine = new Engine();
    cleanups.push(() => engine[Symbol.asyncDispose]());
    const capabilities = engine.storage.capabilities();
    engine.storage.capabilities = () => ({ ...capabilities, conditionalBatch: false });

    expect(() => serve({ host: bunServerHost, engine, port: 0 })).toThrow('conditionalBatch');
  });
});
