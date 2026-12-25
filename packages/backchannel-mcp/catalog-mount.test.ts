import { defineOperation, principalFromApiKey } from '@lostgradient/backchannel';
import { mountCatalog } from '@lostgradient/backchannel-mcp/velveteen';
import { externalOAuth, hostedOAuth, OAuthStore } from '@lostgradient/mcp/oauth';
import { MemoryStorage } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { createApplication } from '@lostgradient/velveteen/server';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { z } from 'zod';

test('mounts a hosted issuer and catalog in a Velveteen app', async () => {
  using storage = new MemoryStorage();
  let currentName = 'Camera';
  let writes = 0;
  let revocations = 0;
  let subscriptions = 0;
  let role = 'reader';
  const principal = principalFromApiKey({
    subject: 'user',
    scopes: ['equipment:read', 'equipment:write'],
  });
  const read = defineOperation({
    name: 'equipment.lookup',
    summary: 'Lookup',
    destructive: false,
    mcpExposable: true,
    inputSchema: z.object({}),
    outputSchema: z.object({ name: z.string() }),
    access: {
      kind: 'scoped',
      scopes: { kind: 'allOf', scopes: ['equipment:read'] },
    },
    transports: {
      http: false,
      jsonRpcHttp: true,
      jsonRpcWebSocket: false,
      jsonRpcStdio: false,
    },
    unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
    invoke: async () => ({ name: currentName }),
  });
  const write = defineOperation({
    name: 'equipment.rename',
    summary: 'Rename',
    destructive: true,
    mcpExposable: true,
    inputSchema: z.object({ name: z.string() }),
    outputSchema: z.object({ name: z.string() }),
    access: {
      kind: 'scoped',
      scopes: { kind: 'allOf', scopes: ['equipment:write'] },
    },
    transports: {
      http: false,
      jsonRpcHttp: true,
      jsonRpcWebSocket: false,
      jsonRpcStdio: false,
    },
    unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
    invoke: async ({ input }) => {
      currentName = input.name;
      writes++;
      return { name: currentName };
    },
  });
  const authorization = hostedOAuth({
    stores: new OAuthStore(storage),
    notifyGrantRevoked: async () => {
      revocations++;
    },
    subscribeGrantRevocation: () => {
      subscriptions++;
      return () => {};
    },
    defaultScopes: ['equipment:read'],
    scopeDescriptions: {
      'equipment:read': 'Read equipment',
      'equipment:write': 'Rename equipment',
    },
    identity: {
      session: async () => ({
        subject: role,
        tenant: 'team',
        binding: 'session',
        stillSignedIn: async () => true,
      }),
      signIn: async () => new Response(null, { status: 401 }),
      principalForGrant: async ({ subject }) => ({
        principal: principalFromApiKey({
          subject,
          scopes: subject === 'reader' ? ['equipment:read'] : ['equipment:read', 'equipment:write'],
        }),
        delegableScopes:
          subject === 'reader' ? ['equipment:read'] : ['equipment:read', 'equipment:write'],
      }),
    },
  });
  const routing = {
    version: 1,
    nodes: [
      {
        id: '/',
        directory: '',
        parentId: null,
        params: [],
        page: { component: 'page.svelte' },
      },
    ],
    routes: [
      {
        id: '/',
        pattern: '^/$',
        params: [],
        node: 0,
        leaf: 0,
        ancestors: [0],
        layouts: [],
        errors: [null],
      },
    ],
  };
  let starts = 0;
  let stops = 0;
  const catalog = mountCatalog({
    basePath: '/api',
    publicOrigin: 'https://equipment.example',
    operations: [read, write],
    host: {},
    authenticateApi: async (request) =>
      request.headers.get('x-session') === 'active'
        ? { method: 'api-key', principal }
        : new Response(null, { status: 401 }),
    mcp: { serverInfo: { name: 'equipment', version: '1' }, authorization },
  })['/api'];
  const app = await createApplication({
    publicOrigin: 'https://equipment.example',
    generation: {
      directory: '.',
      manifest: {
        version: 1,
        basePath: '/app',
        routing,
        client: { file: '', url: '', stylesheets: [], nodes: {} },
        server: { file: '', nodes: {} },
        routes: {},
        assets: [],
        outputs: [],
      },
    } as never,
    registry: {
      manifest: routing,
      nodes: [{ page: async () => ({ default: {} }) }],
      Root: {},
      render: () => ({ body: 'equipment page', head: '' }),
    } as never,
    hooks: {
      handle: async ({ event, resolve }) =>
        event.url.pathname === '/app/internal'
          ? event.fetch(
              event.url.searchParams.get('path') ??
                '/.well-known/oauth-protected-resource/app/api/mcp',
              {
                method: event.request.method,
                headers: event.request.headers,
                body: event.request.body,
                duplex: 'half',
              } as RequestInit,
            )
          : resolve(),
    },
    mounts: {
      '/api': {
        rootPaths: catalog.rootPaths,
        start(mount) {
          starts++;
          const service = catalog.start(mount);
          return {
            fetch: service.fetch,
            close() {
              stops++;
              service.close();
            },
          };
        },
      },
      '/other-service': {
        rootPaths: () => ['/.well-known/unrelated'],
        start: () => () => new Response('other'),
      },
    },
  });
  const request = (path: string, init?: RequestInit) =>
    app.fetch(new Request(`https://equipment.example${path}`, init));
  try {
    expect(starts).toBe(1);
    const metadata = await request('/.well-known/oauth-protected-resource/app/api/mcp').then(
      (result) => result.json(),
    );
    expect(metadata.resource).toBe('https://equipment.example/app/api/mcp');
    expect(metadata.authorization_servers).toEqual(['https://equipment.example']);
    expect(await request('/app/internal').then((result) => result.json())).toEqual(metadata);
    expect(await request('/.well-known/unrelated').then((result) => result.text())).toBe('other');
    expect(await request('/app/').then((result) => result.text())).toContain('equipment page');
    const rpc = await request('/app/api/jsonrpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-session': 'active' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'equipment.lookup',
        params: {},
      }),
    });
    expect(await rpc.json().then((result) => result.result)).toEqual({
      name: 'Camera',
    });
    const internalRpc = await request('/app/internal?path=%2Fapp%2Fapi%2Fjsonrpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-session': 'active' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'equipment.lookup',
        params: {},
      }),
    });
    expect(await internalRpc.json().then((result) => result.result)).toEqual({
      name: 'Camera',
    });
    const refusedRpc = await request('/app/api/jsonrpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'equipment.lookup',
        params: {},
      }),
    });
    expect(refusedRpc.status).toBe(401);
    expect(
      await request('/.well-known/oauth-authorization-server').then((result) => result.status),
    ).toBe(200);
    const registration = await request('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Test client',
        redirect_uris: ['https://client.example/callback'],
        token_endpoint_auth_method: 'none',
      }),
    });
    expect(registration.status).toBe(201);
    const client = await registration.json();
    const verifier = 'a'.repeat(43);
    const query = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: 'https://client.example/callback',
      response_type: 'code',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      resource: metadata.resource,
    });
    const page = await request(`/oauth/authorize?${query}`);
    expect(page.status).toBe(200);
    const html = await page.text();
    const transaction = /name="transaction" value="([^"]+)"/.exec(html)![1];
    const csrf = /name="csrf" value="([^"]+)"/.exec(html)![1];
    const formHeaders = {
      origin: 'https://equipment.example',
      'content-type': 'application/x-www-form-urlencoded',
    };
    const approved = await request('/oauth/authorize', {
      method: 'POST',
      headers: formHeaders,
      body: new URLSearchParams({
        transaction,
        csrf,
        client_id: client.client_id,
        decision: 'approve',
      }),
    });
    expect(approved.status).toBe(302);
    const code = new URL(approved.headers.get('location')!).searchParams.get('code')!;
    const badCredentials = await request('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: 'unknown',
        code,
        redirect_uri: 'https://client.example/callback',
        code_verifier: verifier,
        resource: metadata.resource,
      }),
    });
    expect(badCredentials.status).toBe(401);
    const badVerifier = await request('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: client.client_id,
        code,
        redirect_uri: 'https://client.example/callback',
        code_verifier: 'b'.repeat(43),
        resource: metadata.resource,
      }),
    });
    expect(badVerifier.status).toBe(400);
    const tokenResponse = await request('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: client.client_id,
        code,
        redirect_uri: 'https://client.example/callback',
        code_verifier: verifier,
        resource: metadata.resource,
      }),
    });
    expect(tokenResponse.status).toBe(200);
    const token = await tokenResponse.json().then((result) => result.access_token);
    const transport = new StreamableHTTPClientTransport(new URL(metadata.resource), {
      fetch: (url, init) => {
        const incoming = new Request(url, init);
        const headers = new Headers(incoming.headers);
        headers.set('authorization', `Bearer ${token}`);
        return app.fetch(new Request(incoming, { headers }));
      },
    });
    const mcp = new Client({ name: 'test', version: '1' });
    await mcp.connect(transport);
    expect(
      await mcp
        .callTool({ name: 'equipment.lookup', arguments: {} })
        .then((result) => result.structuredContent),
    ).toEqual({ name: 'Camera' });
    const denied = await mcp.callTool({
      name: 'equipment.rename',
      arguments: { name: 'Tripod' },
    });
    expect(denied.isError).toBe(true);
    expect(denied._meta?.['mcp/www_authenticate']).toBeUndefined();
    expect(writes).toBe(0);
    await mcp.close();
    const internalTransport = new StreamableHTTPClientTransport(new URL(metadata.resource), {
      fetch: (url, init) => {
        const incoming = new Request(url, init);
        const headers = new Headers(incoming.headers);
        headers.set('authorization', `Bearer ${token}`);
        return app.fetch(
          new Request('https://equipment.example/app/internal?path=%2Fapp%2Fapi%2Fmcp', {
            method: incoming.method,
            headers,
            body: incoming.body,
            signal: incoming.signal,
            duplex: 'half',
          } as RequestInit),
        );
      },
    });
    const internalMcp = new Client({ name: 'internal-test', version: '1' });
    await internalMcp.connect(internalTransport);
    expect(
      await internalMcp
        .callTool({ name: 'equipment.lookup', arguments: {} })
        .then((result) => result.structuredContent),
    ).toEqual({ name: 'Camera' });
    await internalMcp.close();
    role = 'editor';
    query.set('scope', 'equipment:read equipment:write');
    const editorPage = await request(`/oauth/authorize?${query}`);
    expect(editorPage.status).toBe(200);
    const editorHtml = await editorPage.text();
    const editorTransaction = /name="transaction" value="([^"]+)"/.exec(editorHtml)![1];
    const editorCsrf = /name="csrf" value="([^"]+)"/.exec(editorHtml)![1];
    const editorApproval = await request('/oauth/authorize', {
      method: 'POST',
      headers: formHeaders,
      body: new URLSearchParams({
        transaction: editorTransaction,
        csrf: editorCsrf,
        client_id: client.client_id,
        decision: 'approve',
      }),
    });
    expect(editorApproval.status).toBe(302);
    const editorCode = new URL(editorApproval.headers.get('location')!).searchParams.get('code')!;
    const editorTokenResponse = await request('/oauth/token', {
      method: 'POST',
      headers: formHeaders,
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: client.client_id,
        code: editorCode,
        redirect_uri: 'https://client.example/callback',
        code_verifier: verifier,
        resource: metadata.resource,
      }),
    });
    expect(editorTokenResponse.status).toBe(200);
    const editorToken = await editorTokenResponse.json().then((result) => result.access_token);
    const editorTransport = new StreamableHTTPClientTransport(new URL(metadata.resource), {
      fetch: (url, init) => {
        const incoming = new Request(url, init);
        const headers = new Headers(incoming.headers);
        headers.set('authorization', `Bearer ${editorToken}`);
        return app.fetch(new Request(incoming, { headers }));
      },
    });
    const editor = new Client({ name: 'editor', version: '1' });
    await editor.connect(editorTransport);
    expect(
      await editor
        .callTool({
          name: 'equipment.rename',
          arguments: { name: 'Tripod' },
        })
        .then((result) => result.structuredContent),
    ).toEqual({ name: 'Tripod' });
    expect(
      await editor
        .callTool({ name: 'equipment.lookup', arguments: {} })
        .then((result) => result.structuredContent),
    ).toEqual({ name: 'Tripod' });
    expect(writes).toBe(1);
    await editor.close();
    currentName = 'Camera';
    writes = 0;
    const internalEditorTransport = new StreamableHTTPClientTransport(new URL(metadata.resource), {
      fetch: (url, init) => {
        const incoming = new Request(url, init);
        const headers = new Headers(incoming.headers);
        headers.set('authorization', `Bearer ${editorToken}`);
        return app.fetch(
          new Request('https://equipment.example/app/internal?path=%2Fapp%2Fapi%2Fmcp', {
            method: incoming.method,
            headers,
            body: incoming.body,
            signal: incoming.signal,
            duplex: 'half',
          } as RequestInit),
        );
      },
    });
    const internalEditor = new Client({
      name: 'internal-editor',
      version: '1',
    });
    await internalEditor.connect(internalEditorTransport);
    const renamedInternally = await internalEditor.callTool({
      name: 'equipment.rename',
      arguments: { name: 'Tripod' },
    });
    expect(renamedInternally.structuredContent).toEqual({ name: 'Tripod' });
    const readInternally = await internalEditor.callTool({
      name: 'equipment.lookup',
      arguments: {},
    });
    expect(readInternally.structuredContent).toEqual({ name: 'Tripod' });
    expect(writes).toBe(1);
    await internalEditor.close();
    const management = authorization.configure({
      origin: 'https://equipment.example',
      resourcePath: '/app/api/mcp',
      scopes: ['equipment:read', 'equipment:write'],
    });
    const readerGrants = await management.listConnectedApps({ subject: 'reader', tenant: 'team' });
    expect(readerGrants).toHaveLength(1);
    expect(
      await management.revokeConnectedApp(
        { subject: 'reader', tenant: 'team' },
        readerGrants[0].grantId,
      ),
    ).toBe(true);
    expect(revocations).toBe(1);
    expect(subscriptions).toBeGreaterThan(0);
    expect(
      await request('/oauth/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: client.client_id, token }),
      }).then((result) => result.status),
    ).toBe(200);
  } finally {
    await app.dispose();
    expect(stops).toBe(1);
  }
});

