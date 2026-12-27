/**
 * Stand-ins for `codex app-server daemon`: an in-process App Server on a Unix socket inside the
 * Codex home, and (when run as a script) the daemon command that reports that socket. The script
 * records each action in `daemon.log`; a `fail-<action>` file makes that action fail once.
 */
import { once } from 'node:events';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';

import { PINNED_CODEX_VERSION } from './version.ts';

interface FakeRequest {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

/** `waiting` is an active thread whose turn is waiting for an approval. */
type FakeThreadStatus = 'idle' | 'active' | 'waiting';

function threadStatus(status: FakeThreadStatus | undefined) {
  if (status === undefined) return { type: 'notLoaded' };
  if (status === 'idle') return { type: 'idle' };
  return { type: 'active', activeFlags: status === 'waiting' ? ['waitingOnApproval'] : [] };
}

export interface FakeDaemon {
  /** A new real directory, short enough to hold a Unix socket, to use as the Codex home. */
  readonly home: string;
  /** The daemon command to pass as the Codex executable. */
  readonly executable: string;
  readonly socket: string;
  /** Every request the server received, `initialize` excepted. */
  readonly requests: FakeRequest[];
  /** The loaded threads and the status the server reports for each. */
  readonly threads: Map<string, FakeThreadStatus>;
  /** The daemon actions run so far, in order. */
  actions(): Promise<string[]>;
  /** Makes the next run of `action` fail. */
  failOnce(action: 'start' | 'restart' | 'version'): void;
  close(): Promise<void>;
}

/** Starts the fake server. Loaded threads are listed one per page. */
export async function startFakeDaemon(): Promise<FakeDaemon> {
  const home = await realpath(await mkdtemp('/tmp/codex-managed-'));
  const socket = join(home, 's.sock');
  const executable = join(home, 'codex');
  const log = join(home, 'daemon.log');
  const requests: FakeRequest[] = [];
  const threads = new Map<string, FakeThreadStatus>();
  const server = createServer();
  const ws = new WebSocketServer({ server });
  let turns = 0;

  function answer(method: string, params: Record<string, unknown>): unknown {
    if (method === 'thread/loaded/list') {
      const ids = [...threads.keys()];
      const at = Number(params['cursor'] ?? 0);
      return {
        data: ids.slice(at, at + 1),
        nextCursor: at + 1 < ids.length ? String(at + 1) : null,
      };
    }
    if (method === 'thread/read') {
      const id = String(params['threadId']);
      return { thread: { id, status: threadStatus(threads.get(id)), turns: [] } };
    }
    if (method === 'thread/start') return { thread: { id: 'thread-1', turns: [] } };
    if (method === 'thread/resume' || method === 'thread/fork') {
      return { thread: { id: String(params['threadId']), turns: [] } };
    }
    if (method === 'turn/start') {
      turns += 1;
      return { turn: { id: `turn-${turns}`, status: 'inProgress', items: [], error: null } };
    }
    return {};
  }

  ws.on('connection', (peer) => {
    peer.on('message', (raw) => {
      if (!Buffer.isBuffer(raw)) throw new Error('Expected a JSON-RPC text frame.');
      const message = JSON.parse(raw.toString('utf8')) as {
        id?: number;
        method: string;
        params?: Record<string, unknown>;
      };
      if (message.id === undefined) return;
      if (message.method === 'initialize') {
        const result = { userAgent: `codex/${PINNED_CODEX_VERSION} (Fixture)` };
        peer.send(JSON.stringify({ id: message.id, result }));
        return;
      }
      const params = message.params ?? {};
      requests.push({ method: message.method, params });
      peer.send(JSON.stringify({ id: message.id, result: answer(message.method, params) }));
    });
  });
  server.listen(socket);
  await once(server, 'listening');
  writeFileSync(
    executable,
    `#!/bin/sh\nexec "${process.execPath}" "${import.meta.filename}" "${home}" "$@"\n`,
  );
  await chmod(executable, 0o700);
  await writeFile(join(home, 'socket'), socket);

  return {
    home,
    executable,
    socket,
    requests,
    threads,
    async actions() {
      if (!existsSync(log)) return [];
      const logged = await readFile(log, 'utf8');
      return logged.trim().split('\n');
    },
    failOnce(action) {
      writeFileSync(join(home, `fail-${action}`), '');
    },
    async close() {
      for (const peer of ws.clients) peer.terminate();
      ws.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(home, { recursive: true, force: true });
    },
  };
}

if (import.meta.main) {
  const [directory = '', , , action = ''] = process.argv.slice(2);
  appendFileSync(join(directory, 'daemon.log'), `${action}\n`);
  const failure = join(directory, `fail-${action}`);
  if (existsSync(failure)) {
    rmSync(failure);
    process.exit(1);
  }
  const socketPath = readFileSync(join(directory, 'socket'), 'utf8');
  process.stdout.write(
    `${JSON.stringify({ socketPath, appServerVersion: PINNED_CODEX_VERSION })}\n`,
  );
}
