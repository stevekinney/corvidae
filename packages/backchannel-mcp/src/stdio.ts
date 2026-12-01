/**
 * `@lostgradient/backchannel-mcp/stdio`: a catalog's MCP tools served over stdio, for a local
 * agent that launches the application as a child process. The only entry that uses Node streams.
 */
import type { Readable, Writable } from 'node:stream';

import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';

import {
  createOperationHandler,
  principalFromStdioLocal,
  type AuthenticatedPrincipal,
  type OperationHandlerMountContext,
  type OperationHandlerOptions,
} from '@lostgradient/backchannel';

import { operationServerFactory, type OperationMcpMountOptions } from './operation-tools.ts';

/**
 * Options for {@link serveOperationMcpStdio}.
 *
 * @example
 * ```ts
 * import type { OperationMcpStdioOptions } from '@lostgradient/backchannel-mcp/stdio';
 *
 * const options: OperationMcpStdioOptions<object> = {
 *   operations: [],
 *   host: {},
 *   serverInfo: { name: 'probe', version: '1.0.0' },
 * };
 * void options;
 * ```
 */
export type OperationMcpStdioOptions<Host> = Pick<
  OperationHandlerOptions<Host>,
  'operations' | 'host'
> & {
  /** The server identity the MCP handshake reports. */
  readonly serverInfo: OperationMcpMountOptions['serverInfo'];
  /**
   * The caller every tool call runs as. Defaults to `principalFromStdioLocal()`, which holds no
   * scopes; pass `principalFromStdioLocal(vocabulary)` to grant a scope vocabulary.
   */
  readonly principal?: AuthenticatedPrincipal;
  /** The stream frames are read from. Defaults to `process.stdin`. */
  readonly input?: Readable;
  /** The stream frames are written to, and nothing else. Defaults to `process.stdout`. */
  readonly output?: Writable;
};

/**
 * A running stdio server, as {@link serveOperationMcpStdio} returns it.
 *
 * @example
 * ```ts
 * import type { OperationMcpStdioServer } from '@lostgradient/backchannel-mcp/stdio';
 *
 * async function stop(server: OperationMcpStdioServer): Promise<void> {
 *   await server.close();
 *   await server.closed;
 * }
 * void stop;
 * ```
 */
export type OperationMcpStdioServer = {
  /** Settles when the input ends or {@link OperationMcpStdioServer.close} tears the server down. */
  readonly closed: Promise<void>;
  /** Stop reading and close the server. */
  readonly close: () => Promise<void>;
};

/** The private path the stdio server captures its catalog context on. */
const CONTEXT_PATH = '/mcp';

/**
 * Serve a catalog's `mcpExposable` operations as MCP tools over newline-delimited JSON-RPC on a
 * pair of streams, by default the process's own stdin and stdout, so a local agent can launch the
 * application as a child process. The tools are the ones `createOperationMcpMount` serves over
 * HTTP, on the same protocol lanes, and each `tools/call` runs through the same catalog pipeline
 * (transport `mcp`, access policy, parsing, `authorize`, output validation) as `principal`. A
 * refused or invalid call is a tool error result.
 *
 * Only protocol frames are written to `output`; the server's own diagnostics go to stderr. Code
 * the catalog runs must not write to stdout either, or the client reads a corrupt frame.
 *
 * @example
 * ```ts
 * import { defineOperation, principalFromStdioLocal } from '@lostgradient/backchannel';
 * import { serveOperationMcpStdio } from '@lostgradient/backchannel-mcp/stdio';
 * import { z } from 'zod';
 *
 * const echo = defineOperation({
 *   name: 'probe.echo',
 *   mcpExposable: true,
 *   summary: 'Echo a message',
 *   destructive: false,
 *   inputSchema: z.object({ message: z.string() }),
 *   outputSchema: z.object({ message: z.string() }),
 *   access: { kind: 'public' },
 *   transports: { http: false, jsonRpcHttp: false, jsonRpcWebSocket: false, jsonRpcStdio: false },
 *   unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
 *   invoke: async ({ input }) => ({ message: input.message }),
 * });
 *
 * export async function main(): Promise<void> {
 *   const server = serveOperationMcpStdio({
 *     operations: [echo],
 *     host: {},
 *     serverInfo: { name: 'probe', version: '1.0.0' },
 *     principal: principalFromStdioLocal(),
 *   });
 *   await server.closed;
 * }
 * ```
 */
export function serveOperationMcpStdio<Host>(
  options: OperationMcpStdioOptions<Host>,
): OperationMcpStdioServer {
  const serverFor = operationServerFactory({ serverInfo: options.serverInfo });
  const principal = options.principal ?? principalFromStdioLocal();
  let captured: OperationHandlerMountContext | undefined;
  // The catalog context comes from the same handler the HTTP mount runs under, so a stdio call
  // takes exactly the pipeline an HTTP call does. Building it here throws a catalog error now.
  const handler = createOperationHandler<Host>({
    operations: options.operations,
    host: options.host,
    authenticate: async () => ({ method: 'unauthenticated-local', principal }),
    mounts: [
      {
        pathPrefix: CONTEXT_PATH,
        fetch: async (_request, context) => {
          captured = context;
          return new Response(null, { status: 204 });
        },
      },
    ],
  });
  let context: Promise<OperationHandlerMountContext> | undefined;
  const contextOnce = () =>
    (context ??= handler(new Request(`http://stdio.invalid${CONTEXT_PATH}`)).then(() => {
      if (captured === undefined) throw new Error('serveOperationMcpStdio: no catalog context');
      return captured;
    }));

  const transport = new StdioServerTransport(
    options.input ?? process.stdin,
    options.output ?? process.stdout,
  );
  const handle = serveStdio(async () => serverFor(await contextOnce()), {
    transport,
    onerror: (error) => console.error(`${options.serverInfo.name}:`, error),
  });
  const { promise: closed, resolve } = Promise.withResolvers<void>();
  // `serveStdio` installs its own close handler; run it first, then settle `closed`.
  const onclose = transport.onclose;
  // oxlint-disable-next-line unicorn/prefer-add-event-listener -- the SDK's Transport exposes only an `onclose` property, which `serveStdio` assigned and this chains.
  transport.onclose = () => {
    onclose?.();
    resolve();
  };
  return {
    closed,
    close: async () => {
      try {
        await handle.close();
      } finally {
        resolve();
      }
    },
  };
}
