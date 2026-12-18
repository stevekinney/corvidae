/**
 * The Cinder MCP server, end to end: the Worker's own entry bundled and run under workerd, with
 * exactly the compatibility date and flags `wrangler.jsonc` declares (so a flag the code needs and
 * the deployment lacks fails here), and the per-component assets the build writes, answering a
 * real MCP client on both protocol lanes.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { rejectionOf } from '@lostgradient/testing';
import { startWorker, type RunningWorker } from '@lostgradient/workerd-testing';
import {
  Client,
  StreamableHTTPClientTransport,
  type ClientOptions,
} from '@modelcontextprotocol/client';

import loupeRulesIndex from '@lostgradient/component-tooling/loupe-rules.index.json';

import { componentKnowledge } from './component-packages.ts';
import {
  MAXIMUM_REQUEST_BYTES,
  PROTOCOL_VERSIONS,
  SERVER_CARD_PATH,
  SERVER_NAME,
  toolNames,
} from './mcp-endpoint.ts';
import { MAXIMUM_SEARCH_LIMIT, MAXIMUM_TOKEN_LIMIT } from './operations.ts';
import { LOUPE_VERSION } from './rule-index.ts';
import { readGuidanceDocuments, writeKnowledgeAssets } from './write-knowledge-assets.ts';

type NegotiationMode = NonNullable<NonNullable<ClientOptions['versionNegotiation']>['mode']>;

const entry = new URL('../cloudflare-worker.ts', import.meta.url).pathname;
const wranglerPath = new URL('../../wrangler.jsonc', import.meta.url).pathname;
const origin = 'https://cinder.test';
const endpoint = new URL('/mcp', origin);

/** Each lane, and the JSON-RPC method a client discovers the server with on it. */
const lanes: ReadonlyArray<{ version: string; mode: NegotiationMode; discovery: string }> = [
  {
    version: PROTOCOL_VERSIONS[0],
    mode: { pin: PROTOCOL_VERSIONS[0] },
    discovery: 'server/discover',
  },
  { version: PROTOCOL_VERSIONS[1], mode: 'legacy', discovery: 'initialize' },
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

/** The versions the registry lookup answers: distinct per package, and none for an unpublished one. */
const publishedVersions: Readonly<Record<string, string | null>> = {
  '@lostgradient/cinder': '11.0.0',
  '@lostgradient/chat': '12.0.0',
  '@lostgradient/editor': '13.0.0',
  '@lostgradient/terminal': null,
};

/** A rule in the pinned index that no component or package claims, and one the index lacks. */
const indexedRules = loupeRulesIndex.rules.map((rule) => rule.id);
const unclaimedRule = indexedRules.find(
  (id) => componentKnowledge().claimsOn(id).length === 0,
) as string;
const absentRule = (() => {
  for (let number = 999; number > 0; number -= 1) {
    const id = `UI-${String(number).padStart(3, '0')}`;
    if (!indexedRules.includes(id)) return id;
  }
  throw new Error('the pinned index lists every rule');
})();

/** A file only the static site serves, so the test still proves the site answers its own paths. */
const SITE_FILE = '/fixture-site-file.json';

beforeAll(async () => {
  assetDirectory = await mkdtemp(join(tmpdir(), 'cinder-knowledge-assets-'));
  await writeKnowledgeAssets(assetDirectory, {
    publishedVersion: async (name) => publishedVersions[name] ?? null,
  });
  await writeFile(join(assetDirectory, SITE_FILE.slice(1)), '{"site":true}');
  const { date, flags } = await declaredConfiguration();
  worker = await startWorker({
    entry,
    assets: assetDirectory,
    compatibilityDate: date,
    compatibilityFlags: flags,
    exactCompatibilityFlags: true,
  });
});

afterAll(async () => {
  for (const client of clients) await client.close();
  await worker?.dispose();
  await rm(assetDirectory, { recursive: true, force: true });
});

/**
 * One request, on a connection of its own. When workerd answers before it has read a request body
 * (a refused origin, an oversize body), it sometimes closes the socket under the next request that
 * reuses it, which the client reports as `ECONNRESET`; no connection is reused here, so one never
 * is.
 */
function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('connection', 'close');
  return worker.dispatchFetch(new URL(path, origin).href, {
    ...init,
    headers,
  } as never) as unknown as Promise<Response>;
}

async function statusOf(path: string, init: RequestInit = {}): Promise<number> {
  const response = await request(path, init);
  await response.arrayBuffer();
  return response.status;
}

async function byteSize(path: string): Promise<number> {
  const { size } = await stat(path);
  return size;
}

/** The JSON-RPC methods each client sent, in order, which tell how it discovered the server. */
const methodsSent = new WeakMap<Client, string[]>();

