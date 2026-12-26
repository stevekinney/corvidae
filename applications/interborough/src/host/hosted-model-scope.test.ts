/**
 * COR-3303: what a hosted host refuses of the ChatGPT plan, and that two hosted workspaces stay
 * apart. Hosted hosts on real local homes, with Access tokens signed in the process, a fake issuer,
 * a plan endpoint that counts every request and a sign-in listener that counts every start.
 */
import { principalFromApiKey } from '@lostgradient/backchannel';
import { BUREAU_SCOPES } from '@lostgradient/bureau';
import { createFakeIssuer } from '@lostgradient/chatgpt-sign-in/testing';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { AUTHORIZATION_SCOPES } from '@lostgradient/weft';
import { createToolbox } from 'armorer';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Conversation } from 'conversationalist';

import { filesUnder } from './files-under.test-support.ts';
import { startHost, type Host, type HostOptions } from './host.ts';
import {
  actorsFile,
  claims,
  closeHostedFixtures,
  fixtureHome,
  hostedAuthentication,
  hostedMembers,
  hostedVariables,
  IDENTITIES,
  keyServer,
  NOW,
  PUBLIC_ORIGIN,
  signingKey,
  signToken,
  startHostedHost,
} from './hosted-access.test-support.ts';
import { workspacePlugins } from './plugins.ts';

const hosts: Host[] = [];
const servers: Array<{ stop(force?: boolean): unknown }> = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.close();
  await closeHostedFixtures();
  for (const server of servers.splice(0)) await server.stop(true);
});

/** One streamed answer of the plan's model, as server-sent events. */
function streamedAnswer(): string {
  const item = {
    type: 'message',
    id: 'message-1',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text: 'planned', annotations: [] }],
  };
  const events = [
    { type: 'response.output_text.delta', delta: 'planned' },
    { type: 'response.output_item.done', output_index: 0, item },
    {
      type: 'response.completed',
      response: {
        id: 'response-1',
        status: 'completed',
        output: [item],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      },
    },
  ];
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

