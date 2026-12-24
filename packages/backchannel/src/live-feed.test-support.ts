/**
 * A Durable Object stood up in memory for the live feed's tests: a real SQLite database, sockets
 * that carry tags, an attachment and a `readyState`, and a `sync` a test can hold back.
 */

import { Database } from 'bun:sqlite';
import { z } from 'zod';

import type { HibernatableSocket, HibernationContext } from './hibernating-socket.ts';
import {
  createHibernatingLiveFeed,
  type HibernatingLiveFeed,
  type HibernatingLiveFeedOptions,
} from './hibernating-websocket.ts';
import { defineOperation } from './operation-registry.ts';
import { anonymousPrincipal } from './principal.ts';
import {
  createSqliteReplayLog,
  type ReplayRetention,
  type SqliteReplayLog,
} from './sqlite-replay-live-backend.ts';

export type Event = {
  readonly kind: string;
  readonly sequence: number;
  readonly cursor: string;
  readonly emittedAtMs: number;
};

export const event = (sequence: number, kind = 'job'): Event => ({
  kind,
  sequence,
  cursor: String(sequence),
  emittedAtMs: sequence,
});

export type TestSocket = HibernatableSocket & {
  /** Every frame sent, parsed. */
  readonly sent: Record<string, unknown>[];
  /** The code it was closed with. */
  closedWith?: number | undefined;
  readyState: number;
  tags: string[];
};

export function createTestSocket(receive?: (message: string) => void): TestSocket {
  let attachment: unknown;
  const socket: TestSocket = {
    sent: [],
    readyState: 1,
    tags: [],
    send(message) {
      if (socket.readyState !== 1) throw new Error('send after close');
      socket.sent.push(JSON.parse(message) as Record<string, unknown>);
      receive?.(message);
    },
    close(code) {
      socket.readyState = 2;
      socket.closedWith ??= code;
    },
    serializeAttachment(value) {
      if (JSON.stringify(value).length > 16_384) throw new Error('attachment too large');
      attachment = structuredClone(value);
    },
    deserializeAttachment: () => structuredClone(attachment),
  };
  return socket;
}

function createTestStorage() {
  const database = new Database(':memory:');
  const gate: { held: PromiseWithResolvers<void> | undefined; failures: number } = {
    held: undefined,
    failures: 0,
  };
  return {
    gate,
    sql: {
      exec(query: string, ...bindings: (string | number)[]) {
        const rows = database.query(query).all(...bindings) as Record<string, unknown>[];
        return { toArray: () => rows };
      },
    },
    sync: (): Promise<void> => gate.held?.promise ?? Promise.resolve(),
    transaction: (body: () => void) => database.transaction(body)(),
  };
}

export type TestSession = { allowed: boolean; scopes: string[] };

