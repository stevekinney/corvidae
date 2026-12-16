/**
 * The Cinder MCP server, end to end: the Worker's own entry bundled and run under workerd, with the
 * compatibility date and flags `wrangler.jsonc` declares and the per-component assets the build
 * writes, answering a real MCP client on both protocol lanes.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  startWorker,
  WORKERD_COMPATIBILITY_DATE,
  type RunningWorker,
} from '@lostgradient/workerd-testing';
import {
  Client,
  StreamableHTTPClientTransport,
  type ClientOptions,
} from '@modelcontextprotocol/client';

import { PROTOCOL_VERSIONS, SERVER_NAME } from './mcp-endpoint.ts';
import { writeKnowledgeAssets } from './write-knowledge-assets.ts';

type NegotiationMode = NonNullable<NonNullable<ClientOptions['versionNegotiation']>['mode']>;

const entry = new URL('../cloudflare-worker.ts', import.meta.url).pathname;
const wranglerPath = new URL('../../wrangler.jsonc', import.meta.url).pathname;
const origin = 'https://cinder.test';
const endpoint = new URL('/mcp', origin);

const lanes: ReadonlyArray<{ version: string; mode: NegotiationMode }> = [
  { version: PROTOCOL_VERSIONS[0], mode: { pin: PROTOCOL_VERSIONS[0] } },
  { version: PROTOCOL_VERSIONS[1], mode: 'legacy' },
];

let assetDirectory = '';
let worker: RunningWorker;
const clients: Client[] = [];

/** The date and flags the deployment declares, read from the file the deployment reads. */
async function declaredConfiguration(): Promise<{ date: string; flags: string[] }> {
  const config = Bun.JSONC.parse(await Bun.file(wranglerPath).text()) as {
    compatibility_date: string;
    compatibility_flags?: string[];
  };
  return { date: config.compatibility_date, flags: config.compatibility_flags ?? [] };
}

/**
 * The date the Worker runs on here: the declared one, unless the installed workerd is older than
 * it. Such a workerd refuses to start a Worker on a date past its own build (it is the harness's
 * pinned `WORKERD_COMPATIBILITY_DATE`), so the newest it supports stands in until the harness's
 * Miniflare catches up with the deployment.
 */
function runnableDate(declared: string): string {
  return declared <= WORKERD_COMPATIBILITY_DATE ? declared : WORKERD_COMPATIBILITY_DATE;
}

beforeAll(async () => {
  assetDirectory = await mkdtemp(join(tmpdir(), 'cinder-mcp-assets-'));
  await writeKnowledgeAssets(assetDirectory);
  const { date, flags } = await declaredConfiguration();
  worker = await startWorker({
    entry,
    assets: assetDirectory,
    compatibilityDate: runnableDate(date),
    compatibilityFlags: flags,
    exactCompatibilityFlags: true,
  });
});

afterAll(async () => {
  for (const client of clients) await client.close();
  await worker?.dispose();
  await rm(assetDirectory, { recursive: true, force: true });
});

function request(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.dispatchFetch(new URL(path, origin).href, init as never) as Promise<Response>;
}

async function connect(mode: NegotiationMode): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: async (url, init) => {
      // Miniflare's Request refuses the runtime's own AbortSignal, so the client's is not passed.
      const { signal: _signal, ...rest } = init ?? {};
      const response = await request(url.toString(), rest as RequestInit);
      return new Response(await response.arrayBuffer(), {
        status: response.status,
        statusText: response.statusText,
        headers: Array.from(response.headers.entries()),
      });
    },
  });
  const client = new Client(
    { name: 'cinder-test', version: '1.0.0' },
    { versionNegotiation: { mode } },
  );
  await client.connect(transport);
  clients.push(client);
  return client;
}

/** A raw JSON-RPC POST, for what a conforming client would never send. */
function post(body: string, headers: Record<string, string> = {}): Promise<Response> {
  return request('/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    body,
  });
}

const listTools = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });

/** The structured content of a result, which must also be the same JSON as its text. */
function structured(result: Awaited<ReturnType<Client['callTool']>>): Record<string, any> {
  expect(result.structuredContent).toBeDefined();
  const [first] = result.content as Array<{ type: string; text: string }>;
  expect(first?.type).toBe('text');
  expect(JSON.parse(first!.text)).toEqual(result.structuredContent as never);
  return result.structuredContent as Record<string, any>;
}

describe.each(lanes)('on the $version lane', ({ version, mode }) => {
  test('negotiates the lane and lists exactly the three read-only tools, each with an output schema', async () => {
    const client = await connect(mode);
    expect(client.getNegotiatedProtocolVersion()).toBe(version);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).toSorted()).toEqual([
      'compare_components',
      'get_component',
      'search_components',
    ]);
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.outputSchema?.type).toBe('object');
    }
  });

  test('names the server and tells the model to look a component up before it builds one', async () => {
    const client = await connect(mode);
    expect(client.getServerVersion()?.name).toBe(SERVER_NAME);
    expect(client.getServerVersion()?.version).toMatch(/^\d+\.\d+\.\d+$/u);
    const instructions = client.getInstructions() ?? '';
    expect(instructions).not.toBe('');
    expect(instructions).toContain('look the component up');
    expect(instructions).toContain('search_components');
  });
});
