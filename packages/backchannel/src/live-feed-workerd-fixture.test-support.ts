/**
 * A Durable Object that serves the live feed, for the workerd tests. Its sessions are names a
 * test makes up; none is a credential.
 */

import { z } from 'zod';

import type { HibernatableSocket, HibernationContext } from './hibernating-socket.ts';
import { createHibernatingLiveFeed } from './hibernating-websocket.ts';
import { defineOperation } from './operation-registry.ts';
import { anonymousPrincipal } from './principal.ts';
import { createSqliteReplayLog, type ReplayStorage } from './sqlite-replay-live-backend.ts';

type Context = HibernationContext & {
  readonly storage: ReplayStorage & { transactionSync<Value>(body: () => Value): Value };
};

type SocketPair = new () => {
  0: HibernatableSocket;
  1: HibernatableSocket;
};

type Event = { kind: string; sequence: number; cursor: string; emittedAtMs: number };

const eventSchema = z.object({
  kind: z.string(),
  sequence: z.number(),
  cursor: z.string(),
  emittedAtMs: z.number(),
});

export class Feed {
  readonly #context: Context;
  readonly #log;
  readonly #feed;

  constructor(context: Context) {
    // Every construction is a wake: an idle object logs nothing.
    console.log('feed constructed');
    this.#context = context;
    const log = createSqliteReplayLog<Event>({
      storage: context.storage,
      retention: { maxRows: 100, maxAgeMilliseconds: 600_000 },
    });
    this.#log = log;
    context.storage.sql.exec('CREATE TABLE IF NOT EXISTS jobs (sequence INTEGER PRIMARY KEY)');
    const follow = defineOperation({
      name: 'probe.follow',
      kind: 'subscription',
      mcpExposable: false,
      summary: 'Follow a feed',
      destructive: false,
      inputSchema: z.object({ feed: z.string(), fromCursor: z.string().optional() }),
      outputSchema: z.object({ subscriptionId: z.string() }),
      eventSchema,
      access: { kind: 'public' },
      transports: { http: true, jsonRpcHttp: false, jsonRpcWebSocket: true, jsonRpcStdio: false },
      unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
      invoke: async ({ input }) => {
        const iterable = log.follow(input.feed, { fromCursor: input.fromCursor });
        return {
          subscriptionId: 'sub',
          envelope: { subscriptionId: 'sub' },
          iterable,
          close: () => iterable.close(),
        };
      },
    });
    this.#feed = createHibernatingLiveFeed<Event>({
      operations: [follow],
      host: {},
      context,
      log,
      restoreSession: () => anonymousPrincipal(),
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const parameter = (name: string) => url.searchParams.get(name) ?? '';
    if (url.pathname === '/live') {
      const pair = new (globalThis as unknown as { WebSocketPair: SocketPair }).WebSocketPair();
      const session = parameter('session');
      await this.#feed.accept(request, pair[1], { session, tags: [`session:${session}`] });
      return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
    }
    if (url.pathname === '/append') return this.#append(url);
    if (url.pathname === '/close') this.#feed.closeByTag(`session:${parameter('session')}`);
    return new Response('ok');
  }

  /** The application's write and the log's row, in one transaction. */
  async #append(url: URL): Promise<Response> {
    const sequence = Number(url.searchParams.get('sequence'));
    try {
      this.#context.storage.transactionSync(() => {
        this.#context.storage.sql.exec('INSERT INTO jobs (sequence) VALUES (?)', sequence);
        this.#log.append('jobs', {
          kind: 'job',
          sequence,
          cursor: String(sequence),
          emittedAtMs: sequence,
        });
        if (url.searchParams.has('fail')) throw new Error('rolled back');
      });
    } catch {
      // The rollback is the point; what follows reports what is left.
    }
    if (!url.searchParams.has('silent')) await this.#feed.publish();
    const [jobs] = this.#context.storage.sql.exec('SELECT COUNT(*) AS count FROM jobs').toArray();
    return Response.json({ head: this.#log.position('jobs').head, jobs: Number(jobs?.['count']) });
  }

  async webSocketMessage(socket: HibernatableSocket, data: string | ArrayBuffer): Promise<void> {
    console.log('feed message');
    await this.#feed.message(socket, data);
  }

  webSocketClose(socket: HibernatableSocket, code: number, reason: string): void {
    this.#feed.close(socket, code, reason);
  }
}

type Environment = {
  FEED: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
};

export default {
  fetch(request: Request, environment: Environment): Promise<Response> {
    return environment.FEED.get(environment.FEED.idFromName('feed')).fetch(request);
  },
};