export function createTestLiveFeed(
  options: {
    retention?: Partial<ReplayRetention>;
    denied?: Set<string>;
    overrides?: Partial<HibernatingLiveFeedOptions<Event>>;
    eventSchema?: z.ZodType;
    now?: () => number;
  } = {},
) {
  const storage = createTestStorage();
  const log: SqliteReplayLog<Event> = createSqliteReplayLog<Event>({
    storage,
    retention: { maxRows: 100, maxAgeMilliseconds: 60_000, ...options.retention },
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const sockets: TestSocket[] = [];
  const autoResponses: unknown[] = [];
  const context: HibernationContext = {
    acceptWebSocket(socket, tags) {
      (socket as TestSocket).tags = tags ?? [];
      sockets.push(socket as TestSocket);
    },
    getWebSockets: (tag) =>
      sockets.filter((socket) => tag === undefined || socket.tags.includes(tag)),
    getTags: (socket) => (socket as TestSocket).tags,
    setWebSocketAutoResponse: (pair) => autoResponses.push(pair),
  };
  const sessions = new Map<string, TestSession>();
  const denied = options.denied ?? new Set<string>();
  const commands: unknown[] = [];

  const follow = defineOperation({
    name: 'probe.follow',
    kind: 'subscription',
    mcpExposable: false,
    summary: 'Follow a feed',
    destructive: false,
    inputSchema: z.object({ feed: z.string(), fromCursor: z.string().optional() }),
    outputSchema: z.object({ subscriptionId: z.string(), cursor: z.string() }),
    eventSchema:
      options.eventSchema ??
      z.object({
        kind: z.string(),
        sequence: z.number(),
        cursor: z.string(),
        emittedAtMs: z.number(),
      }),
    access: { kind: 'public' },
    authorize: async ({ input }) =>
      denied.has(input.feed)
        ? { allowed: false, classification: 'forbidden', reason: 'no' }
        : { allowed: true },
    transports: { http: true, jsonRpcHttp: false, jsonRpcWebSocket: true, jsonRpcStdio: false },
    unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
    invoke: async ({ input }) => {
      const iterable = log.follow(input.feed, { fromCursor: input.fromCursor });
      return {
        subscriptionId: 'sub',
        envelope: { subscriptionId: 'sub', cursor: input.fromCursor ?? '-1' },
        iterable,
        close: () => iterable.close(),
      };
    },
  });
  const command = defineOperation({
    name: 'probe.command',
    mcpExposable: false,
    summary: 'Record a command',
    destructive: true,
    inputSchema: z.object({ value: z.string() }),
    outputSchema: z.object({ value: z.string() }),
    access: { kind: 'public' },
    transports: { http: false, jsonRpcHttp: false, jsonRpcWebSocket: true, jsonRpcStdio: false },
    unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
    invoke: async ({ input }) => {
      commands.push(input.value);
      return input;
    },
  });

  const feed: HibernatingLiveFeed = createHibernatingLiveFeed<Event>({
    operations: [follow, command],
    host: {},
    context,
    log,
    restoreSession: (session) => {
      const found = sessions.get((session as { id: string }).id);
      return found?.allowed === true ? anonymousPrincipal() : undefined;
    },
    ...options.overrides,
  });

  const upgrade = new Request('https://feed.test/live', { headers: { upgrade: 'websocket' } });

  return {
    storage,
    log,
    feed,
    sockets,
    sessions,
    denied,
    commands,
    autoResponses,
    context,
    operations: [follow, command] as const,
    async open(id = 'a', tags: string[] = []) {
      sessions.set(id, sessions.get(id) ?? { allowed: true, scopes: [] });
      const socket = createTestSocket();
      const accepted = await feed.accept(upgrade, socket, { session: { id }, tags });
      return Object.assign(socket, { accepted });
    },
    async subscribe(
      socket: TestSocket,
      input: { feed: string; fromCursor?: string } = { feed: 'jobs' },
      requestId = 1,
    ): Promise<string> {
      await feed.message(
        socket,
        JSON.stringify({ jsonrpc: '2.0', id: requestId, method: 'probe.follow', params: input }),
      );
      const acknowledgement = socket.sent.find((frame) => frame['id'] === requestId);
      const result = acknowledgement?.['result'] as { subscriptionId?: string } | undefined;
      return result?.subscriptionId ?? '';
    },
    append(sequence: number, name = 'jobs') {
      storage.transaction(() => log.append(name, event(sequence)));
    },
  };
}

/** The delivered sequences and the other notifications, in order. */
export function frames(socket: TestSocket): unknown[] {
  return socket.sent.flatMap((frame): unknown[] => {
    const params = frame['params'] as Record<string, unknown> | undefined;
    switch (frame['method']) {
      case 'weft.events.deliver':
        return [(params?.['envelope'] as Event | undefined)?.sequence];
      case 'weft.events.replay-complete':
        return [`caught-up:${String(params?.['cursor'])}`];
      case 'weft.events.reload':
        return [`reload:${String(params?.['cursor'])}`];
      case 'weft.events.terminated':
        return [`terminated:${String((params?.['fault'] as { code?: string } | undefined)?.code)}`];
      default:
        return [];
    }
  });
}