/** The issuer and the plan's endpoint, both fakes that record what reaches them. */
async function planFixture() {
  const planRequests: string[] = [];
  const planEndpoint = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request) => {
      const path = new URL(request.url).pathname;
      planRequests.push(path);
      return path.endsWith('/models')
        ? Response.json({
            models: [{ slug: 'gpt-5', display_name: 'GPT-5', visibility: 'list' }],
          })
        : new Response(streamedAnswer(), { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  servers.push(planEndpoint);
  const issuer = await createFakeIssuer({ now: () => Date.now() });
  const chatgptPlan = {
    issuerFetch: issuer.fetch,
    planBaseURL: `http://127.0.0.1:${planEndpoint.port}/v1`,
    now: () => Date.now(),
    wait: () => Promise.resolve(),
  } satisfies HostOptions['chatgptPlan'];
  return { issuer, planRequests, chatgptPlan };
}

/** A sign-in listener that counts each start and serves nothing. */
function listenerStub() {
  const stub = {
    starts: 0,
    start: async (): Promise<never> => {
      stub.starts += 1;
      throw new Error('No listener in this test.');
    },
  };
  return stub;
}

const rows = (host: Host) =>
  host.bureau.models.catalog().descriptors.filter((row) => row.provider === 'chatgpt');

/** One call of the plan's model through the host. */
function generate(host: Host) {
  const conversation = new Conversation();
  conversation.appendUserMessage('Hi');
  return host.generateFor({ provider: 'chatgpt', model: 'gpt-5' })({
    conversation,
    step: 0,
    toolbox: createToolbox([]),
  });
}

/** The home's sealed secrets as they are on disk: the stored sign-in is among them. */
async function storedSecrets(home: string): Promise<Record<string, string>> {
  const files = await filesUnder(home);
  return Object.fromEntries(
    [...files]
      .filter(([path]) => path.slice(home.length).includes('secrets'))
      .map(([path, bytes]) => [path.slice(home.length), bytes.toString('base64')]),
  );
}

describe('a hosted host on a local-disk home', () => {
  test('refuses an administrator the plan: no listener and no request to the issuer', async () => {
    const { issuer, planRequests, chatgptPlan } = await planFixture();
    const listener = listenerStub();
    const { request, token } = await startHostedHost({
      chatgptPlan: { ...chatgptPlan, startListener: listener.start },
    });
    const assertion = await token('administrator');
    const call = async (method: string, path: string) => {
      const response = await request(path, assertion, {
        method,
        headers: { origin: PUBLIC_ORIGIN },
      });
      return { status: response.status, body: (await response.json()) as object };
    };

    expect(await call('GET', '/host/chatgpt')).toEqual({
      status: 200,
      body: {
        available: false,
        reason: 'deployment',
        pending: false,
        signedIn: false,
        models: [],
      },
    });
    expect(await call('POST', '/host/chatgpt/sign-in')).toMatchObject({
      status: 403,
      body: { reason: 'deployment' },
    });
    expect(await call('DELETE', '/host/chatgpt')).toMatchObject({
      status: 403,
      body: {
        reason: 'deployment',
        message:
          'ChatGPT sign-in needs Interborough running on your own computer, so it is unavailable on this host.',
      },
    });
    expect(listener.starts).toBe(0);
    expect(issuer.requests).toEqual([]);
    expect(planRequests).toEqual([]);
  });

  test('neither lists nor spends a sign-in made without --hosted, and leaves it stored', async () => {
    const { issuer, planRequests, chatgptPlan } = await planFixture();
    const { home, workspaceId } = await fixtureHome();
    const start = async (options: Partial<HostOptions> = {}) => {
      const host = await startHost({
        environment: { INTERBOROUGH_HOME: home },
        port: 0,
        plugins: [],
        chatgptPlan,
        ...options,
      });
      hosts.push(host);
      return host;
    };
    const close = async (host: Host) => {
      hosts.splice(hosts.indexOf(host), 1);
      await host.close();
    };

    const first = await start();
    const started = await fetch(new URL('/host/chatgpt/sign-in', first.url), { method: 'POST' });
    expect(started.status).toBe(200);
    const { authorizationUrl } = (await started.json()) as { authorizationUrl: string };
    const url = new URL(authorizationUrl);
    const query = issuer.authorize(url);
    const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
    const callback = await fetch(`${redirect.origin}${redirect.pathname}?${query}`);
    expect(callback.status).toBe(200);
    await waitUntil(() => rows(first).some((row) => row.availability === 'available'));
    await generate(first);
    await close(first);

    const stored = await storedSecrets(home);
    expect(Object.keys(stored).length).toBeGreaterThan(0);
    const issuerRequests = issuer.requests.length;
    const planRequestCount = planRequests.length;

    const hosted = await start({
      environment: {
        INTERBOROUGH_HOME: home,
        ...hostedVariables(await actorsFile()),
      },
      workspaceId,
      workspaceAuthentication: hostedAuthentication(workspaceId, hostedMembers(workspaceId)),
      accessIdentity: {
        now: () => NOW,
        fetch: keyServer([await signingKey('current')]).fetch,
      },
    });
    expect(rows(hosted)).toEqual([]);
    expect(() => generate(hosted)).toThrow(
      'The model catalog holds no "gpt-5" model for the chatgpt provider.',
    );
    await close(hosted);
    expect(issuer.requests).toHaveLength(issuerRequests);
    expect(planRequests).toHaveLength(planRequestCount);
    expect(await storedSecrets(home)).toEqual(stored);

    const again = await start();
    await waitUntil(() => rows(again).some((row) => row.availability === 'available'));
    const status = await fetch(new URL('/host/chatgpt', again.url));
    expect(await status.json()).toMatchObject({ available: true, signedIn: true });
    const answered = await generate(again);
    expect(answered.content).toBe('planned');
  });
});

/**
 * A workspace with members on one local home, whose administrator signed the plan in before any
 * host here was hosted. It is started with or without `--hosted`, one host at a time.
 */
async function sharedPlanHome() {
  const { issuer, chatgptPlan } = await planFixture();
  const { home, workspaceId } = await fixtureHome();
  const { workspace, scopes } = hostedAuthentication(workspaceId, hostedMembers(workspaceId));
  const key = await signingKey('current');
  const assertion = await signToken(key, claims(IDENTITIES.administrator));

  const start = async (hosted: boolean) => {
    const host = await startHost({
      environment: {
        INTERBOROUGH_HOME: home,
        ...(hosted ? hostedVariables(await actorsFile()) : {}),
      },
      port: 0,
      plugins: [],
      chatgptPlan,
      workspaceId,
      accessIdentity: { now: () => NOW, fetch: keyServer([key]).fetch },
      workspaceAuthentication: {
        workspace,
        scopes,
        // Hosted mode admits an Access token and takes no other authentication.
        ...(hosted
          ? {}
          : {
              authentication: {
                resolveApiKeyPrincipal: async (actor: string) =>
                  principalFromApiKey({
                    subject: actor,
                    scopes: [...AUTHORIZATION_SCOPES, ...BUREAU_SCOPES],
                  }),
              },
            }),
      },
    });
    hosts.push(host);
    /** A request of the administrator's, who holds the plan. */
    const send = (path: string, init: RequestInit = {}) => {
      const identity: Record<string, string> = hosted
        ? {
            host: new URL(PUBLIC_ORIGIN).host,
            origin: PUBLIC_ORIGIN,
            'sec-fetch-site': 'same-origin',
            'cf-access-jwt-assertion': assertion,
          }
        : { origin: host.url.origin, 'x-api-key': 'administrator' };
      return fetch(new URL(path, host.url), {
        ...init,
        headers: { ...identity, 'content-type': 'application/json' },
      });
    };
    const operation = async (name: string, params: object = {}) => {
      const response = await send('/bureau/jsonrpc', {
        method: 'POST',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: `interborough.connections.${name}`,
          params,
        }),
      });
      return (await response.json()) as {
        result?: unknown;
        error?: { data?: { weftCode?: string; reason?: string } };
      };
    };
    const plan = async () => {
      const { result } = await operation('list');
      const { connections } = result as {
        connections: Array<{ id: string; kind: string; canUse: boolean }>;
      };
      return connections.find((entry) => entry.kind === 'plan')!;
    };
    const grants = async (connectionId: string) => {
      const { result } = await operation('grants.list', { connectionId });
      return result as { grants: Array<{ grantee: string }>; revision: number };
    };
    /** Grants the other member use of the plan, as of the record read now. */
    const share = async (connectionId: string) => {
      const { revision } = await grants(connectionId);
      return operation('grants.create', {
        connectionId,
        grantee: 'owner-member',
        permissions: ['use'],
        expectedRevision: revision,
      });
    };
    return { host, send, operation, plan, grants, share };
  };
  const close = async (host: Host) => {
    hosts.splice(hosts.indexOf(host), 1);
    await host.close();
  };

  const local = await start(false);
  const started = await local.send('/host/chatgpt/sign-in', { method: 'POST' });
  const { authorizationUrl } = (await started.json()) as { authorizationUrl: string };
  const url = new URL(authorizationUrl);
  const query = issuer.authorize(url);
  const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
  const callback = await fetch(`${redirect.origin}${redirect.pathname}?${query}`);
  expect(callback.status).toBe(200);
  await waitUntil(() => rows(local.host).some((row) => row.availability === 'available'));
  await waitUntil(async () => {
    const status = await local.send('/host/chatgpt');
    return !((await status.json()) as { pending: boolean }).pending;
  });
  return { home, local, start, close };
}