test('serves an external authority through public and internal requests', async () => {
  let name = 'Camera';
  let renames = 0;
  const principal = principalFromApiKey({
    subject: 'user',
    scopes: ['equipment:read', 'equipment:write'],
  });
  const common = {
    mcpExposable: true,
    transports: {
      http: false,
      jsonRpcHttp: true,
      jsonRpcWebSocket: false,
      jsonRpcStdio: false,
    },
    unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
  } as const;
  const lookup = defineOperation({
    ...common,
    name: 'equipment.lookup',
    summary: 'Lookup',
    destructive: false,
    inputSchema: z.object({}),
    outputSchema: z.object({ name: z.string() }),
    access: {
      kind: 'scoped',
      scopes: { kind: 'allOf', scopes: ['equipment:read'] },
    },
    invoke: async () => ({ name }),
  });
  const rename = defineOperation({
    ...common,
    name: 'equipment.rename',
    summary: 'Rename',
    destructive: true,
    inputSchema: z.object({ name: z.string() }),
    outputSchema: z.object({ name: z.string() }),
    access: {
      kind: 'scoped',
      scopes: { kind: 'allOf', scopes: ['equipment:write'] },
    },
    invoke: async ({ input }) => {
      name = input.name;
      renames++;
      return { name };
    },
  });
  const authority = externalOAuth({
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
  const routing = { version: 1, nodes: [], routes: [] };
  const app = await createApplication({
    publicOrigin: 'https://equipment.example',
    generation: {
      directory: '.',
      manifest: {
        version: 1,
        basePath: '/app',
        routing,
        client: { file: '', url: '', stylesheets: [], nodes: {} },
        server: { file: '', nodes: {} },
        routes: {},
        assets: [],
        outputs: [],
      },
    } as never,
    registry: {
      manifest: routing,
      nodes: [],
      Root: {},
      render: () => ({ body: '', head: '' }),
    } as never,
    hooks: {
      handle: async ({ event, resolve }) =>
        event.url.pathname === '/app/internal'
          ? event.fetch(event.url.searchParams.get('path')!, {
              method: event.request.method,
              headers: event.request.headers,
              body: event.request.body,
              duplex: 'half',
            } as RequestInit)
          : resolve(),
    },
    mounts: mountCatalog({
      basePath: '/api',
      publicOrigin: 'https://equipment.example',
      operations: [lookup, rename],
      host: {},
      authenticateApi: async () => ({ method: 'api-key', principal }),
      mcp: {
        serverInfo: { name: 'equipment', version: '1' },
        authorization: authority,
      },
    }),
  });
  const request = (path: string, init?: RequestInit) =>
    app.fetch(new Request(`https://equipment.example${path}`, init));
  try {
    const resource = '/.well-known/oauth-protected-resource/app/api/mcp';
    const metadata = await request(resource).then((result) => result.json());
    expect(metadata.authorization_servers).toEqual(['https://login.example']);
    expect(metadata.scopes_supported.toSorted()).toEqual(['equipment:read', 'equipment:write']);
    expect(
      await request(`/app/internal?path=${encodeURIComponent(resource)}`).then((result) =>
        result.json(),
      ),
    ).toEqual(metadata);
    expect(await request('/oauth/authorize').then((result) => result.status)).toBe(404);
    for (const internal of [false, true]) {
      name = 'Camera';
      renames = 0;
      const connect = async (token: string) => {
        const transport = new StreamableHTTPClientTransport(
          new URL('https://equipment.example/app/api/mcp'),
          {
            fetch: (url, init) => {
              const incoming = new Request(url, init);
              const headers = new Headers(incoming.headers);
              headers.set('authorization', `Bearer ${token}`);
              const target = internal
                ? 'https://equipment.example/app/internal?path=%2Fapp%2Fapi%2Fmcp'
                : incoming.url;
              return app.fetch(
                new Request(target, {
                  method: incoming.method,
                  headers,
                  body: incoming.body,
                  signal: incoming.signal,
                  duplex: 'half',
                } as RequestInit),
              );
            },
          },
        );
        const client = new Client({ name: 'test', version: '1' });
        await client.connect(transport);
        return client;
      };
      const reader = await connect('reader');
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
      expect(renames).toBe(0);
      await reader.close();
      const editor = await connect('editor');
      expect(
        await editor
          .callTool({
            name: 'equipment.rename',
            arguments: { name: 'Tripod' },
          })
          .then((result) => result.structuredContent),
      ).toEqual({ name: 'Tripod' });
      expect(
        await editor
          .callTool({ name: 'equipment.lookup', arguments: {} })
          .then((result) => result.structuredContent),
      ).toEqual({ name: 'Tripod' });
      expect(renames).toBe(1);
      await editor.close();
    }
  } finally {
    await app.dispose();
  }
});

const rootModePrincipal = principalFromApiKey({
  subject: 'user',
  scopes: ['equipment:read'],
});
const rootModeLookup = defineOperation({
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
const rootModeApplication = async (
  mcpPath: string | undefined,
  authorization: Parameters<typeof mountCatalog>[0]['mcp']['authorization'] = externalOAuth({
    issuer: 'https://login.example',
    verifyAccessToken: async (token: string) => ({
      issuer: 'https://login.example',
      audience:
        token === 'default'
          ? 'https://equipment.example/app/api/mcp'
          : 'https://equipment.example/mcp',
      expiresAt: Date.now() + 60000,
      subject: 'user',
      scopes: ['equipment:read'],
    }),
    resolvePrincipal: async () => ({
      principal: rootModePrincipal,
      delegableScopes: ['equipment:read'],
    }),
  }),
) => {
  const routing = { version: 1, nodes: [], routes: [] };
  return createApplication({
    publicOrigin: 'https://equipment.example',
    generation: {
      directory: '.',
      manifest: {
        version: 1,
        basePath: '/app',
        routing,
        client: { file: '', url: '', stylesheets: [], nodes: {} },
        server: { file: '', nodes: {} },
        routes: {},
        assets: [],
        outputs: [],
      },
    } as never,
    registry: {
      manifest: routing,
      nodes: [],
      Root: {},
      render: () => ({ body: '', head: '' }),
    } as never,
    mounts: mountCatalog({
      basePath: '/api',
      publicOrigin: 'https://equipment.example',
      operations: [rootModeLookup],
      host: {},
      authenticateApi: async () => ({ method: 'api-key', principal: rootModePrincipal }),
      mcp: {
        serverInfo: { name: 'equipment', version: '1' },
        authorization,
        ...(mcpPath === undefined ? {} : { path: mcpPath }),
      },
    }),
  });
};

test('connects a Streamable HTTP client to the root MCP path with a matching audience', async () => {
  const app = await rootModeApplication('/mcp');
  try {
    const transport = new StreamableHTTPClientTransport(new URL('https://equipment.example/mcp'), {
      fetch: (url, init) => {
        const incoming = new Request(url, init);
        const headers = new Headers(incoming.headers);
        headers.set('authorization', 'Bearer root');
        return app.fetch(
          new Request(incoming.url, {
            method: incoming.method,
            headers,
            body: incoming.body,
            signal: incoming.signal,
            duplex: 'half',
          } as RequestInit),
        );
      },
    });
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(transport);
    const listing = await client.listTools();
    expect(listing.tools.map((tool) => tool.name)).toEqual(['equipment.lookup']);
    expect(
      await client
        .callTool({ name: 'equipment.lookup', arguments: {} })
        .then((result) => result.structuredContent),
    ).toEqual({ name: 'Camera' });
    await client.close();
  } finally {
    await app.dispose();
  }
});

test('challenges an unauthenticated root MCP request with the root metadata', async () => {
  const app = await rootModeApplication('/mcp');
  try {
    const response = await app.fetch(
      new Request('https://equipment.example/mcp', { method: 'POST' }),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain(
      'resource_metadata="https://equipment.example/.well-known/oauth-protected-resource/mcp"',
    );
  } finally {
    await app.dispose();
  }
});

test('refuses a grant for the default audience at the root MCP path', async () => {
  const app = await rootModeApplication('/mcp');
  try {
    const response = await app.fetch(
      new Request('https://equipment.example/mcp', {
        method: 'POST',
        headers: {
          authorization: 'Bearer default',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
    );
    expect(response.status).toBe(401);
  } finally {
    await app.dispose();
  }
});

test('keeps the JSON-RPC route working when MCP is served at the root', async () => {
  const app = await rootModeApplication('/mcp');
  try {
    const response = await app.fetch(
      new Request('https://equipment.example/app/api/jsonrpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'equipment.lookup', params: {} }),
      }),
    );
    expect(await response.json().then((result) => result.result)).toEqual({ name: 'Camera' });
  } finally {
    await app.dispose();
  }
});

test('keeps a catalog route that shares the root MCP path working under the mount', async () => {
  // A prefix-stripped `/app/api/jsonrpc` reaches the mount as `/jsonrpc` with `root: false`, so a
  // root path of `/jsonrpc` must not shadow the catalog's own JSON-RPC route.
  const app = await rootModeApplication('/jsonrpc');
  try {
    const response = await app.fetch(
      new Request('https://equipment.example/app/api/jsonrpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'equipment.lookup', params: {} }),
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json().then((result) => result.result)).toEqual({ name: 'Camera' });
    const resource = await app.fetch(
      new Request('https://equipment.example/jsonrpc', { method: 'POST' }),
    );
    expect(resource.status).toBe(401);
  } finally {
    await app.dispose();
  }
});

test('serves the default MCP resource through createApplication when no path is given', async () => {
  const app = await rootModeApplication(undefined);
  try {
    const metadata = await app
      .fetch(
        new Request('https://equipment.example/.well-known/oauth-protected-resource/app/api/mcp'),
      )
      .then((result) => result.json());
    expect(metadata.resource).toBe('https://equipment.example/app/api/mcp');
    const response = await app.fetch(
      new Request('https://equipment.example/app/api/mcp', { method: 'POST' }),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain(
      'resource_metadata="https://equipment.example/.well-known/oauth-protected-resource/app/api/mcp"',
    );
  } finally {
    await app.dispose();
  }
});

test('answers 404 at the default MCP path in root mode', async () => {
  const app = await rootModeApplication('/mcp');
  try {
    for (const method of ['POST', 'GET'])
      expect(
        await app
          .fetch(
            new Request('https://equipment.example/app/api/mcp', {
              method,
              headers: { authorization: 'Bearer default' },
            }),
          )
          .then((result) => result.status),
      ).toBe(404);
    expect(
      await app
        .fetch(
          new Request('https://equipment.example/.well-known/oauth-protected-resource/app/api/mcp'),
        )
        .then((result) => result.status),
    ).toBe(404);
  } finally {
    await app.dispose();
  }
});

test.each(['/_remote', '/_assets'])(
  'refuses the protected MCP path %s at start-up',
  async (path) => {
    expect(String(await rejectionOf(rootModeApplication(`/app${path}`)))).toContain(
      'Protected mount path',
    );
  },
);

test('refuses an MCP path that overlaps the hosted issuer at start-up', async () => {
  const failure = await rejectionOf(
    rootModeApplication('/oauth/register', {
      issuer: 'https://equipment.example',
      verifyAccessToken: async () => null,
      resolvePrincipal: async () => null,
      handle: async () => new Response(),
    }),
  );
  expect(String(failure)).toContain('Overlapping mount');
});

test('declares an application-enforced scope and checks it through the captured verifier', async () => {
  using storage = new MemoryStorage();
  let invocations = 0;
  const principal = principalFromApiKey({
    subject: 'user',
    scopes: ['equipment:read', 'events:receive'],
  });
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
    invoke: async () => {
      invocations++;
      return { name: 'Camera' };
    },
  });
  const authorization = hostedOAuth({
    stores: new OAuthStore(storage),
    defaultScopes: ['equipment:read'],
    scopeDescriptions: { 'equipment:read': 'Read equipment' },
    identity: {
      session: async () => ({
        subject: 'user',
        tenant: 'team',
        binding: 'session',
        stillSignedIn: async () => true,
      }),
      signIn: async () => new Response(null, { status: 401 }),
      principalForGrant: async () => ({
        principal,
        delegableScopes: ['equipment:read', 'events:receive'],
      }),
    },
  });
  const routing = {
    version: 1,
    nodes: [
      { id: '/', directory: '', parentId: null, params: [], page: { component: 'page.svelte' } },
    ],
    routes: [
      {
        id: '/',
        pattern: '^/$',
        params: [],
        node: 0,
        leaf: 0,
        ancestors: [0],
        layouts: [],
        errors: [null],
      },
    ],
  };
  const catalog = mountCatalog({
    basePath: '/api',
    publicOrigin: 'https://equipment.example',
    operations: [read],
    host: {},
    authenticateApi: async () => new Response(null, { status: 401 }),
    mcp: {
      serverInfo: { name: 'equipment', version: '1' },
      authorization,
      additionalScopes: { 'events:receive': 'Receive events' },
    },
  })['/api'];
  let verifyAccessToken: ReturnType<typeof catalog.start>['verifyAccessToken'] | undefined;
  const app = await createApplication({
    publicOrigin: 'https://equipment.example',
    generation: {
      directory: '.',
      manifest: {
        version: 1,
        basePath: '/app',
        routing,
        client: { file: '', url: '', stylesheets: [], nodes: {} },
        server: { file: '', nodes: {} },
        routes: {},
        assets: [],
        outputs: [],
      },
    } as never,
    registry: {
      manifest: routing,
      nodes: [{ page: async () => ({ default: {} }) }],
      Root: {},
      render: () => ({ body: 'equipment page', head: '' }),
    } as never,
    mounts: {
      '/api': {
        rootPaths: catalog.rootPaths,
        start(mount) {
          const service = catalog.start(mount);
          verifyAccessToken = service.verifyAccessToken;
          return service;
        },
      },
    },
  });
  const request = (path: string, init?: RequestInit) =>
    app.fetch(new Request(`https://equipment.example${path}`, init));
  try {
    const metadata = await request('/.well-known/oauth-protected-resource/app/api/mcp').then(
      (result) => result.json(),
    );
    expect(metadata.scopes_supported).toEqual(['equipment:read', 'events:receive']);
    const server = await request('/.well-known/oauth-authorization-server').then((result) =>
      result.json(),
    );
    expect(server.scopes_supported).toEqual(['equipment:read', 'events:receive']);
    const client = await request('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Test client',
        redirect_uris: ['https://client.example/callback'],
        token_endpoint_auth_method: 'none',
      }),
    }).then((result) => result.json());
    const verifier = 'a'.repeat(43);
    const query = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: 'https://client.example/callback',
      response_type: 'code',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      resource: metadata.resource,
      scope: 'events:receive',
    });
    const html = await request(`/oauth/authorize?${query}`).then((result) => result.text());
    expect(html).toContain('Receive events');
    const approved = await request('/oauth/authorize', {
      method: 'POST',
      headers: {
        origin: 'https://equipment.example',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        transaction: /name="transaction" value="([^"]+)"/.exec(html)![1],
        csrf: /name="csrf" value="([^"]+)"/.exec(html)![1],
        client_id: client.client_id,
        decision: 'approve',
      }),
    });
    const issued = await request('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: client.client_id,
        code: new URL(approved.headers.get('location')!).searchParams.get('code')!,
        redirect_uri: 'https://client.example/callback',
        code_verifier: verifier,
        resource: metadata.resource,
      }),
    }).then((result) => result.json());
    expect(issued.scope).toBe('events:receive');
    const call = await request('/app/api/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${issued.access_token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'equipment.lookup', arguments: {} },
      }),
    });
    const refusal = await call.text();
    expect(refusal).toContain('"isError":true');
    expect(refusal).toContain('insufficient_scope');
    expect(invocations).toBe(0);
    const verified = await verifyAccessToken!(issued.access_token);
    expect(verified?.scopes).toEqual(['events:receive']);
  } finally {
    await app.dispose();
  }
});

