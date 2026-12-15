import { connect } from 'node:net';
import { PassThrough, Writable } from 'node:stream';
import { WebSocket } from 'ws';

import type { ExitStatus, ServerProcess } from './server-process';

/** What the JSON-RPC client owns, whether it launched a process or attached to one. */
export type ServerTransport = Pick<
  ServerProcess,
  'input' | 'output' | 'pid' | 'closed' | 'terminate'
>;

/** The App Server's private Unix control socket speaks WebSocket JSON-RPC. */
export async function connectUnixServer(
  socketPath: string,
  limits: { maxLineBytes: number; handshakeTimeout: number },
): Promise<ServerTransport> {
  const socket = new WebSocket('ws://localhost', {
    createConnection: () => connect(socketPath),
    maxPayload: limits.maxLineBytes,
    handshakeTimeout: limits.handshakeTimeout,
    perMessageDeflate: false,
  });
  const input = new PassThrough();
  const output = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      socket.send(chunk.toString('utf8').trimEnd(), callback);
    },
  });
  const { promise: opened, resolve: open, reject: fail } = Promise.withResolvers<void>();
  const status = { exitCode: null, signal: null };
  const closed = new Promise<ExitStatus>((resolve) => {
    socket.once('close', () => {
      fail(new Error('Codex closed its Unix socket before connecting.'));
      input.end();
      output.end();
      resolve(status);
    });
  });
  socket.on('error', (error) => fail(error));
  socket.once('open', open);
  socket.on('message', (message, binary) => {
    if (binary || !Buffer.isBuffer(message)) {
      socket.terminate();
      return;
    }
    input.write(message);
    input.write('\n');
  });
  try {
    await opened;
  } catch (error) {
    socket.terminate();
    throw error;
  }
  return {
    input,
    output,
    pid: undefined,
    closed,
    async terminate() {
      socket.terminate();
      return closed;
    },
  };
}