async function connect(mode: NegotiationMode): Promise<Client> {
  const methods: string[] = [];
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: async (url, init) => {
      // Miniflare's Request refuses the runtime's own AbortSignal, so the client's is not passed.
      const { signal: _signal, ...rest } = init ?? {};
      if (typeof rest.body === 'string') {
        const message = JSON.parse(rest.body) as { method?: string };
        if (message.method !== undefined) methods.push(message.method);
      }
      const response = await request(url.toString(), rest);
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
  methodsSent.set(client, methods);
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

/**
 * The structured content of a result, which must also be the same JSON as its text. The client
 * has already checked it against the tool's output schema: `callTool` compiles the schema from
 * `tools/list` and throws when a successful result does not conform.
 */
/* The tests read many shapes of tool result, which they assert on one by one. */
function structured(result: Awaited<ReturnType<Client['callTool']>>): any {
  expect(result.structuredContent).toBeDefined();
  const [first] = result.content as Array<{ type: string; text: string }>;
  expect(first?.type).toBe('text');
  expect(JSON.parse(first!.text)).toEqual(result.structuredContent as never);
  return result.structuredContent as Record<string, any>;
}

describe.each(lanes)('on the $version lane', ({ version, mode, discovery }) => {
  test('negotiates the lane and lists exactly the seven read-only tools, each with an output schema', async () => {
    const client = await connect(mode);
    expect(client.getNegotiatedProtocolVersion()).toBe(version);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).toSorted()).toEqual([
      'compare_components',
      'find_tokens',
      'get_component',
      'get_guidance',
      'get_rule_guidance',
      'list_decisions',
      'search_components',
    ]);
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.outputSchema?.['type']).toBe('object');
    }
  });

  test('names the server and tells the model to look a component up before it builds one', async () => {
    const client = await connect(mode);
    // The client discovers the server the way the lane says: not through the other lane's method.
    const methods = methodsSent.get(client)!;
    expect(methods).toContain(discovery);
    for (const other of lanes.filter((lane) => lane.discovery !== discovery)) {
      expect(methods).not.toContain(other.discovery);
    }
    expect(client.getServerVersion()?.name).toBe(SERVER_NAME);
    expect(client.getServerVersion()?.version).toMatch(/^\d+\.\d+\.\d+$/u);
    const instructions = client.getInstructions() ?? '';
    expect(instructions).not.toBe('');
    expect(instructions).toContain('look the component up');
    expect(instructions).toContain('search_components');
    expect(instructions).toContain('describe the main branch');
  });

  test.each([
    { query: 'button', id: 'button', packageName: '@lostgradient/cinder' },
    { query: 'conversation list', id: 'chat-conversation-list', packageName: '@lostgradient/chat' },
    { query: 'diff viewer', id: 'diff-viewer', packageName: '@lostgradient/editor' },
    { query: 'terminal session', id: 'terminal', packageName: '@lostgradient/terminal' },
  ])(
    'search_components finds $id in $packageName and names its package, specifier and published version',
    async ({ query, id, packageName }) => {
      const client = await connect(mode);
      const { results } = structured(
        await client.callTool({ name: 'search_components', arguments: { query } }),
      );
      const hit = results.find((result: { id: string }) => result.id === id);
      expect(hit).toBeDefined();
      expect(hit.package).toBe(packageName);
      expect(hit.importSpecifier).toBe(packageName);
      // The package's own version: none of the four is the version of core's package, and the
      // unpublished one has none.
      expect(hit.publishedVersion).toBe(publishedVersions[packageName] as string | null);
      expect(hit).not.toHaveProperty('version');
      expect(hit.exportName).toMatch(/^[A-Z]/u);
    },
  );

  test('every successful result carries structured content that conforms to its output schema, and the same JSON as text', async () => {
    const client = await connect(mode);
    const { tools } = await client.listTools();
    const calls: Record<string, Record<string, unknown>> = {
      search_components: { query: 'button' },
      get_component: { id: 'button' },
      compare_components: { ids: ['modal', 'drawer'] },
      get_guidance: { topic: 'composition' },
      find_tokens: { query: 'accent text' },
      get_rule_guidance: { id: 'UI-279' },
      list_decisions: {},
    };
    for (const tool of tools) {
      // `callTool` throws when the structured content does not match the output schema.
      const result = await client.callTool({ name: tool.name, arguments: calls[tool.name]! });
      const content = structured(result);
      // The ranking's and the manifest's own fields are not part of the wire contract.
      const wire = JSON.stringify(content);
      for (const internal of [
        '"score"',
        '"matched"',
        '"hasExamples"',
        '"hasConstraints"',
        '"featured"',
        '"guidance"',
        // The test a claim cites is the repository's own evidence. A decision's `source` names the
        // tests that pin it, as the ledger writes it, so the decisions list serves those.
        ...(tool.name === 'list_decisions' ? [] : ['.test.ts']),
      ]) {
        expect(wire).not.toContain(internal);
      }
      for (const required of (tool.outputSchema?.['required'] as string[] | undefined) ?? []) {
        expect(content).toHaveProperty(required);
      }
    }
  });

  test('a component that claims a rule leaks neither its claims nor their tests through search or compare', async () => {
    const client = await connect(mode);
    const search = structured(
      await client.callTool({ name: 'search_components', arguments: { query: 'code block' } }),
    );
    expect(search.results.map((hit: { id: string }) => hit.id)).toContain('code-block');
    const compare = structured(
      await client.callTool({
        name: 'compare_components',
        arguments: { ids: ['code-block', 'button'] },
      }),
    );
    for (const wire of [JSON.stringify(search), JSON.stringify(compare)]) {
      expect(wire).not.toContain('.test.ts');
      expect(wire).not.toContain('"rules"');
    }
  });

  test('no served output schema closes an object, so a field can be added later', async () => {
    const client = await connect(mode);
    const { tools } = await client.listTools();
    /** Every `additionalProperties` value in a JSON Schema document, wherever it sits. */
    const additionalPropertiesIn = (node: unknown): unknown[] => {
      if (Array.isArray(node)) return node.flatMap(additionalPropertiesIn);
      if (node === null || typeof node !== 'object') return [];
      return Object.entries(node).flatMap(([key, value]) => [
        ...(key === 'additionalProperties' ? [value] : []),
        ...additionalPropertiesIn(value),
      ]);
    };
    for (const tool of tools) {
      expect(additionalPropertiesIn(tool.outputSchema)).not.toContain(false);
    }
    const compare = tools.find((tool) => tool.name === 'compare_components');
    expect(Object.keys(compare?.outputSchema?.['properties'] as object).toSorted()).toEqual([
      'components',
      'sharedOverlapFamilies',
    ]);
    const get = tools.find((tool) => tool.name === 'get_component');
    const properties = get?.outputSchema?.['properties'] as Record<string, any>;
    expect(properties['constraints'].properties.rules.type).toBe('array');
    expect(JSON.stringify(properties['examples'])).not.toContain('featured');
  });

  test('get_component answers every component that has constraints, and each conforms to the schema', async () => {
    const client = await connect(mode);
    const withConstraints = componentKnowledge().components.filter(
      (component) => component.hasConstraints,
    );
    expect(withConstraints.length).toBeGreaterThan(0);
    for (const { id } of withConstraints) {
      // `callTool` validates the structured content against the schema `tools/list` named.
      const result = await client.callTool({ name: 'get_component', arguments: { id } });
      expect(result.isError).toBeFalsy();
      const { constraints } = structured(result);
      expect(constraints.rules.length).toBeGreaterThan(0);
      expect(constraints).not.toHaveProperty('component');
      expect(constraints).not.toHaveProperty('$schema');
    }
  });

  test('search_components limits its results to one package and to the limit asked for', async () => {
    const client = await connect(mode);
    const chat = structured(
      await client.callTool({
        name: 'search_components',
        arguments: { query: 'conversation', package: '@lostgradient/chat', limit: 2 },
      }),
    );
    expect(chat.results).toHaveLength(2);
    for (const result of chat.results) expect(result.package).toBe('@lostgradient/chat');
  });

  test('get_component answers with guidance, props, variables, examples, constraints and accessibility notes', async () => {
    const client = await connect(mode);
    const button = structured(
      await client.callTool({ name: 'get_component', arguments: { id: 'button' } }),
    );
    expect(button.purpose).not.toBe('');
    expect(button.useWhen.length).toBeGreaterThan(0);
    expect(button.avoidWhen.length).toBeGreaterThan(0);
    expect(Object.keys(button.props.properties).length).toBeGreaterThan(0);
    expect(button.variables.length).toBeGreaterThan(0);
    for (const name of button.variables) expect(name).toStartWith('--');
    expect(button.examples.length).toBeGreaterThan(0);
    expect(typeof button.examples[0].code).toBe('string');
    expect(button.constraints.rules.length).toBeGreaterThan(0);
    // No field names a path of this repository.
    expect(JSON.stringify(button)).not.toContain('packages/component-tooling');

    const [withNotes] = componentKnowledge().components.filter(
      (component) => component.accessibility,
    );
    const noted = structured(
      await client.callTool({ name: 'get_component', arguments: { id: withNotes!.id } }),
    );
    expect(noted.accessibility).toEqual(withNotes!.accessibility as never);
  });

  test('get_component reads a Terminal component from its own package', async () => {
    const client = await connect(mode);
    const terminal = structured(
      await client.callTool({ name: 'get_component', arguments: { id: 'terminal' } }),
    );
    expect(terminal.package).toBe('@lostgradient/terminal');
    expect(Object.keys(terminal.props.properties).length).toBeGreaterThan(0);
  });

  test('get_component answers the largest component within the size a result may have', async () => {
    const client = await connect(mode);
    const files = await readdir(join(assetDirectory, 'mcp-knowledge'), { recursive: true });
    const sizes = await Promise.all(
      files
        // A component's file sits in its package's directory; the guidance and the tokens do not.
        .filter((file) => file.includes('/') && !file.startsWith('guidance/'))
        .map(async (file) => ({
          id: file
            .split('/')
            .pop()!
            .replace(/\.json$/u, ''),
          bytes: await byteSize(join(assetDirectory, 'mcp-knowledge', file)),
        })),
    );
    const largest = sizes.toSorted((left, right) => right.bytes - left.bytes)[0]!;
    const result = await client.callTool({
      name: 'get_component',
      arguments: { id: largest.id },
    });
    expect(result.isError).toBeFalsy();
    expect(structured(result).id).toBe(largest.id);
  });

  test('get_component fails on an unknown identifier and suggests near matches', async () => {
    const client = await connect(mode);
    const result = await client.callTool({ name: 'get_component', arguments: { id: 'buton' } });
    expect(result.isError).toBe(true);
    const fault = result.structuredContent as { code: string; remediation: string };
    expect(fault.code).toBe('NotFound');
    expect(fault.remediation).toContain('button');
  });

  test('compare_components answers with when each component fits and when it does not', async () => {
    const client = await connect(mode);
    const comparison = structured(
      await client.callTool({
        name: 'compare_components',
        arguments: { ids: ['modal', 'drawer', 'button'] },
      }),
    );
    expect(comparison.components.map((component: { id: string }) => component.id)).toEqual([
      'modal',
      'drawer',
      'button',
    ]);
    for (const component of comparison.components) {
      expect(component.useWhen.length).toBeGreaterThan(0);
      expect(component.avoidWhen.length).toBeGreaterThan(0);
    }
    expect(comparison.sharedOverlapFamilies.overlay).toEqual(['modal', 'drawer']);
    // The use and avoid guidance is each component's own; the result adds no constant of its own.
    expect(comparison).not.toHaveProperty('guidance');
  });

  test('compare_components fails when any identifier is unknown', async () => {
    const client = await connect(mode);
    const result = await client.callTool({
      name: 'compare_components',
      arguments: { ids: ['button', 'buton'] },
    });
    expect(result.isError).toBe(true);
    const fault = result.structuredContent as { code: string; remediation: string };
    expect(fault.code).toBe('NotFound');
    expect(fault.remediation).toContain('button');
  });

  test('compare_components keeps identifier as one identifier and lists every unknown one in identifiers', async () => {
    const client = await connect(mode);
    const result = await client.callTool({
      name: 'compare_components',
      arguments: { ids: ['button', 'first, second', 'missing'] },
    });
    expect(result.isError).toBe(true);
    const fault = result.structuredContent as {
      code: string;
      data: { resource: string; identifier: string; identifiers: string[] };
    };
    expect(fault.code).toBe('NotFound');
    expect(fault.data).toEqual({
      resource: 'component',
      identifier: 'first, second',
      identifiers: ['first, second', 'missing'],
    });
  });

  test('compare_components fails when the identifiers name one component', async () => {
    const client = await connect(mode);
    const result = await client.callTool({
      name: 'compare_components',
      arguments: { ids: ['button', 'Button'] },
    });
    expect(result.isError).toBe(true);
    expect((result.structuredContent as { code: string }).code).toBe('Unprocessable');
  });

  test('get_guidance with no topic lists the topics with a summary each, and names the package version', async () => {
    const client = await connect(mode);
    const result = structured(await client.callTool({ name: 'get_guidance', arguments: {} }));
    const topics = result.topics as Array<{ topic: string; summary: string }>;
    expect(topics.map((entry) => entry.topic)).toEqual(
      expect.arrayContaining([
        'composition',
        'content',
        'forms',
        'overlays',
        'states',
        'theming',
        'imports',
        'page-archetypes',
      ]),
    );
    for (const { summary } of topics) expect(summary.length).toBeGreaterThan(0);
    // Guidance ships inside `@lostgradient/cinder`, so its version is that package's.
    expect(result.package).toBe('@lostgradient/cinder');
    expect(result.publishedVersion).toBe(publishedVersions['@lostgradient/cinder'] as string);
    expect(result).not.toHaveProperty('text');
  });

  test('get_guidance for a topic returns the authored text and the components it names by identifier', async () => {
    const client = await connect(mode);
    const result = structured(
      await client.callTool({ name: 'get_guidance', arguments: { topic: 'composition' } }),
    );
    expect(result.topic).toBe('composition');
    // A sentence of the brand book's Composition section, which the server does not write.
    expect(result.text).toContain('Space before tone before border');
    expect(result.sections).toContain('Composition');
    const ids = result.components.map((entry: { id: string }) => entry.id);
    expect(ids).toEqual(expect.arrayContaining(['section', 'grouped-list', 'segmented-control']));
    const section = result.components.find((entry: { id: string }) => entry.id === 'section');
    expect(section).toMatchObject({
      package: '@lostgradient/cinder',
      importSpecifier: '@lostgradient/cinder',
      exportName: 'Section',
    });
    // The documents' relative links point at files the agent cannot open, so none is served.
    expect(result.text).not.toMatch(/\]\((\.\.?\/|[a-z-]+\.md)/u);
    expect(result.publishedVersion).toBe(publishedVersions['@lostgradient/cinder'] as string);
  });

  test('get_guidance for page-archetypes returns each archetype’s name, purpose and components, not its HTML', async () => {
    const client = await connect(mode);
    const result = structured(
      await client.callTool({ name: 'get_guidance', arguments: { topic: 'page-archetypes' } }),
    );
    const archetypes = result.archetypes as Array<{
      name: string;
      purpose: string;
      focalElement?: string;
      components: Array<{ id: string }>;
    }>;
    expect(archetypes.map((archetype) => archetype.name)).toEqual(
      expect.arrayContaining(['Focus list', 'Collection', 'Conversation', 'Browse']),
    );
    // All eleven pages Cinder ships, not only the brand book's eight.
    expect(archetypes).toHaveLength(11);
    expect(archetypes.map((archetype) => archetype.name)).toEqual(
      expect.arrayContaining(['Form', 'Map', 'Record']),
    );
    for (const archetype of archetypes) {
      expect(archetype.purpose).not.toBe('');
      // A page that holds no focal element has none, rather than an empty one.
      expect(archetype.focalElement).not.toBe('');
      expect(archetype.components.length).toBeGreaterThan(0);
    }
    expect(JSON.stringify(result)).not.toMatch(/<html|<!doctype|class="arch/iu);
  });

  test('get_guidance for an unknown topic is a tool error naming the valid topics', async () => {
    const client = await connect(mode);
    const result = await client.callTool({ name: 'get_guidance', arguments: { topic: 'colour' } });
    expect(result.isError).toBe(true);
    const fault = result.structuredContent as {
      code: string;
      message: string;
      data: { identifier: string; identifiers: string[]; validTopics: string[] };
    };
    expect(fault.code).toBe('NotFound');
    expect(fault.data.identifier).toBe('colour');
    expect(fault.data.identifiers).toEqual(['colour']);
    expect(fault.data.validTopics).toContain('composition');
    for (const topic of fault.data.validTopics) expect(fault.message).toContain(`"${topic}"`);
  });

  test('find_tokens returns a matching token with its variable, light and dark values and description', async () => {
    const client = await connect(mode);
    const result = structured(
      await client.callTool({ name: 'find_tokens', arguments: { query: 'accent text' } }),
    );
    const token = result.tokens.find(
      (entry: { name: string }) => entry.name === '--cinder-accent-text',
    );
    expect(token).toBeDefined();
    expect(token.light).toMatch(/^oklch\(/u);
    expect(token.dark).toMatch(/^oklch\(/u);
    expect(token.light).not.toBe(token.dark);
    expect(token.description).not.toBe('');
    expect(token.namespace).toBe('accent');
    expect(result.package).toBe('@lostgradient/cinder');
    expect(result.publishedVersion).toBe(publishedVersions['@lostgradient/cinder'] as string);
  });

  test('find_tokens with no match is an empty, successful result', async () => {
    const client = await connect(mode);
    const result = await client.callTool({
      name: 'find_tokens',
      arguments: { query: 'zebra unicorn' },
    });
    expect(result.isError).toBeFalsy();
    expect(structured(result)).toMatchObject({ tokens: [], total: 0 });
  });

  test('find_tokens filtered by namespace returns only tokens in it, within the limit', async () => {
    const client = await connect(mode);
    const result = structured(
      await client.callTool({
        name: 'find_tokens',
        arguments: { query: 'surface', namespace: 'surface', limit: 5 },
      }),
    );
    expect(result.tokens.length).toBeGreaterThan(0);
    expect(result.tokens.length).toBeLessThanOrEqual(5);
    for (const token of result.tokens) expect(token.namespace).toBe('surface');
  });

  test('find_tokens with an unknown namespace is a tool error naming the valid ones', async () => {
    const client = await connect(mode);
    const result = await client.callTool({
      name: 'find_tokens',
      arguments: { query: 'text', namespace: 'colour' },
    });
    expect(result.isError).toBe(true);
    const fault = result.structuredContent as {
      code: string;
      message: string;
      data: { identifier: string; validNamespaces: string[] };
    };
    expect(fault.code).toBe('NotFound');
    expect(fault.data.identifier).toBe('colour');
    expect(fault.data.validNamespaces).toEqual(
      expect.arrayContaining(['accent', 'surface', 'space']),
    );
    for (const namespace of fault.data.validNamespaces) {
      expect(fault.message).toContain(`"${namespace}"`);
    }
  });

  test('get_rule_guidance lists every claim on a claimed rule, with the owner, handling, option and note', async () => {
    const client = await connect(mode);
    const result = structured(
      await client.callTool({ name: 'get_rule_guidance', arguments: { id: 'UI-279' } }),
    );
    expect(result.id).toBe('UI-279');
    expect(result.claimed).toBe(true);
    expect(result.loupeVersion).toBe(LOUPE_VERSION);
    expect(result.title).not.toBe('');
    const expected = componentKnowledge().claimsOn('UI-279');
    expect(result.claims).toHaveLength(expected.length);
    const codeBlock = result.claims.find(
      (claim: { component?: { id: string } }) => claim.component?.id === 'code-block',
    );
    expect(codeBlock).toMatchObject({
      kind: 'component',
      package: '@lostgradient/cinder',
      publishedVersion: publishedVersions['@lostgradient/cinder'] as string,
      handling: 'default',
    });
    expect(codeBlock.note).not.toBe('');
    expect(codeBlock.component.importSpecifier).toBe('@lostgradient/cinder');
    // The repository's own evidence is not part of the answer.
    expect(JSON.stringify(result)).not.toContain('.test.ts');
  });

  test('get_rule_guidance names the option on an option claim, and the subject on a package claim', async () => {
    const client = await connect(mode);
    const option = structured(
      await client.callTool({ name: 'get_rule_guidance', arguments: { id: 'UI-061' } }),
    );
    expect(option.claims).toContainEqual(
      expect.objectContaining({
        kind: 'component',
        handling: 'option',
        option: 'kind',
        component: expect.objectContaining({ id: 'empty-state' }),
      }),
    );
    const formatter = structured(
      await client.callTool({ name: 'get_rule_guidance', arguments: { id: 'UI-206' } }),
    );
    const packageClaim = formatter.claims.find(
      (claim: { kind: string }) => claim.kind === 'package',
    );
    expect(packageClaim).toMatchObject({ package: '@lostgradient/cinder', handling: 'default' });
    expect(packageClaim.subject).toBe('formatDateTime');
    expect(packageClaim.component).toBeUndefined();
    // A rule's ID is accepted in any case.
    const lower = structured(
      await client.callTool({ name: 'get_rule_guidance', arguments: { id: 'ui-206' } }),
    );
    expect(lower.id).toBe('UI-206');
  });

  test('get_rule_guidance answers a valid rule nothing claims with a success saying Cinder makes no claim', async () => {
    const client = await connect(mode);
    const result = await client.callTool({
      name: 'get_rule_guidance',
      arguments: { id: unclaimedRule },
    });
    expect(result.isError).toBeFalsy();
    const answer = structured(result);
    expect(answer).toMatchObject({ id: unclaimedRule, claimed: false, claims: [] });
    expect(answer.message).toContain('Cinder makes no claim');
  });

  test('get_rule_guidance on an ID the pinned index lacks is a tool error', async () => {
    const client = await connect(mode);
    for (const id of [absentRule, 'not a rule']) {
      const result = await client.callTool({ name: 'get_rule_guidance', arguments: { id } });
      expect(result.isError).toBe(true);
      const fault = result.structuredContent as {
        code: string;
        message: string;
        data: { identifier: string; identifiers: string[] };
      };
      expect(fault.code).toBe('NotFound');
      expect(fault.data.identifier).toBe(id);
      expect(fault.data.identifiers).toEqual([id]);
      expect(fault.message).toContain(LOUPE_VERSION);
    }
  });

  test('get_component lists the rules a component claims, and none for one that claims nothing', async () => {
    const client = await connect(mode);
    const codeBlock = structured(
      await client.callTool({ name: 'get_component', arguments: { id: 'code-block' } }),
    );
    expect(codeBlock.rules.map((claim: { id: string }) => claim.id)).toContain('UI-279');
    expect(codeBlock.rules[0]).toMatchObject({ handling: 'default' });
    expect(codeBlock.rules[0].note).not.toBe('');
    expect(codeBlock.rules[0].test).toBeUndefined();
    const bare = componentKnowledge().components.find((component) => !component.rules);
    const none = structured(
      await client.callTool({ name: 'get_component', arguments: { id: bare!.id } }),
    );
    expect(none.rules).toEqual([]);
  });

  test.each([
    { row: 'a missing required argument', name: 'get_rule_guidance', arguments: {} },
    { row: 'a wrong argument type', name: 'get_rule_guidance', arguments: { id: 279 } },
    {
      row: 'an argument the tool does not take',
      name: 'get_rule_guidance',
      arguments: { id: 'UI-279', extra: 1 },
    },
  ])(
    'arguments that fail the input schema ($row) are a tool error on get_rule_guidance',
    async (row) => {
      const client = await connect(mode);
      const result = await client.callTool({ name: row.name, arguments: row.arguments });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain('Input validation error');
    },
  );

  test.each([
    { row: 'a missing required argument', name: 'find_tokens', arguments: {} },
    { row: 'a wrong argument type', name: 'get_guidance', arguments: { topic: 5 } },
    {
      row: 'a limit over the maximum',
      name: 'find_tokens',
      arguments: { query: 'text', limit: MAXIMUM_TOKEN_LIMIT + 1 },
    },
  ])(
    'arguments that fail the input schema ($row) are a tool error on a guidance or token tool',
    async (row) => {
      const client = await connect(mode);
      const result = await client.callTool({ name: row.name, arguments: row.arguments });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain('Input validation error');
      expect(result.structuredContent).toBeUndefined();
    },
  );

  test('a call to an unknown tool is a protocol error, not a result', async () => {
    const client = await connect(mode);
    const failure = await rejectionOf(client.callTool({ name: 'no_such_tool', arguments: {} }));
    expect(failure).toMatchObject({ code: -32602 });
  });

  test.each([
    { row: 'a missing query', name: 'search_components', arguments: {} },
    {
      row: 'a limit over the maximum',
      name: 'search_components',
      arguments: { query: 'button', limit: MAXIMUM_SEARCH_LIMIT + 1 },
    },
    {
      row: 'an argument the tool does not take',
      name: 'get_component',
      arguments: { id: 'button', extra: 1 },
    },
    {
      row: 'a single identifier to compare',
      name: 'compare_components',
      arguments: { ids: ['button'] },
    },
  ])('arguments that fail the input schema ($row) are a tool error', async (row) => {
    const client = await connect(mode);
    const result = await client.callTool({ name: row.name, arguments: row.arguments });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('Input validation error');
    expect(result.structuredContent).toBeUndefined();
  });

  test('a query with no word to search for is a tool error, not an empty result', async () => {
    const client = await connect(mode);
    const result = await client.callTool({
      name: 'search_components',
      arguments: { query: '!!!' },
    });
    expect(result.isError).toBe(true);
    expect((result.structuredContent as { code: string }).code).toBe('Unprocessable');
  });
});

describe('GET /mcp/server-card', () => {
  test('names the server, its version, endpoint, protocol versions and tools', async () => {
    const response = await request(SERVER_CARD_PATH);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    const card = (await response.json()) as Record<string, unknown>;
    expect(card['name']).toBe(SERVER_NAME);
    expect(card['title']).toEqual(expect.any(String));
    expect(card['title']).not.toBe('');
    expect(card['description']).toContain('describe the main branch');
    expect(card['version']).toMatch(/^\d+\.\d+\.\d+$/u);
    // The host is the one the request named, which the harness maps to a local port.
    expect(new URL(card['endpoint'] as string).pathname).toBe('/mcp');
    expect(card['protocolVersions']).toEqual([...PROTOCOL_VERSIONS]);
    expect(card['tools']).toEqual(toolNames());
  });

  test('lists the tools the server serves and the lanes it negotiates', async () => {
    const cardResponse = await request(SERVER_CARD_PATH);
    const card = (await cardResponse.json()) as {
      tools: string[];
      protocolVersions: string[];
    };
    const client = await connect({ pin: card.protocolVersions[0]! });
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(card.tools);
    expect(client.getNegotiatedProtocolVersion()).toBe(card.protocolVersions[0]);
  });

  test('does not change what GET /mcp answers', async () => {
    expect(await statusOf('/mcp')).toBe(405);
    expect(await statusOf(SERVER_CARD_PATH, { method: 'POST', body: '{}' })).toBe(405);
  });
});

describe('the methods /mcp does not take', () => {
  test.each(['GET', 'DELETE'])('%s /mcp answers 405 and names POST', async (method) => {
    const response = await request('/mcp', { method });
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
  });
});

describe('the Origin check on /mcp', () => {
  test.each([
    { row: 'an absent origin', headers: {}, status: 200 },
    { row: 'a well-formed https origin', headers: { origin: 'https://example.com' }, status: 200 },
    { row: 'a loopback origin', headers: { origin: 'http://localhost:3000' }, status: 200 },
    { row: 'a loopback address origin', headers: { origin: 'http://127.0.0.1:8080' }, status: 200 },
    { row: 'the null origin', headers: { origin: 'null' }, status: 403 },
    { row: 'a non-loopback http origin', headers: { origin: 'http://example.com' }, status: 403 },
    { row: 'a malformed origin', headers: { origin: 'not an origin' }, status: 403 },
  ])('$row answers $status', async ({ headers, status }) => {
    const response = await post(listTools, headers);
    expect(response.status).toBe(status);
    if (status === 403) {
      const body = (await response.json()) as { error: { code: number } };
      expect(body.error.code).toBe(-32000);
    }
  });
});

describe('malformed input to /mcp', () => {
  test('a body over the size cap is refused as too large', async () => {
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: { padding: 'x'.repeat(MAXIMUM_REQUEST_BYTES) },
    });
    const response = await post(body);
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: { code: -32000 } });
  });

  test('a body that is not JSON is a parse error', async () => {
    const response = await post('{"jsonrpc": ');
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: -32700 } });
  });
});

