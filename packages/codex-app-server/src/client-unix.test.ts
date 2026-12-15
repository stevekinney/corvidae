import { expect, test } from 'bun:test';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';

import { CodexAppServerClient } from './client.ts';
import type { Turn } from './protocol/v2/Turn.ts';
import { PINNED_CODEX_VERSION } from './version.ts';

// The server replies with the active turn, followed immediately by its terminal notification.
// Closing the initial client must leave the server available to the reconnecting client.
// spawn-free: both clients connect to the in-process WebSocket fixture over its Unix socket.
test.skipIf(process.platform === 'win32')(
  'reattaches a native turn over a Unix socket',
  async () => {
    const root = await mkdtemp('/tmp/codex-unix-client-');
    const socket = join(root, 'rpc.sock');
    const server = createServer();
    const ws = new WebSocketServer({ server });
    const activeTurn: Turn = {
      id: 'turn-1',
      rootTurnId: null,
      status: 'inProgress',
      items: [],
      itemsView: 'full',
      error: null,
      startedAt: null,
      completedAt: null,
      durationMs: null,
    };
    const completed: Turn = { ...activeTurn, status: 'completed' };
    let first: CodexAppServerClient | undefined;
    let second: CodexAppServerClient | undefined;
    ws.on('connection', (peer) => {
      peer.on('message', (raw) => {
        if (!Buffer.isBuffer(raw)) throw Error('Expected a JSON-RPC text frame.');
        const request = JSON.parse(raw.toString('utf8')) as { id?: number; method: string };
        if (request.method === 'initialize') {
          peer.send(
            JSON.stringify({
              id: request.id,
              result: { userAgent: `codex/${PINNED_CODEX_VERSION} (Fixture)` },
            }),
          );
        } else if (request.method === 'thread/resume') {
          peer.send(
            JSON.stringify({
              id: request.id,
              result: { thread: { id: 'thread-1', turns: [activeTurn] } },
            }),
          );
          peer.send(
            JSON.stringify({
              method: 'turn/completed',
              params: { threadId: 'thread-1', turn: completed },
            }),
          );
        }
      });
    });
    try {
      server.listen(socket);
      await once(server, 'listening');
      first = await CodexAppServerClient.start({ unixSocket: socket });
      await first.close();
      second = await CodexAppServerClient.start({ unixSocket: socket });
      const turn = await second.resumeActiveTurn('thread-1', 'turn-1');
      if (turn === undefined) throw Error('Expected the server’s active turn.');
      expect(turn.id).toBe('turn-1');
      expect(await turn.result).toEqual({ status: 'completed', turn: completed });
    } finally {
      await Promise.allSettled([first?.close(), second?.close()]);
      for (const peer of ws.clients) peer.terminate();
      ws.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  },
);
