import { defineOperation, principalFromApiKey } from '@lostgradient/backchannel';
import { openBungalow } from '@lostgradient/bungalow';
import { BUREAU_SCOPES, type WorkspaceMembership } from '@lostgradient/bureau';
import { createAgent } from '@lostgradient/operative';
import * as weft from '@lostgradient/weft';
import { AUTHORIZATION_SCOPES, MCP_LEGACY_PROTOCOL_VERSION } from '@lostgradient/weft';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { startOAuthMcpServer } from './tool-source-servers.test-support.ts';

import type { ApiPrincipal } from './api-routes.ts';
import { composeOperationNames } from './composed-json-rpc.ts';

import { startHost, type Host, type HostOptions } from './host.ts';
import {
  actorsFile,
  closeHostedFixtures,
  fixtureHome,
  hostedAuthentication,
  hostedMembers,
  hostedVariables,
} from './hosted-access.test-support.ts';
import type { SharedBrowserSignInOptions } from './shared-browser-sign-in.ts';
import { provisionA2aKey } from './workspace-home.test-support.ts';

const sharedSignIn: SharedBrowserSignInOptions = {
  origin: 'https://settings.example',
  provider: new Promise<never>(() => {}),
  resolveAccount: async () => null,
  scopes: async () => [],
  oauth: {
    resourcePath: '/bureau/mcp',
    scopes: ['reviews:read'],
    startingScopes: ['reviews:read'],
    scopeDescriptions: { 'reviews:read': 'Read reviews' },
    delegableScopes: async () => [],
    operationScopes: {},
  },
};

