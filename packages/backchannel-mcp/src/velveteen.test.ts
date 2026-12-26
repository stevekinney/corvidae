import { defineOperation, principalFromApiKey } from '@lostgradient/backchannel';
import { externalOAuth, hostedOAuth, OAuthStore } from '@lostgradient/mcp/oauth';
import { MemoryStorage } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { expect, test } from 'bun:test';
import { z } from 'zod';
import type { OperationMcpResource } from './operation-tools.ts';
import { mountCatalog } from './velveteen.ts';

/** What Velveteen passes the catalog mounted at `/api` in an application based at `base`. */
const mounted = (base: string, basePath = '/api') => ({
  publicOrigin: 'https://equipment.example',
  mountPath: `${base}${basePath}`,
});

test('claims the root paths of the hosted issuer path only', () => {
  const group = mountCatalog({
    basePath: '/api',
    publicOrigin: 'https://equipment.example',
    operations: [],
    host: {},
    authenticateApi: async () => new Response(null, { status: 401 }),
    mcp: {
      serverInfo: { name: 'equipment', version: '1' },
      authorization: {
        issuer: 'https://equipment.example/tenant',
        verifyAccessToken: async () => null,
        resolvePrincipal: async () => null,
        handle: async () => new Response(),
      },
    },
  })['/api']!;
  expect(group.rootPaths('/app')).toContain('/tenant/oauth/token');
});

test.each(['/café space', '/caf%C3%A9%20space'])(
  'advertises canonical catalog paths for %s',
  async (basePath) => {
    const read = defineOperation({
      name: 'equipment.lookup',
      summary: 'Lookup',
      destructive: false,
      mcpExposable: true,
      inputSchema: z.object({}),
      outputSchema: z.object({ name: z.string() }),
      access: { kind: 'scoped', scopes: { kind: 'allOf', scopes: ['equipment:read'] } },
      transports: { http: false, jsonRpcHttp: true, jsonRpcWebSocket: false, jsonRpcStdio: false },
      unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
      invoke: async () => ({ name: 'Camera' }),
    });
    const principal = principalFromApiKey({ subject: 'user', scopes: ['equipment:read'] });
    const mounts = mountCatalog({
      basePath,
      publicOrigin: 'https://equipment.example',
      operations: [read],
      host: {},
      authenticateApi: async () => ({ method: 'api-key', principal }),
      mcp: {
        serverInfo: { name: 'equipment', version: '1' },
        authorization: externalOAuth({
          issuer: 'https://login.example',
          verifyAccessToken: async () => null,
          resolvePrincipal: async () => ({ principal, delegableScopes: ['equipment:read'] }),
        }),
      },
    });
    const group = mounts['/caf%C3%A9%20space']!;
    expect(group.rootPaths('/app space')).toEqual([
      '/.well-known/oauth-protected-resource/app%20space/caf%C3%A9%20space/mcp',
    ]);
    const service = group.start(mounted('/app space', '/caf%C3%A9%20space')).fetch;
    const response = await service(
      new Request(
        'https://equipment.example/.well-known/oauth-protected-resource/app%20space/caf%C3%A9%20space/mcp',
      ),
    );
    expect(await response.json()).toEqual({
      resource: 'https://equipment.example/app%20space/caf%C3%A9%20space/mcp',
      authorization_servers: ['https://login.example'],
      scopes_supported: ['equipment:read'],
    });
  },
);

/** An MCP client that reaches a started mount's default resource with a bearer token. */
async function connectWithBearer(
  service: (request: Request) => Promise<Response>,
  token: string,
  mode: 'modern' | 'legacy',
) {
  const transport = new StreamableHTTPClientTransport(
    new URL('https://equipment.example/app/api/mcp'),
    {
      fetch: (url, init) => {
        const request = new Request(url, init);
        const target = new URL(request.url);
        target.pathname = '/mcp';
        const headers = new Headers(request.headers);
        headers.set('authorization', `Bearer ${token}`);
        return service(
          new Request(target, {
            method: request.method,
            headers,
            body: request.body,
            signal: request.signal,
            duplex: 'half',
          } as RequestInit),
        );
      },
    },
  );
  const client = new Client(
    { name: 'test', version: '1' },
    { versionNegotiation: { mode: mode === 'modern' ? { pin: '2026-07-28' } : 'legacy' } },
  );
  await client.connect(transport);
  return client;
}