describe('sharing the plan of a workspace with members', () => {
  test('a host that is not hosted lists it as usable and saves a new grant', async () => {
    const { local } = await sharedPlanHome();
    const plan = await local.plan();
    expect(plan.canUse).toBe(true);

    expect(await local.share(plan.id)).toMatchObject({ result: { grantee: 'owner-member' } });
    const { grants } = await local.grants(plan.id);
    expect(grants).toMatchObject([{ grantee: 'owner-member' }]);
  });

  test('a hosted host saves no grant and says it cannot be used, but keeps and revokes one', async () => {
    const { home, local, start, close } = await sharedPlanHome();
    const { id } = await local.plan();
    expect(await local.share(id)).toMatchObject({ result: { grantee: 'owner-member' } });
    const granted = await local.grants(id);
    await close(local.host);

    const hosted = await start(true);
    expect(await hosted.plan()).toMatchObject({ id, canUse: false });
    expect(await hosted.operation('get', { connectionId: id })).toMatchObject({
      result: { id, canUse: false },
    });
    const stored = await storedSecrets(home);
    expect(await hosted.share(id)).toMatchObject({
      error: { data: { weftCode: 'Conflict', reason: 'locked:deployment' } },
    });
    expect(await storedSecrets(home)).toEqual(stored);
    expect(await hosted.grants(id)).toEqual(granted);

    expect(
      await hosted.operation('grants.revoke', { connectionId: id, grantee: 'owner-member' }),
    ).toMatchObject({ result: { revoked: true } });
    const remaining = await hosted.grants(id);
    expect(remaining.grants).toEqual([]);
  });
});