const hosts: Host[] = [];
const homes: string[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function authenticatedHost(
  enableA2a?: boolean,
  pendingGeneration?: { started: () => void; promise: Promise<void> },
  apiPrincipal?: () => ApiPrincipal,
) {
  const home = await mkdtemp(join(tmpdir(), 'interborough-workspace-transports-'));
  homes.push(home);
  const bungalow = await openBungalow({
    name: 'interborough',
    environment: { INTERBOROUGH_HOME: home },
  });
  const workspaceId = bungalow.workspaceId;
  await bungalow.close();
  const a2aKey = enableA2a ? await provisionA2aKey(home) : undefined;
  const members = new Map<string, WorkspaceMembership>(
    ['member', 'administrator', 'owner', 'peer', 'grantee', 'foreign'].map((actorId) => [
      actorId,
      {
        version: 1,
        workspaceId: actorId === 'foreign' ? 'another-workspace' : workspaceId,
        actorId,
        actorKind: 'user',
        owner: `owner-${actorId}`,
        membershipRevision: 'membership-1',
        capabilities:
          actorId === 'administrator' ? ['workspace:use', 'workspace:manage'] : ['workspace:use'],
      },
    ]),
  );
  const host = await startHost({
    environment: { INTERBOROUGH_HOME: home },
    workspaceId,
    port: 0,
    plugins: [],
    ...(apiPrincipal === undefined ? {} : { apiPrincipal }),
    extraAgents: {
      agents: {
        fixture: createAgent({
          name: 'fixture',
          generate: async () => ({ content: 'PRIVATE-HOST-TRANSPORT-SENTINEL', toolCalls: [] }),
        }),
        waiting: createAgent({
          name: 'waiting',
          generate: async () => {
            pendingGeneration?.started();
            await pendingGeneration?.promise;
            return { content: 'PRIVATE-HOST-TRANSPORT-SENTINEL', toolCalls: [] };
          },
        }),
      },
    },
    workspaceAuthentication: {
      authentication: {
        resolveApiKeyPrincipal: async (key: string) =>
          members.has(key) || key === 'removed'
            ? principalFromApiKey({
                subject: key,
                scopes: [...AUTHORIZATION_SCOPES, ...BUREAU_SCOPES],
              })
            : null,
      },
      memorySharingAvailable: async (member) =>
        [...members.values()].some(
          (candidate) =>
            candidate.workspaceId === member.workspaceId &&
            candidate.owner !== member.owner &&
            candidate.actorKind === 'user',
        ),
      workspace: {
        workspaceId,
        resolveMembership: async ({ subject }: { subject: string | undefined }) =>
          members.get(subject ?? '') ?? null,
        resolveOwnerMembership: async (owner: string) =>
          [...members.values()].find((member) => member.owner === owner) ?? null,
      },
    },
  });
  hosts.push(host);
  return { host, a2aKey, members, workspaceId };
}

function request(host: Host, path: string, actor: string, init: RequestInit = {}) {
  return fetch(new URL(path, host.url), {
    ...init,
    headers: { ...Object.fromEntries(new Headers(init.headers)), 'x-api-key': actor },
  });
}

describe('hosted mode refuses to listen (COR-2273)', () => {
  afterEach(closeHostedFixtures);

  /** A free loopback port: bound and released, so a listener that started on it would hold it. */
  async function freePort(): Promise<number> {
    const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
    const { port } = probe;
    await probe.stop(true);
    if (port === undefined) throw new Error('The probe listener has no port.');
    return port;
  }

  /** Start a host that must not start, and prove that nothing was bound. */
  async function refusal(options: HostOptions, port: number): Promise<string> {
    const serve = spyOn(Bun, 'serve');
    let message = '';
    try {
      hosts.push(await startHost({ ...options, port }));
    } catch (error) {
      message = (error as Error).message;
    } finally {
      expect(serve).not.toHaveBeenCalled();
      serve.mockRestore();
    }
    const listener = Bun.serve({ hostname: '127.0.0.1', port, fetch: () => new Response() });
    await listener.stop(true);
    return message;
  }

  const unset = (variable: string) => (variables: Record<string, string>) => {
    delete variables[variable];
  };
  const set =
    (variable: string, value: string) =>
    (variables: Record<string, string>): void => {
      variables[variable] = value;
    };

  test.each([
    ['no public origin', unset('INTERBOROUGH_HOSTED_ORIGIN'), 'INTERBOROUGH_HOSTED_ORIGIN'],
    [
      'a plain HTTP origin',
      set('INTERBOROUGH_HOSTED_ORIGIN', 'http://agents.example.com'),
      'https',
    ],
    [
      'an origin with a path',
      set('INTERBOROUGH_HOSTED_ORIGIN', 'https://agents.example.com/app'),
      'https',
    ],
    ['no team domain', unset('INTERBOROUGH_ACCESS_TEAM_DOMAIN'), 'TEAM_DOMAIN'],
    ['a team domain that is a URL', set('INTERBOROUGH_ACCESS_TEAM_DOMAIN', 'https://x'), 'team'],
    ['no audience', unset('INTERBOROUGH_ACCESS_AUDIENCE'), 'INTERBOROUGH_ACCESS_AUDIENCE'],
    ['an audience with a space', set('INTERBOROUGH_ACCESS_AUDIENCE', 'two tags'), 'whitespace'],
    ['no actors file', unset('INTERBOROUGH_ACCESS_ACTORS'), 'INTERBOROUGH_ACCESS_ACTORS'],
    ['an actors file that is missing', set('INTERBOROUGH_ACCESS_ACTORS', '/missing'), 'read'],
    ['a mistyped switch', set('INTERBOROUGH_HOSTED', 'true'), 'INTERBOROUGH_HOSTED'],
    [
      'an A2A public origin as well',
      set('INTERBOROUGH_PUBLIC_ORIGIN', 'https://a2a.example.com'),
      'one origin',
    ],
  ])('with %s, before opening the home', async (_name, change, expected) => {
    const directory = await mkdtemp(join(tmpdir(), 'interborough-hosted-refused-'));
    homes.push(directory);
    const home = join(directory, 'home');
    const variables = hostedVariables(await actorsFile());
    change(variables);
    const message = await refusal(
      {
        environment: { INTERBOROUGH_HOME: home, ...variables },
        plugins: [],
        workspaceAuthentication: hostedAuthentication('unopened', new Map()),
      },
      await freePort(),
    );
    expect(message).toContain(expected);
    expect(existsSync(home)).toBe(false);
  });

  const configured = hostedAuthentication('unopened', new Map());
  test.each<[string, Partial<HostOptions>, string]>([
    ['no workspace directory', {}, 'workspace directory'],
    [
      'no scopes',
      { workspaceAuthentication: { workspace: configured.workspace } },
      'workspace directory and scopes',
    ],
    [
      'API keys as well',
      {
        workspaceAuthentication: {
          ...configured,
          authentication: { resolveApiKeyPrincipal: async () => null },
        },
      },
      'no other authentication',
    ],
    [
      'shared browser sign-in as well',
      { workspaceAuthentication: configured, sharedBrowserSignIn: sharedSignIn },
      'shared browser sign-in',
    ],
  ])('with %s, before opening the home', async (_name, options, expected) => {
    const directory = await mkdtemp(join(tmpdir(), 'interborough-hosted-refused-'));
    homes.push(directory);
    const home = join(directory, 'home');
    const message = await refusal(
      {
        environment: { INTERBOROUGH_HOME: home, ...hostedVariables(await actorsFile()) },
        plugins: [],
        ...options,
      },
      await freePort(),
    );
    expect(message).toContain(expected);
    expect(existsSync(home)).toBe(false);
  });

  test.each([
    ['unknown to the directory', undefined],
    ['of another workspace', { workspaceId: 'another-workspace' }],
    ['a service', { actorKind: 'service' as const }],
    ['answered for by another member', { actorId: 'administrator' }],
  ])('when the actors file names an actor that is %s', async (_name, change) => {
    const { home, workspaceId } = await fixtureHome();
    const members = hostedMembers(workspaceId);
    if (change === undefined) members.delete('member');
    else members.set('member', { ...members.get('member')!, ...change });
    const message = await refusal(
      {
        environment: { INTERBOROUGH_HOME: home, ...hostedVariables(await actorsFile()) },
        workspaceId,
        plugins: [],
        workspaceAuthentication: hostedAuthentication(workspaceId, members),
      },
      await freePort(),
    );
    expect(message).toContain('does not know');
    expect(message).not.toContain('subject-of');
  });

  test('and listens with everything in place, a revoked actor included', async () => {
    const { home, workspaceId } = await fixtureHome();
    const members = hostedMembers(workspaceId);
    members.set('member', { ...members.get('member')!, capabilities: [] });
    const host = await startHost({
      environment: { INTERBOROUGH_HOME: home, ...hostedVariables(await actorsFile()) },
      workspaceId,
      port: 0,
      plugins: [],
      workspaceAuthentication: hostedAuthentication(workspaceId, members),
    });
    // Closed here: this group's cleanup removes the home before the file's own closes its hosts.
    try {
      expect(host.url.hostname).toBe('127.0.0.1');
      const answered = await fetch(host.url);
      expect(answered.status).toBe(403);
    } finally {
      await host.close();
    }
  });
});

describe('injected workspace transport authority', () => {
  test('projects memory-sharing availability without exposing a recipient', async () => {
    const { host, members, workspaceId } = await authenticatedHost();
    const first = await request(host, '/api/v1/principal', 'member');
    expect(first.status).toBe(200);
    const firstPrincipal = await first.json();
    expect(firstPrincipal.workspace).toMatchObject({ memorySharing: true });

    for (const [subject, member] of members) {
      if (subject !== 'member' && member.workspaceId === workspaceId) members.delete(subject);
    }
    const singleton = await request(host, '/api/v1/principal', 'member');
    expect(singleton.status).toBe(200);
    const singletonPrincipal = await singleton.json();
    expect(singletonPrincipal.workspace).toMatchObject({ memorySharing: false });
  });

  test('stops a live stream when its credential is remapped before a private result', async () => {
    const release = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const { host, members, workspaceId } = await authenticatedHost(undefined, {
      started: started.resolve,
      promise: release.promise,
    });
    const run = await host.bureau.tasks.start('waiting', 'ordinary input', {
      principal: 'owner-member',
    });
    try {
      await started.promise;
      const expected = encodeURIComponent(JSON.stringify([workspaceId, 'member']));
      const response = await request(
        host,
        `/bureau/ag-ui/runs/${encodeURIComponent(run.id)}`,
        'member',
        {
          headers: { accept: 'text/event-stream', 'x-interborough-expected-identity': expected },
        },
      );
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      await reader.read();
      members.set('member', { ...members.get('member')!, actorId: 'peer', owner: 'owner-peer' });
      release.resolve();
      let after = '';
      const decoder = new TextDecoder();
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        after += decoder.decode(part.value, { stream: true });
      }
      expect(after).not.toContain('PRIVATE-HOST-TRANSPORT-SENTINEL');
      const controlRelease = Promise.withResolvers<void>();
      const controlStarted = Promise.withResolvers<void>();
      const controlFixture = await authenticatedHost(undefined, {
        started: controlStarted.resolve,
        promise: controlRelease.promise,
      });
      const control = await controlFixture.host.bureau.tasks.start('waiting', 'ordinary input', {
        principal: 'owner-member',
      });
      try {
        await controlStarted.promise;
        const controlResponse = await request(
          controlFixture.host,
          `/bureau/ag-ui/runs/${encodeURIComponent(control.id)}`,
          'member',
          {
            headers: {
              accept: 'text/event-stream',
              'x-interborough-expected-identity': encodeURIComponent(
                JSON.stringify([controlFixture.workspaceId, 'member']),
              ),
            },
          },
        );
        controlRelease.resolve();
        expect(await controlResponse.text()).toContain('PRIVATE-HOST-TRANSPORT-SENTINEL');
        await control.result();
      } finally {
        controlRelease.resolve();
        await control.result().catch(() => {});
      }
    } finally {
      release.resolve();
      await run.result().catch(() => {});
    }
  });

  test('rejects a stale browser identity across host, engine, and Bureau transports', async () => {
    const { host, members, workspaceId } = await authenticatedHost();
    const expected = encodeURIComponent(JSON.stringify([workspaceId, 'member']));
    const headers = { 'x-interborough-expected-identity': expected };
    const initial = await request(host, '/api/v1/principal', 'member', { headers });
    expect(initial.status).toBe(200);
    members.set('member', { ...members.get('member')!, actorId: 'peer', owner: 'owner-peer' });
    for (const path of [
      '/api/v1/principal',
      '/api/v1/workflows',
      '/host/panels',
      '/bureau/jsonrpc',
    ]) {
      const response = await request(
        host,
        path,
        'member',
        path === '/bureau/jsonrpc'
          ? {
              method: 'POST',
              headers: { ...headers, 'content-type': 'application/json' },
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'weft.system.principal',
                params: {},
              }),
            }
          : { headers },
      );
      expect(response.status, path).toBe(409);
      expect(response.headers.get('x-interborough-identity-mismatch'), path).toBe('1');
    }
  });

  test('refuses to compose a Bureau operation and a Weft operation with the same name', () => {
    expect(() =>
      composeOperationNames(['weft.storage.capabilities', 'shared.name'], ['shared.name']),
    ).toThrow('shared.name');
    expect(() =>
      composeOperationNames(['weft.storage.capabilities'], ['weft.storage.capabilities']),
    ).toThrow('weft.storage.capabilities');
    // Bureau's registration of Weft's own principal operation is not a second definition.
    expect([
      ...composeOperationNames(['weft.system.principal'], ['weft.system.principal']),
    ]).toEqual([]);
    expect([
      ...composeOperationNames(['weft.storage.capabilities'], ['bureau.agents.list']),
    ]).toEqual(['bureau.agents.list']);
  });

  test('refuses host startup when a hidden Weft operation shares a Bureau name', async () => {
    const hiddenOperation = defineOperation({
      name: 'bureau.agents.list',
      summary: 'Hidden operation for the catalog collision test',
      access: { kind: 'authenticated' },
      discoverable: false,
      mcpExposable: false,
      destructive: false,
      inputSchema: z.object({}),
      outputSchema: z.null(),
      transports: { http: false, jsonRpcHttp: true, jsonRpcWebSocket: false, jsonRpcStdio: false },
      unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
      invoke: async () => null,
    });
    const serve = weft.serve;
    const server = spyOn(weft, 'serve').mockImplementation((options) =>
      serve({ ...options, operations: [...(options.operations ?? []), hiddenOperation] }),
    );
    try {
      const failure = await authenticatedHost().then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(server).toHaveBeenCalledTimes(1);
      expect(String(failure)).toContain(
        'duplicate operation name in the composed JSON-RPC catalog: bureau.agents.list',
      );
    } finally {
      server.mockRestore();
    }
  });

  test('answers a Bureau call on /jsonrpc as /bureau/jsonrpc does, result and fault', async () => {
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'bureau.agents.list',
      params: {},
    });
    const send = async (host: Host, path: string, actor = 'member', headers = {}) => {
      const response = await request(host, path, actor, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body,
      });
      const text = await response.text();
      return {
        status: response.status,
        mismatch: response.headers.get('x-interborough-identity-mismatch'),
        body: text.startsWith('{') ? JSON.parse(text) : text,
      };
    };
    const allowed = await authenticatedHost();
    const direct = await send(allowed.host, '/bureau/jsonrpc');
    const composed = await send(allowed.host, '/jsonrpc');
    expect(direct.body).toHaveProperty('result');
    expect(composed).toEqual(direct);

    // A credential that is not a member sees the same agents, and the same refusals, at both.
    const service = await authenticatedHost(true);
    const { a2aKey } = service;
    if (!a2aKey) throw new Error('Managed A2A key unavailable');
    expect(await send(service.host, '/jsonrpc', a2aKey)).toEqual(
      await send(service.host, '/bureau/jsonrpc', a2aKey),
    );

    // A browser identity that changed is refused at both, with the same status.
    const stale = encodeURIComponent(JSON.stringify([allowed.workspaceId, 'member']));
    allowed.members.set('member', {
      ...allowed.members.get('member')!,
      actorId: 'peer',
      owner: 'owner-peer',
    });
    const staleHeaders = { 'x-interborough-expected-identity': stale };
    const staleDirect = await send(allowed.host, '/bureau/jsonrpc', 'member', staleHeaders);
    expect(staleDirect.status).toBe(409);
    expect(await send(allowed.host, '/jsonrpc', 'member', staleHeaders)).toEqual(staleDirect);

    const scopes = new Set<string>(['runs:read']);
    const refused = await authenticatedHost(undefined, undefined, () => ({
      subject: 'member',
      scopes: scopes as ApiPrincipal['scopes'],
    }));
    const refusedDirect = await send(refused.host, '/bureau/jsonrpc');
    const refusedComposed = await send(refused.host, '/jsonrpc');
    expect(refusedDirect.body).toMatchObject({ error: { data: { scope: 'agents:read' } } });
    expect(refusedComposed).toEqual(refusedDirect);
  });

  test('the retired integrations endpoint returns 404', async () => {
    const { host } = await authenticatedHost();
    const response = await request(host, '/host/integrations', 'member');
    expect(response.status).toBe(404);
  });

  test('OAuth callback authority stays with the initiating administrator', async () => {
    const { host, members } = await authenticatedHost();
    const oauth = await startOAuthMcpServer();
    try {
      await host.toolSources.connect({
        id: 'calendar',
        principal: 'anonymous:local',
        source: {
          id: 'calendar',
          kind: 'mcp',
          transport: { type: 'http', url: `${oauth.origin}/`, authentication: { type: 'oauth' } },
        },
      });
      const snapshotResponse = await request(host, '/host/tool-sources', 'administrator');
      const snapshot = (await snapshotResponse.json()) as { configurationRevision: string | null };
      const input = {
        operationId: 'one-sign-in',
        expectedRevision: snapshot.configurationRevision,
      };
      const start = await request(host, '/host/tool-sources/calendar/authorize', 'administrator', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
      expect(start.status).toBe(200);
      const answer = (await start.json()) as { authorizationUrl: string };
      const redirect = await fetch(answer.authorizationUrl, { redirect: 'manual' });
      const callback = redirect.headers.get('location');
      if (callback === null) throw new Error('Expected an OAuth callback');
      const initiating = members.get('administrator');
      if (initiating === undefined) throw new Error('Missing fixture administrator');
      const badState = new URL(callback);
      badState.searchParams.set('state', 'wrong-state');
      const invalidCallback = await fetch(badState);
      expect(invalidCallback.status).toBe(400);
      expect(oauth.issuedAccessTokens).toHaveLength(0);
      members.delete('administrator');
      const removedCallback = await fetch(callback);
      expect(removedCallback.status).toBe(403);
      expect(oauth.issuedAccessTokens).toHaveLength(0);
      members.set('administrator', initiating);
      const complete = await fetch(callback);
      expect(complete.status).toBe(200);
      expect(oauth.issuedAccessTokens).toHaveLength(1);
      const replay = await fetch(callback);
      expect(replay.status).toBe(400);
      expect(oauth.issuedAccessTokens).toHaveLength(1);
    } finally {
      await oauth.stop();
    }
  });

  test('keeps the A2A credential a service without workspace-administrator or deployment powers', async () => {
    const { host, a2aKey } = await authenticatedHost(true);
    if (!a2aKey) throw new Error('Managed A2A key unavailable');
    const response = await request(host, '/api/v1/principal', a2aKey);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      workspace: { actorKind: 'service', capabilities: ['workspace:use'] },
    });
    for (const path of ['/host/providers', '/host/paths', '/api/v1/workflows']) {
      const denied = await request(host, path, a2aKey);
      expect(denied.status, path).toBe(403);
    }
    const member = await request(host, '/api/v1/principal', 'member');
    expect(await member.json()).toMatchObject({ workspace: { actorId: 'member' } });
  });
  test('keeps Bureau JSON-RPC actors distinct and closes a revoked WebSocket before its next frame', async () => {
    const { host, members } = await authenticatedHost();
    for (const actor of ['member', 'administrator']) {
      const response = await request(host, '/bureau/jsonrpc', actor, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'weft.system.principal',
          params: {},
        }),
      });
      expect(await response.json()).toMatchObject({ result: { workspace: { actorId: actor } } });
    }
    const url = new URL('/bureau/jsonrpc', host.url);
    url.protocol = 'ws:';
    const socket: WebSocket = Reflect.construct(WebSocket, [
      url.toString(),
      { headers: { 'x-api-key': 'member' } },
    ]);
    try {
      const first = await new Promise<string>((resolve, reject) => {
        socket.addEventListener(
          'open',
          () =>
            socket.send(
              JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'weft.system.principal',
                params: {},
              }),
            ),
          { once: true },
        );
        socket.addEventListener('message', (event) => resolve(String(event.data)), { once: true });
        socket.addEventListener('error', () => reject(new Error('Fixture WebSocket failed')), {
          once: true,
        });
      });
      expect(JSON.parse(first)).toMatchObject({ result: { workspace: { actorId: 'member' } } });
      members.delete('member');
      const messages: string[] = [];
      socket.addEventListener('message', (event) => messages.push(String(event.data)));
      const closed = new Promise<number>((resolve) =>
        socket.addEventListener('close', (event) => resolve(event.code), { once: true }),
      );
      socket.send(
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'weft.system.principal', params: {} }),
      );
      expect(await closed).toBe(1008);
      expect(messages).toEqual([]);
    } finally {
      socket.close();
    }
  });
  test('reports each current actor without accepting caller-selected identity', async () => {
    const { host, workspaceId } = await authenticatedHost();
    const responses = await Promise.all(
      ['member', 'administrator'].map(async (actor) => {
        const response = await request(host, '/api/v1/principal', actor, {
          headers: { 'x-workspace-id': 'forged', 'x-actor-id': 'administrator' },
        });
        expect(response.status).toBe(200);
        return response.json();
      }),
    );
    expect(responses).toMatchObject([
      { workspace: { workspaceId, actorId: 'member', owner: 'owner-member' } },
      { workspace: { workspaceId, actorId: 'administrator', owner: 'owner-administrator' } },
    ]);
  });

  test('refuses attackers and workspace roles on the deployment plane', async () => {
    const { host } = await authenticatedHost();
    const attacker = await request(host, '/api/v1/principal', 'attacker');
    expect(attacker.status).toBe(401);
    for (const actor of ['member', 'administrator']) {
      for (const path of ['/host/paths', '/host/storage', '/host/status', '/api/v1/workflows']) {
        const response = await request(host, path, actor);
        expect(response.status, `${actor}: ${path}`).toBe(403);
      }
    }
  });

  // COR-3421: a Weft update would change what a schedule runs without Bureau naming who did it.
  test('refuses a member and an administrator Weft’s own schedule operations', async () => {
    const { host } = await authenticatedHost();
    const schedule = await host.bureau.schedules.create({
      agentName: 'fixture',
      input: 'x',
      spec: '24h',
      principal: 'owner-member',
    });
    const before = await host.bureau.schedules.get(schedule!.id);
    const path = `/api/v1/schedules/${schedule!.id}`;
    const writes = [
      ['PATCH', path, { spec: '1h' }],
      ['DELETE', path, undefined],
      ['POST', `${path}/pause`, {}],
      ['POST', `${path}/resume`, {}],
      ['POST', '/api/v1/schedules', { type: 'agentRun', every: '1h' }],
    ] as const;
    for (const actor of ['member', 'administrator']) {
      for (const [method, target, body] of writes) {
        const response = await request(host, target, actor, {
          method,
          headers: { 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        expect(response.status, `${actor}: ${method} ${target}`).toBe(403);
      }
      for (const target of ['/jsonrpc', '/api/v1/jsonrpc']) {
        const response = await request(host, target, actor, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'weft.schedules.pause',
            params: { id: schedule!.id },
          }),
        });
        expect(response.status, `${actor}: ${target}`).toBe(403);
      }
    }
    expect(await host.bureau.schedules.get(schedule!.id)).toEqual(before);
  });

  test('requires current membership again on reconnect', async () => {
    const { host, members } = await authenticatedHost();
    const admitted = await request(host, '/api/v1/principal', 'member');
    expect(admitted.status).toBe(200);
    members.delete('member');
    const removed = await request(host, '/api/v1/principal', 'member');
    expect(removed.status).toBe(401);
  });
});