test.each(['modern', 'legacy'] as const)(
  'dispatches catalog tools with current authority (%s)',
  async (mode) => {
    let name = 'Camera';
    let renames = 0;
    const read = defineOperation({
      name: 'equipment.lookup',
      summary: 'Lookup',
      destructive: false,
      mcpExposable: true,
      inputSchema: z.object({}),
      outputSchema: z.object({ name: z.string() }),
      access: { kind: 'scoped', scopes: { kind: 'allOf', scopes: ['equipment:read'] } },
      transports: { http: false, jsonRpcHttp: true, jsonRpcWebSocket: false, jsonRpcStdio: false },
      unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
      invoke: async () => ({ name }),
    });
    const write = defineOperation({
      name: 'equipment.rename',
      summary: 'Rename',
      destructive: true,
      mcpExposable: true,
      inputSchema: z.object({ name: z.string() }),
      outputSchema: z.object({ name: z.string() }),
      access: { kind: 'scoped', scopes: { kind: 'allOf', scopes: ['equipment:write'] } },
      transports: { http: false, jsonRpcHttp: true, jsonRpcWebSocket: false, jsonRpcStdio: false },
      unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
      authorize: async ({ input }) =>
        input.name === 'Restricted'
          ? { allowed: false, reason: 'Asset is restricted' }
          : { allowed: true },
      invoke: async ({ input }) => {
        renames++;
        name = input.name;
        return { name };
      },
    });
    const principal = principalFromApiKey({
      subject: 'user',
      scopes: ['equipment:read', 'equipment:write'],
    });
    const authorization = externalOAuth({
      issuer: 'https://login.example',
      verifyAccessToken: async (token: string) => ({
        issuer: 'https://login.example',
        audience: 'https://equipment.example/app/api/mcp',
        expiresAt: Date.now() + 60000,
        subject: token,
        scopes: token === 'editor' ? ['equipment:read', 'equipment:write'] : ['equipment:read'],
      }),
      resolvePrincipal: async (grant) => ({
        principal,
        delegableScopes:
          grant.subject === 'reader' ? ['equipment:read'] : ['equipment:read', 'equipment:write'],
      }),
    });
    const group = mountCatalog({
      basePath: '/api',
      publicOrigin: 'https://equipment.example',
      operations: [read, write],
      host: {},
      authenticateApi: async () => ({ method: 'api-key', principal }),
      mcp: { serverInfo: { name: 'equipment', version: '1' }, authorization },
    })['/api']!;
    const service = group.start(mounted('/app')).fetch;
    const clients: Client[] = [];
    async function connect(token: string, fetchService = service) {
      const client = await connectWithBearer(fetchService, token, mode);
      clients.push(client);
      return client;
    }
    try {
      const reader = await connect('reader');
      const tools = await reader.listTools().then((result) => result.tools);
      expect(
        tools.find((tool) => tool.name === 'equipment.lookup')?._meta?.['securitySchemes'],
      ).toEqual([{ type: 'oauth2', scopes: ['equipment:read'] }]);
      expect(
        tools.find((tool) => tool.name === 'equipment.rename')?._meta?.['securitySchemes'],
      ).toEqual([{ type: 'oauth2', scopes: ['equipment:write'] }]);
      expect(
        await reader
          .callTool({ name: 'equipment.lookup', arguments: {} })
          .then((result) => result.structuredContent),
      ).toEqual({ name: 'Camera' });
      const denied = await reader.callTool({
        name: 'equipment.rename',
        arguments: { name: 'Tripod' },
      });
      expect(denied.isError).toBe(true);
      expect(denied._meta?.['mcp/www_authenticate']).toBeUndefined();
      const upgrade = await connect('upgrade');
      const domainDenial = await upgrade.callTool({
        name: 'equipment.rename',
        arguments: { name: 'Restricted' },
      });
      expect(domainDenial.isError).toBe(true);
      expect(domainDenial._meta?.['mcp/www_authenticate']).toBeUndefined();
      expect(domainDenial.structuredContent).toMatchObject({
        code: 'Forbidden',
        data: { reason: 'Asset is restricted' },
      });
      expect(renames).toBe(0);
      const insufficient = await upgrade.callTool({
        name: 'equipment.rename',
        arguments: { name: 'Tripod' },
      });
      expect(insufficient.isError).toBe(true);
      expect(JSON.stringify(insufficient._meta)).toContain('insufficient_scope');
      expect(renames).toBe(0);
      const { checkPolicy: _unusedPolicy, ...customWrite } = write;
      const customService = mountCatalog({
        basePath: '/api',
        publicOrigin: 'https://equipment.example',
        operations: [read, customWrite],
        host: {},
        authenticateApi: async () => ({ method: 'api-key', principal }),
        mcp: { serverInfo: { name: 'equipment', version: '1' }, authorization },
      })['/api']!.start(mounted('/app')).fetch;
      const custom = await connect('upgrade', customService);
      const unchecked = await custom.callTool({
        name: 'equipment.rename',
        arguments: { name: 'Tripod' },
      });
      expect(unchecked.isError).toBe(true);
      expect(unchecked._meta?.['mcp/www_authenticate']).toBeUndefined();
      expect(renames).toBe(0);
      const editor = await connect('editor');
      expect(
        await editor
          .callTool({ name: 'equipment.rename', arguments: { name: 'Tripod' } })
          .then((result) => result.structuredContent),
      ).toEqual({ name: 'Tripod' });
      expect(
        await editor
          .callTool({ name: 'equipment.lookup', arguments: {} })
          .then((result) => result.structuredContent),
      ).toEqual({ name: 'Tripod' });
      expect(renames).toBe(1);
      const restricted = mountCatalog({
        basePath: '/api',
        publicOrigin: 'https://equipment.example',
        operations: [read, write],
        host: {},
        authenticateApi: async () => ({ method: 'api-key', principal }),
        mcp: {
          serverInfo: { name: 'equipment', version: '1' },
          authorization,
          requiredScopes: ['equipment:write'],
        },
      })['/api']!.start(mounted('/app')).fetch;
      const admission = await restricted(
        new Request('https://equipment.example/mcp', {
          headers: { authorization: 'Bearer upgrade' },
        }),
      );
      expect(admission.status).toBe(403);
      expect(admission.headers.get('www-authenticate')).toContain('insufficient_scope');
      expect(admission.headers.get('www-authenticate')).toContain('scope="equipment:write"');
      expect(admission.headers.get('www-authenticate')).toContain(
        '/.well-known/oauth-protected-resource/app/api/mcp',
      );
      expect(renames).toBe(1);
    } finally {
      await Promise.all(clients.map((client) => client.close()));
    }
  },
);