describe('what is not the MCP server stays the static site', () => {
  test('answers a path the site serves from its assets, with the site headers', async () => {
    const response = await request(SITE_FILE);
    expect(response.status).toBe(200);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await response.json()).toEqual({ site: true });
  });

  // The knowledge assets are the server's data, which only the tools read, through the asset
  // binding: a direct request answers 404 however the path is spelled.
  test.each([
    '/mcp-knowledge/chat/chat.json',
    '/mcp-knowledge/packages.json',
    '/mcp-knowledge/tokens.json',
    '/mcp-knowledge/guidance/index.json',
    '/mcp-knowledge/guidance/composition.json',
    '/mcp-knowledge',
    '/mcp-knowledge/',
    '/MCP-Knowledge/chat/chat.json',
    '/mcp%2Dknowledge/chat/chat.json',
    '/mcp-knowledge%2Fchat%2Fchat.json',
    '//mcp-knowledge/chat/chat.json',
    '/%6dcp-knowledge/chat/chat.json',
  ])('%s is not served', async (path) => {
    const response = await request(path);
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('props');
  });

  test('the tools still read the assets the direct request is refused', async () => {
    const client = await connect(lanes[0]!.mode);
    const result = await client.callTool({ name: 'get_component', arguments: { id: 'chat' } });
    expect(result.isError).toBeFalsy();
    expect(structured(result).props).toBeDefined();
  });

  test.each(['/mcpx', '/mcp/', '/mcp/unknown', '/not-a-page'])(
    '%s is answered by the assets, not the MCP server',
    async (path) => {
      expect(await statusOf(path)).toBe(404);
    },
  );

  test('still redirects a legacy link before it reaches the assets', async () => {
    const response = await request('/c/button', { redirect: 'manual' });
    expect(response.status).toBe(301);
  });

  test('puts the site headers on an MCP answer', async () => {
    const response = await post(listTools);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('the guidance is projected from the authored documents', () => {
  /** A sentence of the brand book's Composition section, which this test changes in a copy. */
  const SENTENCE = 'Space before tone before border';
  const CHANGED = 'Tone before space before border, said differently for this test';
  let changedDirectory = '';
  let changedWorker: RunningWorker;

  beforeAll(async () => {
    const documents = await readGuidanceDocuments();
    expect(documents['brand-book']).toContain(SENTENCE);
    changedDirectory = await mkdtemp(join(tmpdir(), 'cinder-knowledge-changed-'));
    await writeKnowledgeAssets(changedDirectory, {
      publishedVersion: async (name) => publishedVersions[name] ?? null,
      guidanceDocuments: {
        ...documents,
        'brand-book': documents['brand-book'].replace(SENTENCE, CHANGED),
      },
    });
    const { date, flags } = await declaredConfiguration();
    changedWorker = await startWorker({
      entry,
      assets: changedDirectory,
      compatibilityDate: date,
      compatibilityFlags: flags,
      exactCompatibilityFlags: true,
    });
  });

  afterAll(async () => {
    await changedWorker?.dispose();
    await rm(changedDirectory, { recursive: true, force: true });
  });

  /** The text `get_guidance` serves for `composition`, from the Worker over `assetsWorker`. */
  async function compositionText(assetsWorker: RunningWorker): Promise<string> {
    const response = await assetsWorker.dispatchFetch(new URL('/mcp', origin).href, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': PROTOCOL_VERSIONS[1],
        connection: 'close',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_guidance', arguments: { topic: 'composition' } },
      }),
    });
    const body = await response.text();
    const data = body.split('\n').find((line) => line.startsWith('data: '));
    const message = JSON.parse(data === undefined ? body : data.slice('data: '.length)) as {
      result: { structuredContent: { text: string } };
    };
    return message.result.structuredContent.text;
  }

  test('a changed sentence in a copy of a source document changes the served text', async () => {
    const original = await compositionText(worker);
    const changed = await compositionText(changedWorker);
    expect(original).toContain(SENTENCE);
    expect(changed).not.toContain(SENTENCE);
    expect(changed).toContain(CHANGED);
    // Nothing else moved: the two texts differ at the one sentence.
    expect(changed.replace(CHANGED, SENTENCE)).toBe(original);
  });
});