test('the host relay preserves six-actor private outcomes across JSON-RPC, MCP, SSE and AG-UI', async () => {
  const release = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const { host } = await authenticatedHost(undefined, {
    started: started.resolve,
    promise: release.promise,
  });
  const live = await host.bureau.tasks.start('waiting', 'PRIVATE-HOST-TRANSPORT-SENTINEL', {
    principal: 'owner-owner',
  });
  try {
    await started.promise;
    const run = await host.bureau.tasks.start('fixture', 'PRIVATE-HOST-TRANSPORT-SENTINEL', {
      principal: 'owner-owner',
    });
    await run.result();
    for (const actor of ['peer', 'administrator', 'grantee', 'foreign', 'removed', 'owner']) {
      const deniedMembership = actor === 'foreign' || actor === 'removed';
      for (const transport of ['jsonrpc', 'mcp'] as const) {
        const response = await request(host, `/bureau/${transport}`, actor, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-protocol-version': MCP_LEGACY_PROTOCOL_VERSION,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: transport === 'mcp' ? 'tools/call' : 'bureau.tasks.get',
            params:
              transport === 'mcp'
                ? { name: 'bureau.tasks.get', arguments: { taskId: run.id } }
                : { taskId: run.id },
          }),
        });
        const text = await response.text();
        if (deniedMembership) expect(response.status).toBe(403);
        else if (actor === 'owner') {
          expect(response.status).toBe(200);
          expect(text).toContain(run.id);
        } else {
          expect(text).toContain('NotFound');
          expect(text).not.toContain('PRIVATE-HOST-TRANSPORT-SENTINEL');
        }
      }
      const events = await request(
        host,
        `/bureau/v1/subscriptions/bureau.tasks.events?taskId=${encodeURIComponent(run.id)}`,
        actor,
        { headers: { accept: 'text/event-stream' } },
      );
      const eventsText = await events.text();
      expect(events.status).toBe(deniedMembership ? 403 : actor === 'owner' ? 200 : 404);
      if (actor !== 'owner') expect(eventsText).not.toContain('PRIVATE-HOST-TRANSPORT-SENTINEL');
      else expect(eventsText).toContain('PRIVATE-HOST-TRANSPORT-SENTINEL');
      const attachment = await request(
        host,
        `/bureau/ag-ui/runs/${encodeURIComponent(live.id)}`,
        actor,
        { headers: { accept: 'text/event-stream' } },
      );
      if (actor === 'owner') release.resolve();
      const attachmentText = await attachment.text();
      if (deniedMembership) expect(attachment.status).toBe(403);
      else if (actor !== 'owner') {
        expect(attachmentText).toContain('RUN_NOT_FOUND');
        expect(attachmentText).not.toContain('PRIVATE-HOST-TRANSPORT-SENTINEL');
      } else {
        expect(attachment.status).toBe(200);
        expect(attachmentText).not.toContain('RUN_NOT_FOUND');
        expect(attachmentText).toContain(live.id);
        expect(attachmentText).toContain('PRIVATE-HOST-TRANSPORT-SENTINEL');
      }
      const before = await host.providers.snapshot();
      const refusal = await request(host, '/host/providers/anthropic', actor, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          operationId: 'denied-mutation',
          expectedRevision: before.configurationRevision,
          apiKey: 'secret',
        }),
      });
      if (actor !== 'administrator') {
        expect(refusal.status).toBe(403);
        const after = await host.providers.snapshot();
        expect(after.configurationRevision).toBe(before.configurationRevision);
      }
    }
  } finally {
    release.resolve();
    await live.result();
  }
});