const rootPrincipal = principalFromApiKey({ subject: 'user', scopes: ['equipment:read'] });
const rootLookup = defineOperation({
  name: 'equipment.lookup',
  summary: 'Lookup',
  destructive: false,
  mcpExposable: true,
  inputSchema: z.object({}),
  outputSchema: z.object({ name: z.string() }),
  access: { kind: 'scoped', scopes: { kind: 'allOf', scopes: ['equipment:read'] } },
  transports: { http: false, jsonRpcHttp: true, jsonRpcWebSocket: false, jsonRpcStdio: false },
  unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
  invoke: async () => ({ name: 'Camera' }),
});
const rootAuthority = () =>
  externalOAuth({
    issuer: 'https://login.example',
    verifyAccessToken: async () => null,
    resolvePrincipal: async () => ({
      principal: rootPrincipal,
      delegableScopes: ['equipment:read'],
    }),
  });
const catalogWith = (
  mcp: Partial<Parameters<typeof mountCatalog>[0]['mcp']> = {},
  basePath = '/api',
) =>
  mountCatalog({
    basePath,
    publicOrigin: 'https://equipment.example',
    operations: [rootLookup],
    host: {},
    authenticateApi: async () => ({ method: 'api-key', principal: rootPrincipal }),
    mcp: {
      serverInfo: { name: 'equipment', version: '1' },
      authorization: rootAuthority(),
      ...mcp,
    },
  })[basePath]!;