test('signs a command-line client in with the device grant', async () => {
  using storage = new MemoryStorage();
  const principal = principalFromApiKey({ subject: 'user', scopes: ['events:receive'] });
  const deviceGrant = 'urn:ietf:params:oauth:grant-type:device_code';
  const authorization = hostedOAuth({
    stores: new OAuthStore(storage),
    defaultScopes: ['events:receive'],
    scopeDescriptions: {},
    deviceAuthorization: {
      verificationUri: 'https://equipment.example/app/device',
      permittedScopes: ['events:receive'],
    },
    identity: {
      session: async () => ({
        subject: 'user',
        tenant: 'team',
        binding: 'session',
        stillSignedIn: async () => true,
      }),
      signIn: async () => new Response(null, { status: 401 }),
      principalForGrant: async () => ({ principal, delegableScopes: ['events:receive'] }),
    },
  });
  const routing = {
    version: 1,
    nodes: [
      { id: '/', directory: '', parentId: null, params: [], page: { component: 'page.svelte' } },
    ],
    routes: [
      {
        id: '/',
        pattern: '^/$',
        params: [],
        node: 0,
        leaf: 0,
        ancestors: [0],
        layouts: [],
        errors: [null],
      },
    ],
  };
  const catalog = mountCatalog({
    basePath: '/api',
    publicOrigin: 'https://equipment.example',
    operations: [],
    host: {},
    authenticateApi: async () => new Response(null, { status: 401 }),
    mcp: {
      serverInfo: { name: 'equipment', version: '1' },
      authorization,
      additionalScopes: { 'events:receive': 'Receive events' },
    },
  })['/api'];
  let captured: ReturnType<typeof catalog.start> | undefined;
  const app = await createApplication({
    publicOrigin: 'https://equipment.example',
    generation: {
      directory: '.',
      manifest: {
        version: 1,
        basePath: '/app',
        routing,
        client: { file: '', url: '', stylesheets: [], nodes: {} },
        server: { file: '', nodes: {} },
        routes: {},
        assets: [],
        outputs: [],
      },
    } as never,
    registry: {
      manifest: routing,
      nodes: [{ page: async () => ({ default: {} }) }],
      Root: {},
      render: () => ({ body: 'equipment page', head: '' }),
    } as never,
    mounts: {
      '/api': {
        rootPaths: catalog.rootPaths,
        start(mount) {
          captured = catalog.start(mount);
          return captured;
        },
      },
    },
  });
  const request = (path: string, init?: RequestInit) =>
    app.fetch(new Request(`https://equipment.example${path}`, init));
  // A command-line client sends no `Origin` header.
  const form = (path: string, fields: Record<string, string>) =>
    request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields),
    });
  try {
    const registration = await request('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Channel shim',
        grant_types: [deviceGrant, 'refresh_token'],
        token_endpoint_auth_method: 'none',
      }),
    });
    expect(registration.status).toBe(201);
    const client = await registration.json();
    const issued = await form('/oauth/device_authorization', { client_id: client.client_id });
    expect(issued.status).toBe(200);
    const code = await issued.json();
    expect(
      await captured!.approveDeviceCode!(code.user_code, {
        subject: 'user',
        tenant: 'team',
        stillSignedIn: async () => true,
      }),
    ).toBe('approved');
    const token = await form('/oauth/token', {
      grant_type: deviceGrant,
      client_id: client.client_id,
      device_code: code.device_code,
    });
    expect(token.status).toBe(200);
    const credentials = await token.json();
    expect(credentials.scope).toBe('events:receive');
    const verified = await captured!.verifyAccessToken(credentials.access_token);
    expect(verified?.scopes).toEqual(['events:receive']);
  } finally {
    await app.dispose();
  }
});

test('lets a client with no cookie post to the catalog and refuses another site', async () => {
  const app = await rootModeApplication('/mcp');
  const post = (headers: Record<string, string>) =>
    app.fetch(
      new Request('https://equipment.example/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
        body: 'grant_type=authorization_code',
      }),
    );
  try {
    const refusedHeaders: Record<string, string>[] = [
      { origin: 'https://other.example' },
      { origin: 'null' },
      { cookie: 'session=1' },
      { 'sec-fetch-site': 'cross-site', origin: 'https://equipment.example' },
    ];
    for (const headers of refusedHeaders) {
      const refused = await post(headers);
      expect(refused.status).toBe(403);
    }
    // Admitted, and then challenged by the resource for its missing token.
    const reached = await post({});
    expect(reached.status).toBe(401);
  } finally {
    await app.dispose();
  }
});
