/**
 * COR-2829 — a catalog's MCP tools served over stdio answer exactly as the HTTP mount does, and
 * nothing but protocol frames reaches the output stream.
 */
import { PassThrough } from 'node:stream';

import {
  Client,
  StreamableHTTPClientTransport,
  type ClientOptions,
} from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';

import {
  createOperationHandler,
  createScopeVocabulary,
  principalFromStdioLocal,
  type AuthenticatedPrincipal,
} from '@lostgradient/backchannel';

import { createOperationMcpMount } from './index.ts';
import { stdioOperations, streamClientTransport } from './stdio-catalog.test-support.ts';
import { serveOperationMcpStdio, type OperationMcpStdioServer } from './stdio.ts';

type NegotiationMode = NonNullable<NonNullable<ClientOptions['versionNegotiation']>['mode']>;
const serverInfo = { name: 'probe', version: '1.0.0' };
const eras: Array<{ era: string; mode: NegotiationMode }> = [
  { era: 'modern', mode: { pin: '2026-07-28' } },
  { era: 'legacy', mode: 'legacy' },
];

const clients: Client[] = [];
const servers: OperationMcpStdioServer[] = [];
afterEach(async () => {
  while (clients.length > 0) await clients.pop()!.close();
  while (servers.length > 0) await servers.pop()!.close();
});

function newClient(mode: NegotiationMode): Client {
  const client = new Client(
    { name: 'stdio-client', version: '1.0.0' },
    { versionNegotiation: { mode } },
  );
  clients.push(client);
  return client;
}

async function overHttp(mode: NegotiationMode, principal: AuthenticatedPrincipal): Promise<Client> {
  const handler = createOperationHandler({
    operations: stdioOperations,
    host: {},
    authenticate: async () => ({ method: 'unauthenticated-local', principal }),
    mounts: [createOperationMcpMount({ serverInfo })],
  });
  const client = newClient(mode);
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://catalog.test/mcp'), {
      fetch: (url, init) => handler(new Request(url, init)),
    }),
  );
  return client;
}

function stdioServer(principal?: AuthenticatedPrincipal) {
  const input = new PassThrough();
  const output = new PassThrough();
  const server = serveOperationMcpStdio({
    operations: stdioOperations,
    host: {},
    serverInfo,
    ...(principal === undefined ? {} : { principal }),
    input,
    output,
  });
  servers.push(server);
  return { input, output, server };
}

async function overStdio(
  mode: NegotiationMode,
  principal: AuthenticatedPrincipal,
): Promise<Client> {
  const { input, output } = stdioServer(principal);
  const client = newClient(mode);
  await client.connect(streamClientTransport(input, output));
  return client;
}

async function observe(client: Client) {
  const { tools } = await client.listTools();
  return {
    tools: tools.toSorted((left, right) => left.name.localeCompare(right.name)),
    echoed: await client.callTool({ name: 'probe.echo', arguments: { message: 'hello' } }),
    refused: await client.callTool({ name: 'probe.guarded', arguments: {} }),
    invalid: await client.callTool({ name: 'probe.echo', arguments: { message: 5 } }),
  };
}

describe.each(eras)('stdio and HTTP serve the same tools ($era era)', ({ mode }) => {
  it('answers listing, success, refusal and invalid input identically', async () => {
    const principal = principalFromStdioLocal();
    const overHttpResults = await observe(await overHttp(mode, principal));
    const overStdioResults = await observe(await overStdio(mode, principal));
    expect(overStdioResults).toEqual(overHttpResults);
    expect(overStdioResults.tools.map((tool) => tool.name)).toEqual([
      'probe.echo',
      'probe.guarded',
    ]);
    expect(overStdioResults.echoed.structuredContent).toEqual({ message: 'hello' });
    expect(overStdioResults.refused.isError).toBe(true);
    expect(overStdioResults.refused.structuredContent).toMatchObject({ code: 'Forbidden' });
    expect(overStdioResults.invalid.isError).toBe(true);
  });

  it('runs each call as the principal it was given', async () => {
    const principal = principalFromStdioLocal(createScopeVocabulary(['probe:write']));
    const client = await overStdio(mode, principal);
    const result = await client.callTool({ name: 'probe.guarded', arguments: {} });
    expect(result.structuredContent).toEqual({ done: true });
  });
});

describe('serveOperationMcpStdio', () => {
  it('writes only JSON-RPC frames to its output, and settles closed when input ends', async () => {
    const diagnostics = spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const { input, output, server } = stdioServer();
      let written = '';
      output.on('data', (chunk: Buffer) => {
        written += chunk.toString('utf8');
      });
      const client = newClient('legacy');
      await client.connect(streamClientTransport(input, output));
      // JSON that is no JSON-RPC message is a diagnostic; a line that is not JSON is skipped.
      input.write('{"not":"a frame"}\nthis is not JSON\n');
      await client.callTool({ name: 'probe.echo', arguments: { message: 'hello' } });
      await client.callTool({ name: 'probe.guarded', arguments: {} });
      input.end();
      await server.closed;

      const lines = written.split('\n').filter((line) => line !== '');
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) expect(JSON.parse(line)).toMatchObject({ jsonrpc: '2.0' });
      expect(diagnostics).toHaveBeenCalled();
    } finally {
      diagnostics.mockRestore();
    }
  });

  it('settles closed when the server is closed', async () => {
    const { server } = stdioServer();
    await server.close();
    await server.closed;
  });
});