test.each(['', '/app'])('registers a root MCP path and its metadata for base %p', (base) => {
  const paths = catalogWith({ path: '/mcp' }).rootPaths(base);
  expect(paths).toContain('/mcp');
  expect(paths).toContain('/.well-known/oauth-protected-resource/mcp');
  expect(paths).not.toContain(`/.well-known/oauth-protected-resource${base}/api/mcp`);
  expect(paths).not.toContain(`${base}/api/mcp`);
});

test('advertises the root MCP resource and hands it to a hosted profile', async () => {
  const received: { origin: string; resourcePath: string; scopes: string[] }[] = [];
  const group = catalogWith({
    path: '/mcp',
    authorization: {
      configure(options) {
        received.push(options);
        return rootAuthority();
      },
    },
  });
  const service = group.start(mounted('/app')).fetch;
  const response = await service(
    new Request('https://equipment.example/.well-known/oauth-protected-resource/mcp'),
  );
  expect(await response.json()).toEqual({
    resource: 'https://equipment.example/mcp',
    authorization_servers: ['https://login.example'],
    scopes_supported: ['equipment:read'],
  });
  expect(received.map(({ resourcePath }) => resourcePath)).toEqual(['/mcp']);
});

test('still serves the default MCP resource when no path is given', async () => {
  const group = catalogWith();
  expect(group.rootPaths('/app')).toEqual(['/.well-known/oauth-protected-resource/app/api/mcp']);
  const service = group.start(mounted('/app')).fetch;
  const metadata = await service(
    new Request('https://equipment.example/.well-known/oauth-protected-resource/app/api/mcp'),
  );
  const advertised = await metadata.json();
  expect(advertised.resource).toBe('https://equipment.example/app/api/mcp');
  const challenge = await service(new Request('https://equipment.example/mcp', { method: 'POST' }));
  expect(challenge.status).toBe(401);
  expect(challenge.headers.get('www-authenticate')).toContain(
    'resource_metadata="https://equipment.example/.well-known/oauth-protected-resource/app/api/mcp"',
  );
});

test.each([
  '',
  '/',
  'mcp',
  '/mcp/',
  '//x',
  '/mcp?x=1',
  '/mcp#x',
  '/a\\b',
  '/./x',
  '/../x',
  '/a/./x',
  '/a/%2E%2E/x',
  '/%zz',
])('refuses the MCP resource path %p', (path) => {
  expect(() => catalogWith({ path })).toThrow(new TypeError('Invalid MCP resource path'));
});

test('serves MCP only for a root arrival when a path is set', async () => {
  const service = catalogWith({ path: '/mcp' }).start(mounted('/app')).fetch;
  const post = () => new Request('https://equipment.example/mcp', { method: 'POST' });
  const served = await service(post(), { root: true });
  const stripped = await service(post(), { root: false });
  const direct = await service(post());
  expect([served.status, stripped.status, direct.status]).toEqual([401, 404, 404]);
});

const hostedConfigurations = (additionalScopes?: Record<string, string>) => {
  const received: Record<string, unknown>[] = [];
  const group = catalogWith({
    ...(additionalScopes === undefined ? {} : { additionalScopes }),
    authorization: {
      configure(options) {
        received.push(options);
        return rootAuthority();
      },
    },
  });
  return { group, received };
};

test('passes additional scopes to a hosted profile and lists them after the catalog scopes', async () => {
  const { group, received } = hostedConfigurations({ 'events:receive': 'Receive events' });
  const service = group.start(mounted('/app')).fetch;
  const metadata = await service(
    new Request('https://equipment.example/.well-known/oauth-protected-resource/app/api/mcp'),
  ).then((result) => result.json());
  expect(metadata.scopes_supported).toEqual(['equipment:read', 'events:receive']);
  expect(received).toEqual([
    {
      origin: 'https://equipment.example',
      resourcePath: '/app/api/mcp',
      scopes: ['equipment:read'],
      additionalScopes: { 'events:receive': 'Receive events' },
    },
  ]);
});

