/**
 * The catalog the stdio tests serve, in process and from a child process, and a client transport
 * that speaks newline-delimited JSON-RPC over a pair of Node streams.
 */
import type { Readable, Writable } from 'node:stream';

import type { JSONRPCMessage, Transport } from '@modelcontextprotocol/client';
import { z } from 'zod';

import { defineOperation } from '@lostgradient/backchannel';

const transports = {
  http: false,
  jsonRpcHttp: false,
  jsonRpcWebSocket: false,
  jsonRpcStdio: false,
};
const unknownKeyPolicy = { http: 'reject', jsonRpc: 'reject' } as const;

const echo = defineOperation({
  name: 'probe.echo',
  mcpExposable: true,
  summary: 'Echo a message',
  destructive: false,
  behavior: { kind: 'read' },
  inputSchema: z.object({ message: z.string() }),
  outputSchema: z.object({ message: z.string() }),
  access: { kind: 'public' },
  transports,
  unknownKeyPolicy,
  invoke: async ({ input }) => ({ message: input.message }),
});

const guarded = defineOperation({
  name: 'probe.guarded',
  mcpExposable: true,
  summary: 'Needs a scope',
  destructive: true,
  inputSchema: z.object({}),
  outputSchema: z.object({ done: z.boolean() }),
  access: { kind: 'scoped', scopes: { kind: 'anyOf', scopes: ['probe:write'] } },
  transports,
  unknownKeyPolicy,
  invoke: async () => ({ done: true }),
});

const hidden = defineOperation({
  name: 'probe.hidden',
  mcpExposable: false,
  summary: 'Not a tool',
  destructive: false,
  inputSchema: z.object({}),
  outputSchema: z.object({}),
  access: { kind: 'public' },
  transports,
  unknownKeyPolicy,
  invoke: async () => ({}),
});

export const stdioOperations = [echo, guarded, hidden];

/** Where the client writes the server's input: a Node stream or a Bun child's stdin. */
export type ServerInput =
  | Pick<Writable, 'write' | 'end'>
  | { write(text: string): unknown; flush(): unknown; end(): unknown };

/** A client transport over the server's input and output streams. */
export function streamClientTransport(serverInput: ServerInput, serverOutput: Readable): Transport {
  let buffer = '';
  const transport: Transport = {
    async start() {
      serverOutput.setEncoding('utf8');
      serverOutput.on('data', (chunk: string) => {
        buffer += chunk;
        let newline = buffer.indexOf('\n');
        while (newline !== -1) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          if (line.trim() !== '') transport.onmessage?.(JSON.parse(line) as JSONRPCMessage);
          newline = buffer.indexOf('\n');
        }
      });
      serverOutput.on('end', () => transport.onclose?.());
    },
    async send(message) {
      serverInput.write(`${JSON.stringify(message)}\n`);
      if ('flush' in serverInput) serverInput.flush();
    },
    async close() {
      serverInput.end();
    },
  };
  return transport;
}
