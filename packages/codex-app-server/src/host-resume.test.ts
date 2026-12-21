import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { expect, test } from 'bun:test';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';

import { CodexAppServerClient } from './client.ts';
import { CodexClientClosedError } from './errors.ts';
import { createCodexActiveTurns } from './host-lifecycle.ts';
import type { Turn } from './protocol/v2/Turn.ts';
import { PINNED_CODEX_VERSION } from './version.ts';

// spawn-free: both clients connect to the in-process WebSocket server over its Unix socket, which
// keeps one turn and one pending approval across the first client's departure, as the daemon does.
test.skipIf(process.platform === 'win32')(
  'a turn with a pending approval resumes on its original thread and the approval is asked once',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'codex-resume-'));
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
    const resumed: string[] = [];
    const decisions: unknown[] = [];
    ws.on('connection', (peer) => {
      peer.on('message', (raw) => {
        if (!Buffer.isBuffer(raw)) throw new Error('Expected a JSON-RPC text frame.');
        const message = JSON.parse(raw.toString('utf8')) as {
          id?: number;
          method?: string;
          params?: { threadId?: string };
          result?: { decision?: unknown };
        };
        if (message.method === 'initialize') {
          peer.send(
            JSON.stringify({
              id: message.id,
              result: { userAgent: `codex/${PINNED_CODEX_VERSION} (Fixture)` },
            }),
          );
        } else if (message.method === 'thread/resume') {
          resumed.push(String(message.params?.threadId));
          peer.send(
            JSON.stringify({
              id: message.id,
              result: { thread: { id: 'thread-1', turns: [activeTurn] } },
            }),
          );
          // The approval is still pending, so the server asks again for whoever resumes the thread.
          peer.send(
            JSON.stringify({
              id: 7,
              method: 'item/commandExecution/requestApproval',
              params: {
                kind: 'command',
                threadId: 'thread-1',
                turnId: 'turn-1',
                itemId: 'item-1',
                command: 'rm -rf build',
                cwd: root,
              },
            }),
          );
        } else if (message.id === 7) {
          decisions.push(message.result?.decision);
          peer.send(
            JSON.stringify({
              method: 'turn/completed',
              params: { threadId: 'thread-1', turn: completed },
            }),
          );
        }
      });
    });
    const turns = createCodexActiveTurns();
    const asked: string[] = [];
    const decision = Promise.withResolvers<'accept'>();
    const handlers = {
      commandExecution: (params: { command?: string | null }) => {
        asked.push(String(params.command));
        return decision.promise;
      },
    };
    let first: CodexAppServerClient | undefined;
    let second: CodexAppServerClient | undefined;
    try {
      server.listen(socket);
      await once(server, 'listening');
      first = await CodexAppServerClient.start({
        unixSocket: socket,
        approvals: turns.approvals(handlers),
      });
      const turn = await first.resumeActiveTurn('thread-1', 'turn-1');
      if (turn === undefined) throw new Error('Expected the server’s active turn.');
      const tracked = turns.track(turn);
      await waitUntil(() => asked.length === 1, { message: 'the approval to reach the handler' });
      expect(turns.pendingApprovals('thread-1')).toEqual([{ threadId: 'thread-1', requestId: 7 }]);

      // The first client departs with the turn running and the approval unanswered.
      await first.close();
      expect(await rejectionOf(turn.result)).toBeInstanceOf(CodexClientClosedError);
      expect(turns.active()).toEqual([{ threadId: 'thread-1', turnId: 'turn-1' }]);
      expect(turns.pendingApprovals('thread-1')).toHaveLength(1);

      second = await CodexAppServerClient.start({
        unixSocket: socket,
        approvals: turns.approvals(handlers),
      });
      await turns.recover(second);
      // The server asked again; the caller was not.
      await waitUntil(() => turns.pendingApprovals('thread-1').length === 1, {
        message: 'the re-asked approval to stay held',
      });
      expect(asked).toEqual(['rm -rf build']);
      expect(resumed).toEqual(['thread-1', 'thread-1']);

      decision.resolve('accept');
      expect(await tracked.settled).toEqual({
        kind: 'finished',
        result: { status: 'completed', turn: completed },
      });
      // One answer reached the server, on the same request, for the original thread.
      expect(decisions).toEqual(['accept']);
      expect(asked).toHaveLength(1);
    } finally {
      await Promise.allSettled([first?.close(), second?.close()]);
      for (const peer of ws.clients) peer.terminate();
      ws.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  },
);