test('omits the additional scopes key when the option is absent', () => {
  const { group, received } = hostedConfigurations();
  group.start(mounted('/app'));
  expect(received).toHaveLength(1);
  expect('additionalScopes' in received[0]!).toBe(false);
});

test('lets requiredScopes name an additional scope', async () => {
  const group = catalogWith({
    additionalScopes: { 'events:receive': 'Receive events' },
    requiredScopes: ['events:receive'],
    authorization: { configure: () => rootAuthority() },
  });
  const response = await group
    .start(mounted('/app'))
    .fetch(new Request('https://equipment.example/mcp', { method: 'POST' }));
  expect(response.status).toBe(401);
});

test.each([
  ['a name equal to an MCP operation scope', { 'equipment:read': 'Read' }],
  ['an empty description', { 'events:receive': '' }],
  ['a whitespace description', { 'events:receive': ' \t' }],
  ['an empty name', { '': 'Nothing' }],
  ['a name outside the scope pattern', { 'events receive': 'Receive' }],
])('refuses additional scopes with %s at the call', (_label, additionalScopes) => {
  expect(() =>
    catalogWith({ additionalScopes, authorization: { configure: () => rootAuthority() } }),
  ).toThrow(TypeError);
});

test('refuses additional scopes alongside a prebuilt authority at the call', () => {
  expect(() => catalogWith({ additionalScopes: { 'events:receive': 'Receive events' } })).toThrow(
    TypeError,
  );
});

type Authorization = Parameters<typeof mountCatalog>[0]['mcp']['authorization'];
const devicePath = '/oauth/device_authorization';
const prebuilt = (extra: Record<string, unknown> = {}) => ({
  issuer: 'https://equipment.example/tenant',
  verifyAccessToken: async () => null,
  resolvePrincipal: async () => null,
  handle: async () => new Response(),
  ...extra,
});

test.each<[string, Authorization, string | null]>([
  [
    'a flagged profile',
    { deviceAuthorization: true, configure: () => rootAuthority() },
    devicePath,
  ],
  [
    'a flagged authority that serves its issuer',
    prebuilt({ deviceAuthorization: true }),
    `/tenant${devicePath}`,
  ],
  [
    'a profile flagged false',
    { deviceAuthorization: false, configure: () => rootAuthority() },
    null,
  ],
  [
    'a profile that only its configured authority flags',
    { configure: () => ({ ...rootAuthority(), deviceAuthorization: true }) },
    null,
  ],
  ['an authority without the flag', prebuilt(), null],
  [
    'a flagged authority that serves no issuer routes',
    {
      issuer: 'https://login.example',
      verifyAccessToken: async () => null,
      resolvePrincipal: async () => null,
      deviceAuthorization: true,
    },
    null,
  ],
])('claims the device endpoint for %s', (_label, authorization, expected) => {
  const group = catalogWith({ authorization });
  const paths = group.rootPaths('/app');
  expect(paths.filter((path) => path.endsWith(devicePath))).toEqual(expected ? [expected] : []);
});

test('keeps the flag a profile held when the catalog was mounted', () => {
  const profile = { deviceAuthorization: true, configure: () => rootAuthority() };
  const group = catalogWith({ authorization: profile });
  profile.deviceAuthorization = false;
  expect(group.rootPaths('')).toContain(devicePath);
});

const deviceFunctions = {
  lookupDeviceCode: async () => null,
  approveDeviceCode: async () => 'approved' as const,
  denyDeviceCode: async () => 'denied' as const,
};