describe('a hosted host given another workspace’s directory', () => {
  test('does not start and serves nothing', async () => {
    const { home } = await fixtureHome();
    const actors = await actorsFile();
    // Every listener the host opens is one of these.
    const listen = spyOn(Bun, 'serve');
    try {
      const rejection = await rejectionOf(
        startHost({
          environment: { INTERBOROUGH_HOME: home, ...hostedVariables(actors) },
          port: 0,
          plugins: [],
          workspaceAuthentication: hostedAuthentication(
            'another-workspace',
            hostedMembers('another-workspace'),
          ),
        }),
      );

      expect(rejection).toMatchObject({
        message: 'Workspace authentication requires credentials and this workspace directory.',
      });
      expect(listen).not.toHaveBeenCalled();
    } finally {
      listen.mockRestore();
    }
  });
});

describe('one person in two hosted workspaces', () => {
  /** A hosted workspace with a shared provider key, and its member's connection operations. */
  async function workspace() {
    // The built-in plugins, which hold the providers a key can be saved for.
    const hosted = await startHostedHost({ plugins: workspacePlugins() });
    const send = async (actor: 'member' | 'administrator', path: string, init: RequestInit) => {
      const headers = { origin: PUBLIC_ORIGIN, 'content-type': 'application/json' };
      const response = await hosted.request(path, await hosted.token(actor), { ...init, headers });
      const answered = Object.fromEntries(response.headers);
      delete answered['date'];
      return { status: response.status, headers: answered, text: await response.text() };
    };
    const providers = await send('administrator', '/host/providers', { method: 'GET' });
    const connected = await send('administrator', '/host/providers/openai', {
      method: 'PUT',
      body: JSON.stringify({
        apiKey: 'sk-test-hosted-model-scope',
        operationId: 'connect',
        expectedRevision: (JSON.parse(providers.text) as { configurationRevision: string | null })
          .configurationRevision,
      }),
    });
    expect(connected.status, connected.text).toBe(200);
    /** One connection operation of the person who is a member of both workspaces. */
    const operation = (name: string, params: object) =>
      send('member', '/bureau/jsonrpc', {
        method: 'POST',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: `interborough.connections.${name}`,
          params,
        }),
      });
    const listed = await operation('list', {});
    const { result } = JSON.parse(listed.text) as {
      result: { connections: Array<{ id: string; provider: string }> };
    };
    const connectionId = result.connections.find((entry) => entry.provider === 'openai')!.id;
    return { ...hosted, operation, connectionId, listed };
  }

  test('learns nothing in one from the other’s connection identifier', async () => {
    const a = await workspace();
    const b = await workspace();
    const known = await a.operation('get', { connectionId: a.connectionId });
    expect(JSON.parse(known.text)).toMatchObject({ result: { id: a.connectionId } });
    expect(b.connectionId).not.toBe(a.connectionId);
    // The same shape, naming nothing.
    const nothing = a.connectionId.replace(/.$/, (last) => (last === '0' ? '1' : '0'));
    const before = await storedSecrets(b.home);

    const grant = { grantee: 'owner-administrator', permissions: ['use'] };
    for (const [name, params] of [
      ['get', {}],
      ['grants.create', grant],
    ] as const) {
      const replayed = await b.operation(name, { ...params, connectionId: a.connectionId });
      const unknown = await b.operation(name, { ...params, connectionId: nothing });
      expect(replayed.status, name).toBe(200);
      expect(JSON.parse(replayed.text), name).toMatchObject({
        error: { data: { weftCode: 'NotFound' } },
      });
      expect(replayed, name).toEqual(unknown);

      for (const malformed of ['', 'x'.repeat(513), 7]) {
        const refused = await b.operation(name, { ...params, connectionId: malformed });
        expect(JSON.parse(refused.text), name).toMatchObject({
          error: { data: { weftCode: 'InvalidParams' } },
        });
      }
    }

    expect(await storedSecrets(b.home)).toEqual(before);
    expect(await b.operation('list', {})).toMatchObject({ text: b.listed.text });
  });
});