test.each<[string, (authority: ReturnType<typeof prebuilt>) => Authorization]>([
  ['a prebuilt authority', (authority) => authority],
  ['a profile', (authority) => ({ configure: () => authority })],
])('returns the device functions of %s, also after close', async (_label, authorizationOf) => {
  const calls: unknown[][] = [];
  const authority = prebuilt({
    ...deviceFunctions,
    async approveDeviceCode(...input: unknown[]) {
      calls.push(input);
      return 'approved' as const;
    },
  });
  const service = catalogWith({ authorization: authorizationOf(authority) }).start(mounted('/app'));
  service.close();
  const member = { subject: 'subject', tenant: 'tenant', stillSignedIn: async () => true };
  expect(await service.lookupDeviceCode?.('BCDF-GHJK', member)).toBeNull();
  expect(await service.approveDeviceCode?.('BCDF-GHJK', member)).toBe('approved');
  expect(await service.denyDeviceCode?.('BCDF-GHJK', member)).toBe('denied');
  expect(calls).toEqual([['BCDF-GHJK', member]]);
});

const appPage = {
  uri: 'ui://equipment/page',
  name: 'equipment-page',
  mimeType: 'text/html;profile=mcp-app',
  text: '<!doctype html><title>equipment</title>',
};
const appPageMeta = () => ({ ui: { csp: { connectDomains: ['https://equipment.example'] } } });

test.each(['modern', 'legacy'] as const)(
  'forwards MCP Apps resources and tool metadata as they were at the call (%s)',
  async (mode) => {
    const page = { ...appPage, _meta: appPageMeta() };
    const editorPage: OperationMcpResource = {
      ...appPage,
      uri: 'ui://equipment/editor',
      name: 'equipment-editor',
      authorize: ({ principal }) =>
        principal.method !== 'unauthenticated' && principal.scopes.has('equipment:write'),
    };
    const resources: OperationMcpResource[] = [page, editorPage];
    const toolMeta = { 'equipment.lookup': { ui: { resourceUri: appPage.uri } } };
    const defaultToolMeta = { ui: { visibility: ['app'] } };
    const principal = principalFromApiKey({
      subject: 'user',
      scopes: ['equipment:read', 'equipment:write'],
    });
    const service = mountCatalog({
      basePath: '/api',
      publicOrigin: 'https://equipment.example',
      operations: [rootLookup, defineOperation({ ...rootLookup, name: 'equipment.count' })],
      host: {},
      authenticateApi: async () => ({ method: 'api-key', principal }),
      mcp: {
        serverInfo: { name: 'equipment', version: '1' },
        authorization: externalOAuth({
          issuer: 'https://login.example',
          verifyAccessToken: async (token: string) => ({
            issuer: 'https://login.example',
            audience: 'https://equipment.example/app/api/mcp',
            expiresAt: Date.now() + 60000,
            subject: token,
            scopes: token === 'editor' ? ['equipment:read', 'equipment:write'] : ['equipment:read'],
          }),
          resolvePrincipal: async () => ({
            principal,
            delegableScopes: ['equipment:read', 'equipment:write'],
          }),
        }),
        resources,
        toolMeta,
        defaultToolMeta,
      },
    })['/api']!.start(mounted('/app')).fetch;
    page.text = 'changed';
    page._meta.ui.csp.connectDomains.push('https://changed.example');
    Object.assign(editorPage, { uri: 'ui://changed', authorize: () => true });
    resources.push({ ...appPage, uri: 'ui://equipment/late' });
    toolMeta['equipment.lookup'].ui.resourceUri = 'ui://changed';
    defaultToolMeta.ui.visibility.push('model');

    const reader = await connectWithBearer(service, 'reader', mode);
    const editor = await connectWithBearer(service, 'editor', mode);
    try {
      const listed = await reader.listResources();
      expect(listed.resources.map((resource) => resource.uri)).toEqual([appPage.uri]);
      expect(listed.resources[0]?._meta).toEqual(appPageMeta());
      const read = await reader.readResource({ uri: appPage.uri });
      expect(read.contents).toEqual([
        { uri: appPage.uri, mimeType: appPage.mimeType, text: appPage.text, _meta: appPageMeta() },
      ]);
      const refused = await rejectionOf(reader.readResource({ uri: 'ui://equipment/editor' }));
      expect(refused).toBeInstanceOf(Error);
      const editorListed = await editor.listResources();
      expect(editorListed.resources.map((resource) => resource.uri)).toEqual([
        appPage.uri,
        'ui://equipment/editor',
      ]);
      const { tools } = await reader.listTools();
      expect(tools.find((tool) => tool.name === 'equipment.lookup')?._meta).toMatchObject({
        ui: { resourceUri: appPage.uri },
      });
      expect(tools.find((tool) => tool.name === 'equipment.count')?._meta?.['ui']).toEqual({
        visibility: ['app'],
      });
    } finally {
      await Promise.all([reader.close(), editor.close()]);
    }
  },
);

test('accepts a resource class whose members live on its prototype, and metadata JSON can carry', () => {
  class Page implements OperationMcpResource {
    get uri() {
      return appPage.uri;
    }
    get name() {
      return appPage.name;
    }
    get mimeType() {
      return appPage.mimeType;
    }
    get text() {
      return appPage.text;
    }
  }
  const second = { ...appPage, uri: 'ui://equipment/second' };
  expect(() =>
    catalogWith({
      resources: [new Page(), second],
      defaultToolMeta: { home: new URL('https://equipment.example') },
    }),
  ).not.toThrow();
  // Reading the members, not spreading them, is what keeps the duplicate check seeing the URI.
  expect(() => catalogWith({ resources: [new Page(), new Page()] })).toThrow(appPage.uri);
});

test.each<[string, OperationMcpResource[]]>([
  ['a duplicate URI', [appPage, appPage]],
  ['an empty URI', [{ ...appPage, uri: '' }]],
  ['an empty name', [{ ...appPage, name: '' }]],
  ['an empty media type', [{ ...appPage, mimeType: '' }]],
])('refuses resources with %s at the call', (_label, resources) => {
  expect(() => catalogWith({ resources })).toThrow(RangeError);
});

const hostedAt = (publicOrigin: string) => {
  const profile = hostedOAuth({
    stores: new OAuthStore(new MemoryStorage()),
    defaultScopes: ['equipment:read'],
    scopeDescriptions: { 'equipment:read': 'Read equipment' },
    identity: {
      session: async () => null,
      signIn: async () => new Response(null, { status: 401 }),
      principalForGrant: async () => ({
        principal: principalFromApiKey({ subject: 'user', scopes: ['equipment:read'] }),
        delegableScopes: ['equipment:read'],
      }),
    },
  });
  return mountCatalog({
    basePath: '/api',
    publicOrigin,
    operations: [rootLookup],
    host: {},
    authenticateApi: async () => new Response(null, { status: 401 }),
    mcp: { serverInfo: { name: 'equipment', version: '1' }, authorization: profile },
  })['/api']!;
};

test.each(['http://localhost:8787', 'http://127.0.0.1:8787', 'http://[::1]:8787'])(
  'serves a hosted issuer and its protected resource on loopback at %s',
  async (origin) => {
    const service = hostedAt(origin).start(mounted('')).fetch;
    const resource = await service(
      new Request(`${origin}/.well-known/oauth-protected-resource/api/mcp`),
    );
    expect(await resource.json()).toMatchObject({
      resource: `${origin}/api/mcp`,
      authorization_servers: [origin],
    });
    const server = await service(new Request(`${origin}/.well-known/oauth-authorization-server`));
    expect(await server.json()).toMatchObject({ issuer: origin });
  },
);

test.each(['http://equipment.example', 'http://localhost.equipment.example'])(
  'refuses a hosted issuer over http away from loopback at %s',
  (origin) => {
    expect(() => hostedAt(origin).start(mounted(''))).toThrow(TypeError);
  },
);

test('omits the device functions an authority does not provide', () => {
  const service = catalogWith().start(mounted('/app'));
  expect(Object.keys(service).toSorted()).toEqual(['close', 'fetch', 'verifyAccessToken']);
  const partial = catalogWith({
    authorization: prebuilt({ lookupDeviceCode: deviceFunctions.lookupDeviceCode }),
  }).start(mounted('/app'));
  expect('lookupDeviceCode' in partial).toBe(true);
  expect('approveDeviceCode' in partial).toBe(false);
  expect('denyDeviceCode' in partial).toBe(false);
});
