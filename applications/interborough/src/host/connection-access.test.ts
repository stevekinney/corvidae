/**
 * COR-3235: the connection authorization suite. The real gate and routes over the real sealed store
 * and registry of `@lostgradient/model-connections`, with a member directory and a plan that counts
 * what reaches them. The record is a one-way door, so its failure cases run here too.
 */
import { createOperationHandler, principalFromApiKey } from '@lostgradient/backchannel';
import type { WorkspaceMembership } from '@lostgradient/bureau';
import { generateEncryptionKey } from '@lostgradient/cryptography';
import {
  createSealedCredentialStore,
  credentialKeyOf,
  type SealedRecordStore,
} from '@lostgradient/model-connections/credential-store';
import { createFakeRecordStore } from '@lostgradient/model-connections/credential-store/testing';
import { createConnectionRegistry } from '@lostgradient/model-connections/sign-in-store';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { afterEach, describe, expect, test } from 'bun:test';

import { createConnectionAccess, type ConnectionAccess } from './connection-access.ts';
import { connectionOperations } from './connection-operations.ts';
import { guardPlanRoutes } from './connection-routes.ts';

const WORKSPACE = 'workspace-1';
const HOME = 'anonymous:local';
/** A planted secret: it is in the plan's answers and every reference, and in no response. */
const CANARY = 'sk-canary-5e1f0c';

const servers: Array<{ stop(force?: boolean): unknown }> = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop(true);
});

const person = (
  actorId: string,
  capabilities: WorkspaceMembership['capabilities'] = ['workspace:use'],
  workspaceId = WORKSPACE,
): WorkspaceMembership =>
  ({
    version: 1,
    workspaceId,
    actorId,
    actorKind: actorId === 'machine' ? 'service' : 'user',
    owner: `team:${actorId}`,
    membershipRevision: 'revision-1',
    capabilities,
  }) satisfies WorkspaceMembership;

type Fault = 'before' | 'after' | undefined;

/** One workspace's home, with alice (who holds the plan), bob, carol, an admin and a machine. */
async function workspace(options: { shared?: boolean; workspaceId?: string } = {}) {
  const { shared = true, workspaceId = WORKSPACE } = options;
  const fake = createFakeRecordStore('versioned');
  const fault: { write: Fault; writes: number } = { write: undefined, writes: 0 };
  const records: SealedRecordStore = {
    ...fake.records,
    async write(name, text, expected) {
      fault.writes += 1;
      const step = fault.write;
      fault.write = undefined;
      if (step === 'before') throw new Error(`interrupted ${CANARY}`);
      const result = await fake.records.write(name, text, expected);
      if (step === 'after') throw new Error(`interrupted ${CANARY}`);
      return result;
    },
  };
  const keys = { current: await generateEncryptionKey() };
  const store = createSealedCredentialStore({ records, keys, workspaceId });
  const registry = createConnectionRegistry({
    store,
    workspaceId,
    ownerId: HOME,
    audience: 'deployment-1',
  });
  const signedIn = await registry.ensure({
    provider: 'chatgpt',
    kind: 'plan',
    reference: 'chatgpt-account',
  });
  const keyed = await registry.ensure({ provider: 'openai', kind: 'api-key', reference: CANARY });
  const plan = signedIn.connection.id;
  const key = keyed.connection.id;
  const directory = new Map(
    [
      person('alice', ['workspace:use'], workspaceId),
      person('bob', ['workspace:use'], workspaceId),
      person('carol', ['workspace:use'], workspaceId),
      person('admin', ['workspace:use', 'workspace:manage'], workspaceId),
      person('machine', ['workspace:use'], workspaceId),
    ].map((member) => [member.actorId, member]),
  );
  const clock = { now: 1_000 };
  const lookups: {
    hold: ((owner: string) => Promise<void>) | undefined;
    answer: ((owner: string) => WorkspaceMembership | undefined) | undefined;
  } = { hold: undefined, answer: undefined };
  const access = createConnectionAccess({
    store,
    workspaceId,
    homeOwner: HOME,
    shared,
    connections: () => registry.list(),
    member: async (owner) => {
      await lookups.hold?.(owner);
      return (
        lookups.answer?.(owner) ??
        [...directory.values()].find((member) => member.owner === owner) ??
        null
      );
    },
    now: () => clock.now,
  });
  await access.claim(plan, shared ? 'team:alice' : HOME);
  fault.writes = 0;
  const sharingKey = credentialKeyOf({
    ownerId: HOME,
    workspaceId,
    provider: 'connection-sharing',
    connectionId: 'sharing',
  });
  return { access, store, plan, key, directory, clock, fault, lookups, sharingKey, registry };
}

/**
 * What a test's `METHOD path` shorthand calls: the connection operation and its input, or
 * `undefined` for a plan settings route.
 */
function operationOf(method: string, path: string, body: unknown) {
  const [, , collection, id, part, grantee] = path.split('/');
  if (collection !== 'connections') return undefined;
  const connectionId = id;
  const name = (suffix: string) => `interborough.connections.${suffix}`;
  if (id === undefined) return { method: name('list'), params: {} };
  if (part === 'authorize') return { method: name('authorize'), params: { connectionId } };
  if (part === 'grants' && grantee !== undefined)
    return {
      method: name('grants.revoke'),
      params: { connectionId, grantee: decodeURIComponent(grantee) },
    };
  if (part === 'grants')
    return method === 'GET'
      ? { method: name('grants.list'), params: { connectionId } }
      : {
          method: name('grants.create'),
          params: typeof body === 'object' ? { ...body, connectionId } : body,
        };
  return method === 'GET'
    ? { method: name('get'), params: { connectionId } }
    : {
        method: name('disconnect'),
        params: { connectionId, operationId: 'operation-1', expectedRevision: 'revision-1' },
      };
}

const FAULT_STATUSES: Readonly<Record<string, number>> = {
  InvalidParams: 400,
  Forbidden: 403,
  NotFound: 404,
  Conflict: 409,
  Unavailable: 503,
};

/**
 * The connection operations on a catalog handler and the guarded plan routes, over one workspace,
 * counting what reaches the plan and the providers.
 */
function serve(
  home: Awaited<ReturnType<typeof workspace>>,
  guards: { refuseWrites?: () => Response } = {},
) {
  const effects = { signIns: 0, signOuts: 0, providerDisconnects: 0, cancels: 0 };
  const removedBy: string[] = [];
  const session: {
    after: (() => void) | undefined;
    reading: (() => Promise<void>) | undefined;
  } = { after: undefined, reading: undefined };
  const identified = (request: Request) => {
    const found = home.directory.get(request.headers.get('x-actor') ?? '');
    // Whatever changes a session does so after the request was first identified.
    session.after?.();
    return found;
  };
  const member = async (request: Request) =>
    identified(request) ?? new Response('Workspace membership required', { status: 403 });
  const signIns = {
    holder: () => home.access.holderOf(home.plan),
    start: async () => {
      effects.signIns += 1;
      return { authorizationUrl: 'https://issuer.example/authorize', attemptId: 'attempt-1' };
    },
  };
  const operations = createOperationHandler({
    operations: connectionOperations(() => ({
      access: home.access,
      planId: home.plan,
      planOffered: async () => true,
      signIns,
      disconnectPlan: async (actor) => {
        await home.access.end(actor, home.plan);
        effects.signOuts += 1;
        return { clearedLocally: true, revocation: 'confirmed' as const };
      },
      disconnectProvider: async (_provider, context) => {
        effects.providerDisconnects += 1;
        removedBy.push(context.owner);
      },
      current: (actor) => home.access.current(actor),
    })),
    host: {},
    authenticate: async (request) => {
      const found = identified(request);
      if (found === undefined) return new Response('Membership required', { status: 403 });
      return {
        method: 'api-key',
        principal: {
          ...principalFromApiKey({ subject: found.owner, scopes: [] }),
          workspace: found,
        },
      };
    },
  });
  const settings = {
    '/host/chatgpt': {
      GET: async () => {
        await session.reading?.();
        return Response.json({ signedIn: true });
      },
      DELETE: () => Response.json({}),
    },
    '/host/chatgpt/sign-in': {
      POST: () => Response.json({}),
      GET: () => Response.json({ page: 'signing-in' }),
      DELETE: () => {
        effects.cancels += 1;
        return Response.json({});
      },
    },
  };
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    routes: guardPlanRoutes(settings, {
      access: home.access,
      planId: home.plan,
      member,
      signIns,
      withoutAccess: async () => ({
        available: true,
        pending: false,
        signedIn: false,
        models: [],
      }),
      refuseWrites: guards.refuseWrites ?? (() => undefined),
    }),
    fetch: () => new Response('Not found', { status: 404 }),
  });
  servers.push(server);
  const send = async (actor: string, method: string, path: string, body: unknown) => {
    const operation = operationOf(method, path, body);
    if (operation === undefined) {
      const response = await fetch(new URL(path, server.url), {
        method,
        headers: { 'x-actor': actor },
      });
      return { status: response.status, text: await response.text() };
    }
    const response = await operations(
      new Request('http://127.0.0.1/jsonrpc', {
        method: 'POST',
        headers: { 'x-actor': actor, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...operation }),
      }),
    );
    const text = await response.text();
    if (response.status !== 200) return { status: response.status, text };
    const answer = JSON.parse(text) as {
      result?: unknown;
      error?: { code?: number; data?: { weftCode?: string } };
    };
    if (answer.error === undefined) return { status: 200, text: JSON.stringify(answer.result) };
    // Params that are not an object are refused by the protocol, before any operation.
    const status =
      answer.error.code === -32600
        ? 400
        : (FAULT_STATUSES[answer.error.data?.weftCode ?? ''] ?? 500);
    return { status, text };
  };
  const call = async (actor: string, method: string, path: string, body?: unknown) => {
    const answered = await send(actor, method, path, body);
    expect(answered.text, `${method} ${path} ${actor}`).not.toContain(CANARY);
    return answered;
  };
  return { call, effects, session, removedBy };
}

const grant = (grantee: string, permissions: ('use' | 'view')[] = ['use'], extra = {}) => ({
  grantee: `team:${grantee}`,
  permissions,
  ...extra,
});
const stored = async (home: Awaited<ReturnType<typeof workspace>>) => {
  const held = await home.store.read(home.sharingKey);
  return held?.value;
};

describe('caller by operation', () => {
  /** list, detail, authorize, disconnect, grant.create, grant.list, grant.revoke. */
  const cells = async (
    served: ReturnType<typeof serve>,
    actor: string,
    connection: string,
  ): Promise<string> => {
    const at = `/host/connections/${connection}`;
    const listed = await served.call(actor, 'GET', '/host/connections');
    const statuses = [
      listed.status === 200 ? (listed.text.includes(connection) ? 200 : 'hidden') : listed.status,
    ];
    for (const [method, path, body] of [
      ['GET', at],
      ['POST', `${at}/authorize`],
      ['DELETE', at],
      ['POST', `${at}/grants`, grant('carol', ['view'])],
      ['GET', `${at}/grants`],
      ['DELETE', `${at}/grants/team%3Acarol`],
    ] as const) {
      const answer = await served.call(actor, method, path, body);
      statuses.push(answer.status);
    }
    return statuses.join(' ');
  };

  test('over the personal plan, with every denied cell counted', async () => {
    const home = await workspace();
    await home.access.createGrant(
      home.directory.get('alice')!,
      home.plan,
      { grantee: 'team:bob', permissions: ['view'], expiresAt: null, expectedRevision: null },
      async () => true,
    );
    const served = serve(home);
    home.fault.writes = 0;
    const before = JSON.stringify(await stored(home));

    expect(await cells(served, 'bob', home.plan)).toBe('200 200 403 403 403 403 403');
    for (const actor of ['carol', 'admin'])
      expect(await cells(served, actor, home.plan), actor).toBe('hidden 404 404 404 404 404 404');
    expect(await cells(served, 'machine', home.plan)).toBe('403 403 403 403 403 403 403');
    expect(await cells(served, 'removed', home.plan)).toBe('403 403 403 403 403 403 403');
    for (const actor of ['bob', 'carol', 'admin']) {
      expect(await served.call(actor, 'GET', '/host/chatgpt'), actor).toMatchObject({
        status: 200,
        text: '{"available":true,"pending":false,"signedIn":false,"models":[]}',
      });
      expect(await served.call(actor, 'DELETE', '/host/chatgpt'), actor).toMatchObject({
        status: 200,
        text: '{"revocation":"already_invalid","clearedLocally":true}',
      });
      // Another's sign-in is neither read nor cancelled.
      expect(await served.call(actor, 'GET', '/host/chatgpt/sign-in'), actor).toMatchObject({
        status: 200,
        text: 'null',
      });
      expect(await served.call(actor, 'DELETE', '/host/chatgpt/sign-in'), actor).toMatchObject({
        status: 200,
        text: '{}',
      });
      expect(await served.call(actor, 'POST', '/host/chatgpt/sign-in'), actor).toMatchObject({
        status: 403,
      });
    }
    for (const actor of ['machine', 'removed']) {
      for (const [method, path] of [
        ['GET', '/host/chatgpt'],
        ['DELETE', '/host/chatgpt'],
        ['POST', '/host/chatgpt/sign-in'],
      ] as const)
        expect(await served.call(actor, method, path), `${actor} ${method}`).toMatchObject({
          status: 403,
        });
    }
    // Denied cells: no sign-in, no sign-out, no provider request and no write.
    expect(served.effects).toEqual({ signIns: 0, signOuts: 0, providerDisconnects: 0, cancels: 0 });
    expect(home.fault.writes).toBe(0);
    expect(JSON.stringify(await stored(home))).toBe(before);
  });

  test('refuses a member who may no longer use the workspace, before any effect', async () => {
    const home = await workspace();
    const served = serve(home);
    const admin = home.directory.get('admin')!;
    home.directory.set('admin', { ...admin, capabilities: ['workspace:manage'] });
    expect(await served.call('admin', 'DELETE', `/host/connections/${home.key}`)).toMatchObject({
      status: 403,
    });
    expect(served.effects.providerDisconnects).toBe(0);
  });

  test('over the shared key: every member sees it, an administrator manages it', async () => {
    const home = await workspace();
    const served = serve(home);
    home.fault.writes = 0;
    for (const actor of ['alice', 'bob', 'carol'])
      expect(await cells(served, actor, home.key), actor).toBe('200 200 403 403 403 403 403');
    expect(served.effects).toEqual({ signIns: 0, signOuts: 0, providerDisconnects: 0, cancels: 0 });
    expect(await cells(served, 'admin', home.key)).toBe('200 200 409 200 409 409 409');
    expect(served.effects).toEqual({ signIns: 0, signOuts: 0, providerDisconnects: 1, cancels: 0 });
    expect(home.fault.writes).toBe(0);
  });

  test('the owner of the plan does every operation', async () => {
    const home = await workspace();
    const served = serve(home);
    const at = `/host/connections/${home.plan}`;
    const ok = { status: 200 };
    expect(await served.call('alice', 'GET', at)).toMatchObject({
      text: expect.stringContaining('"access":"owner"'),
    });
    expect(await served.call('alice', 'POST', `${at}/authorize`)).toMatchObject(ok);
    expect(await served.call('alice', 'POST', `${at}/grants`, grant('bob'))).toMatchObject(ok);
    expect(await served.call('alice', 'GET', `${at}/grants`)).toMatchObject({
      text: expect.stringContaining('team:bob'),
    });
    expect(await served.call('alice', 'DELETE', `${at}/grants/team%3Abob`)).toMatchObject(ok);
    expect(await served.call('alice', 'GET', '/host/chatgpt')).toMatchObject(ok);
    expect(await served.call('alice', 'POST', '/host/chatgpt/sign-in')).toMatchObject(ok);
    expect(await served.call('alice', 'DELETE', at)).toMatchObject(ok);
    expect(served.effects).toEqual({ signIns: 2, signOuts: 1, providerDisconnects: 0, cancels: 0 });
  });

  test('a guessed identifier and one that names nothing answer alike', async () => {
    const home = await workspace();
    const served = serve(home);
    const guessed = await served.call('carol', 'GET', `/host/connections/${home.plan}`);
    const nothing = await served.call('carol', 'GET', '/host/connections/connection-0000');
    expect(guessed).toEqual(nothing);
    expect(nothing.status).toBe(404);
  });

  test('two workspaces with the same labels share no identifier and no record', async () => {
    const first = await workspace();
    const second = await workspace({ workspaceId: 'workspace-2' });
    expect(second.plan).not.toBe(first.plan);
    const served = serve(second);
    for (const actor of ['alice', 'admin']) {
      expect(await served.call(actor, 'GET', `/host/connections/${first.plan}`)).toMatchObject({
        status: 404,
      });
      const listed = await served.call(actor, 'GET', '/host/connections');
      expect(listed.text).not.toContain(first.plan);
    }
    // The other workspace's member is not a member here, whatever their label.
    const foreign = first.directory.get('alice')!;
    expect(
      await rejectionOf(
        second.access.list(foreign).then(() => second.access.require(foreign, first.plan, 'use')),
      ),
    ).toMatchObject({ code: 'unknown' });
    expect(await second.access.mayUse(second.plan, 'team:stranger')).toBe(false);
  });

  test('a one-person home holds the plan without a record of anyone', async () => {
    const home = await workspace({ shared: false });
    const local = {
      ...person('local'),
      owner: HOME,
      actorKind: 'local',
      capabilities: ['workspace:use', 'workspace:manage'],
    } satisfies WorkspaceMembership;
    expect(await home.access.require(local, home.plan, 'disconnect')).toMatchObject({
      id: home.plan,
    });
  });

  test('a one-person home writes no record when it signs in or out', async () => {
    const home = await workspace({ shared: false });
    await home.access.end(undefined, home.plan);
    await home.access.claim(home.plan, HOME);
    expect(await home.store.read(home.sharingKey)).toBeUndefined();
  });

  test('once the plan is disconnected only who held it is still told of their runs', async () => {
    const home = await workspace();
    await home.access.end(home.directory.get('alice'), home.plan);
    expect(await home.access.mayKnowOf(home.plan, 'team:alice')).toBe(true);
    expect(await home.access.mayKnowOf(home.plan, 'team:bob')).toBe(false);
  });

  test('a plan nobody holds is managed by administrators and used by nobody', async () => {
    const home = await workspace();
    home.directory.delete('alice');
    const served = serve(home);
    const at = `/host/connections/${home.plan}`;
    expect(await served.call('bob', 'GET', at)).toMatchObject({ status: 404 });
    expect(await home.access.mayUse(home.plan, 'team:admin')).toBe(false);
    expect(await served.call('admin', 'DELETE', at)).toMatchObject({ status: 200 });
    expect(served.effects.signOuts).toBe(1);
  });
});

describe('use at dispatch', () => {
  const sharedWith = async (
    permissions: ('use' | 'view')[] = ['use'],
    expiresAt: number | null = null,
  ) => {
    const home = await workspace();
    await home.access.createGrant(
      home.directory.get('alice')!,
      home.plan,
      { grantee: 'team:bob', permissions, expiresAt, expectedRevision: null },
      async () => true,
    );
    return home;
  };
  const may = (home: { access: ConnectionAccess; plan: string }, actor: string | undefined) =>
    home.access.mayUse(home.plan, actor === undefined ? undefined : `team:${actor}`);

  test('is the holder’s and a current use grantee’s alone', async () => {
    const home = await sharedWith();
    expect(await may(home, 'alice')).toBe(true);
    expect(await may(home, 'bob')).toBe(true);
    for (const actor of ['carol', 'admin', 'machine', 'removed', undefined])
      expect(await may(home, actor), `${actor}`).toBe(false);
    expect(await may(await sharedWith(['view']), 'bob')).toBe(false);
  });

  test('stops at the millisecond the grant expires', async () => {
    const home = await sharedWith(['use'], 2_000);
    home.clock.now = 1_999;
    expect(await may(home, 'bob')).toBe(true);
    home.clock.now = 2_000;
    expect(await may(home, 'bob')).toBe(false);
  });

  test('stops when the grantee or the holder leaves', async () => {
    const grantee = await sharedWith();
    grantee.directory.delete('bob');
    expect(await may(grantee, 'bob')).toBe(false);
    const holder = await sharedWith();
    holder.directory.delete('alice');
    expect(await may(holder, 'bob')).toBe(false);
  });

  test.each([
    ['another workspace’s entry', { workspaceId: 'workspace-2' }],
    ['another person’s entry', { owner: 'team:carol' }],
    ['an entry that may no longer use the workspace', { capabilities: [] }],
  ])('takes %s for no member', async (_name, change) => {
    const home = await sharedWith();
    const answered = { ...home.directory.get('bob')!, ...change };
    home.lookups.answer = (owner) => (owner === 'team:bob' ? answered : undefined);
    expect(await may(home, 'bob')).toBe(false);
  });

  test('takes another owner’s entry, answered for the holder, as no holder', async () => {
    const home = await sharedWith();
    const carol = home.directory.get('carol')!;
    home.lookups.answer = (owner) => (owner === 'team:alice' ? carol : undefined);
    expect(await may(home, 'bob')).toBe(false);
  });

  test('refuses a grantee the directory now names as a machine', async () => {
    const home = await sharedWith();
    home.directory.set('bob', { ...home.directory.get('bob')!, actorKind: 'service' });
    expect(await may(home, 'bob')).toBe(false);
  });

  test('refuses a grant of a holder whose membership was not the one read', async () => {
    const home = await sharedWith();
    home.lookups.hold = async (owner) => {
      if (owner !== 'team:bob') return;
      home.lookups.hold = undefined;
      // Carol signs in, grants bob and leaves while the directory answers about bob.
      await home.access.claim(home.plan, 'team:carol');
      await home.access.createGrant(
        home.directory.get('carol')!,
        home.plan,
        // As carol would name it, having read the record her sign-in left.
        { grantee: 'team:bob', permissions: ['use'], expiresAt: null, expectedRevision: 2 },
        async () => true,
      );
      home.directory.delete('carol');
    };
    expect(await may(home, 'bob')).toBe(false);
  });

  test('lets an unshared home signed in before there was a record sign out and in again', async () => {
    const home = await workspace({ shared: false });
    const held = await home.store.read(home.sharingKey);
    await home.store.write(
      home.sharingKey,
      { version: 1, sequence: 0, owners: [], grants: [] },
      held?.revision,
    );
    await home.access.end(undefined, home.plan);
    await home.access.claim(home.plan, HOME);
    expect(await stored(home)).toMatchObject({
      owners: [{ connectionId: home.plan, owner: HOME, ended: false }],
    });
  });

  test.each([
    [
      'another member signed the plan in',
      (home: Awaited<ReturnType<typeof workspace>>) => home.access.claim(home.plan, 'team:carol'),
    ],
    [
      'the holder signed out',
      (home: Awaited<ReturnType<typeof workspace>>) =>
        home.access.end(home.directory.get('alice'), home.plan),
    ],
  ])(
    'refuses a claim when %s since the sign-in began, and writes nothing',
    async (_name, change) => {
      const home = await workspace();
      const atStart = await home.access.holderOf(home.plan);
      await change(home);
      const before = await stored(home);
      // The claim's own check, with no read-back asked about first.
      expect(await rejectionOf(home.access.claim(home.plan, 'team:bob', atStart))).toMatchObject({
        code: 'conflict',
      });
      expect(await stored(home)).toEqual(before);
    },
  );

  test('judges a disconnect by the record its write replaces', async () => {
    const home = await workspace();
    // Nobody holds the plan, so an administrator may disconnect it.
    home.directory.delete('alice');
    const admin = home.directory.get('admin')!;
    const asked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    home.lookups.hold = async (owner) => {
      if (owner !== admin.owner) return;
      home.lookups.hold = undefined;
      asked.resolve();
      await release.promise;
    };
    const ending = home.access.end(admin, home.plan);
    await asked.promise;
    await home.access.claim(home.plan, 'team:bob');
    release.resolve();
    expect(await rejectionOf(ending)).toMatchObject({ code: 'unknown' });
    expect(await stored(home)).toMatchObject({
      owners: [{ owner: 'team:bob', ended: false }],
    });
  });

  test.each([
    ['membership', { membershipRevision: 'r2' }],
    ['person behind the same owner', { actorId: 'another' }],
  ])('refuses a disconnect when the %s changed, and writes nothing', async (_name, change) => {
    const home = await sharedWith();
    const alice = home.directory.get('alice')!;
    home.directory.set('alice', { ...alice, ...change });
    home.fault.writes = 0;
    expect(await rejectionOf(home.access.end(alice, home.plan))).toMatchObject({
      code: 'identity-changed',
    });
    expect(await rejectionOf(home.access.end(undefined, home.plan))).toMatchObject({
      code: 'forbidden',
    });
    expect(home.fault.writes).toBe(0);
  });

  test('lets the holder repeat a disconnect that ended the grants, and no one else', async () => {
    const home = await sharedWith();
    const alice = home.directory.get('alice')!;
    await home.access.end(alice, home.plan);
    await home.access.end(alice, home.plan);
    expect(await rejectionOf(home.access.end(home.directory.get('bob'), home.plan))).toMatchObject({
      code: 'unknown',
    });
  });

  test('refuses a run of the holder after a disconnect', async () => {
    const home = await sharedWith();
    await home.access.end(home.directory.get('alice'), home.plan);
    expect(await may(home, 'alice')).toBe(false);
  });

  test.each([
    [
      'a revocation',
      async (home: Awaited<ReturnType<typeof sharedWith>>) =>
        home.access.revokeGrant(
          home.directory.get('alice')!,
          home.plan,
          'team:bob',
          async () => true,
        ),
    ],
    [
      'a disconnect',
      async (home: Awaited<ReturnType<typeof sharedWith>>) =>
        home.access.end(home.directory.get('alice'), home.plan),
    ],
    [
      'another sign-in',
      async (home: Awaited<ReturnType<typeof sharedWith>>) =>
        home.access.claim(home.plan, 'team:carol'),
    ],
  ])('sees %s that lands while the directory answers', async (_name, change) => {
    const home = await sharedWith();
    const asked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    home.lookups.hold = async (owner) => {
      if (owner !== 'team:bob') return;
      home.lookups.hold = undefined;
      asked.resolve();
      await release.promise;
    };
    const judging = may(home, 'bob');
    await asked.promise;
    await change(home);
    release.resolve();
    expect(await judging).toBe(false);
  });
});

describe('the record', () => {
  const alice = async (home: Awaited<ReturnType<typeof workspace>>) => home.directory.get('alice')!;
  const read = async (home: Awaited<ReturnType<typeof workspace>>) =>
    home.access.listGrants(await alice(home), home.plan);
  /** A share of Alice's, naming what she has just read unless the test says what she had. */
  const make = async (
    home: Awaited<ReturnType<typeof workspace>>,
    grantee: string,
    expectedRevision?: number,
    current: () => Promise<boolean> = async () => true,
  ) => {
    const named = expectedRevision ?? (await revisionOf(home));
    return home.access.createGrant(
      home.directory.get('alice')!,
      home.plan,
      {
        grantee: `team:${grantee}`,
        permissions: ['use'],
        expiresAt: null,
        expectedRevision: named,
      },
      current,
    );
  };
  const revisionOf = async (home: Awaited<ReturnType<typeof workspace>>) => {
    const listed = await read(home);
    return listed.revision;
  };
  const grantsOf = async (home: Awaited<ReturnType<typeof workspace>>) => {
    const listed = await read(home);
    return listed.grants;
  };

  test('of two grants made from one reading, the second is made after reading again', async () => {
    const home = await workspace();
    const made = await Promise.allSettled([make(home, 'bob', 0), make(home, 'carol', 0)]);
    expect(made.map((result) => result.status).toSorted()).toEqual(['fulfilled', 'rejected']);
    const { grants } = await read(home);
    await make(home, grants[0]!.grantee === 'team:bob' ? 'carol' : 'bob');
    expect(await grantsOf(home)).toHaveLength(2);
  });

  test('writes the grant as it was asked for, whatever the caller does with its input', async () => {
    const home = await workspace();
    const input = {
      grantee: 'team:bob',
      permissions: ['view'] as ('use' | 'view')[],
      expiresAt: null,
      expectedRevision: null,
    };
    const writing = home.access.createGrant(await alice(home), home.plan, input, async () => true);
    input.grantee = 'team:carol';
    input.permissions.push('use');
    expect(await writing).toMatchObject({ grantee: 'team:bob', permissions: ['view'] });
  });

  test('a revocation that lands during a replacement is not undone', async () => {
    const home = await workspace();
    const first = await make(home, 'bob');
    const judged = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let asked = 0;
    const replacing = home.access.createGrant(
      await alice(home),
      home.plan,
      {
        grantee: 'team:bob',
        permissions: ['view'],
        expiresAt: null,
        expectedRevision: first.revision,
      },
      async () => {
        asked += 1;
        if (asked === 1) {
          judged.resolve();
          await release.promise;
        }
        return true;
      },
    );
    await judged.promise;
    await home.access.revokeGrant(await alice(home), home.plan, 'team:bob', async () => true);
    release.resolve();
    expect(await rejectionOf(replacing)).toMatchObject({ code: 'conflict' });
    expect(await home.access.mayUse(home.plan, 'team:bob')).toBe(false);
  });

  test.each(['before', 'after'] as const)(
    'a write that fails %s it lands is safe to repeat',
    async (step) => {
      const home = await workspace();
      home.fault.write = step;
      await rejectionOf(make(home, 'bob'));
      await make(home, 'bob');
      expect(await grantsOf(home)).toHaveLength(1);

      home.fault.write = step;
      await rejectionOf(
        home.access.revokeGrant(await alice(home), home.plan, 'team:bob', async () => true),
      );
      await home.access.revokeGrant(await alice(home), home.plan, 'team:bob', async () => true);
      expect(await home.access.mayUse(home.plan, 'team:bob')).toBe(false);

      await make(home, 'bob');
      home.fault.write = step;
      await rejectionOf(home.access.end(home.directory.get('alice'), home.plan));
      await home.access.end(home.directory.get('alice'), home.plan);
      await home.access.claim(home.plan, 'team:alice');
      expect(await home.access.mayUse(home.plan, 'team:bob')).toBe(false);
    },
  );

  test('a disconnect takes no grant until the next sign-in, which revives none', async () => {
    const home = await workspace();
    await make(home, 'bob');
    await home.access.end(home.directory.get('alice'), home.plan);
    expect(await rejectionOf(make(home, 'carol', 1))).toMatchObject({ code: 'unknown' });
    await home.access.claim(home.plan, 'team:alice');
    expect(await grantsOf(home)).toEqual([]);
  });

  test('a grant names a current person other than the holder', async () => {
    const home = await workspace();
    for (const grantee of ['alice', 'machine', 'stranger'])
      expect(await rejectionOf(make(home, grantee)), grantee).toMatchObject({
        code: 'unknown-member',
      });
  });

  test('a session that changes during a grant writes nothing', async () => {
    const home = await workspace();
    home.fault.writes = 0;
    expect(await rejectionOf(make(home, 'bob', 0, async () => false))).toMatchObject({
      code: 'identity-changed',
    });
    expect(home.fault.writes).toBe(0);
  });

  test.each([
    ['workspace', { workspaceId: 'workspace-2' }],
    ['actor', { actorId: 'another' }],
    ['owner', { owner: 'team:carol' }],
    ['membership', { membershipRevision: 'r2' }],
  ])('a read whose %s changes before the answer is discarded', async (_name, change) => {
    const home = await workspace();
    const served = serve(home);
    // Every identification after the request's first answers the change.
    served.session.after = () => {
      served.session.after = undefined;
      home.directory.set('alice', { ...home.directory.get('alice')!, ...change });
    };
    // The list still answers the shared key after any of them, so only the re-check refuses it.
    const read = await served.call('alice', 'GET', '/host/connections');
    expect(read.status).toBe(403);
    expect(read.text).not.toContain(home.key);
  });

  test('a request the host’s guards refuse reaches nothing', async () => {
    const home = await workspace();
    const served = serve(home, {
      refuseWrites: () => new Response('refused', { status: 418 }),
    });
    home.fault.writes = 0;
    expect(await served.call('alice', 'POST', '/host/chatgpt/sign-in')).toMatchObject({
      status: 418,
    });
    expect(served.effects).toEqual({ signIns: 0, signOuts: 0, providerDisconnects: 0, cancels: 0 });
    expect(home.fault.writes).toBe(0);
  });

  test.each([
    ['DELETE', ''],
    ['POST', '/authorize'],
  ])(
    'a membership that changes during a %s%s request signs nothing in or out',
    async (method, suffix) => {
      const home = await workspace();
      const served = serve(home);
      served.session.after = () => {
        served.session.after = undefined;
        home.directory.set('alice', { ...home.directory.get('alice')!, membershipRevision: 'r2' });
      };
      const path = `/host/connections/${home.plan}${suffix}`;
      expect(await served.call('alice', method, path)).toMatchObject({ status: 403 });
      expect(served.effects).toEqual({
        signIns: 0,
        signOuts: 0,
        providerDisconnects: 0,
        cancels: 0,
      });
    },
  );

  test('a session that changes during a revocation writes nothing', async () => {
    const home = await workspace();
    await make(home, 'bob');
    home.fault.writes = 0;
    expect(
      await rejectionOf(
        home.access.revokeGrant(await alice(home), home.plan, 'team:bob', async () => false),
      ),
    ).toMatchObject({ code: 'identity-changed' });
    expect(home.fault.writes).toBe(0);
  });

  test('a plan taken while its settings are read is not answered', async () => {
    const home = await workspace();
    home.directory.delete('alice');
    const served = serve(home);
    served.session.reading = () => home.access.claim(home.plan, 'team:bob');
    expect(await served.call('admin', 'GET', '/host/chatgpt')).toMatchObject({
      text: '{"available":true,"pending":false,"signedIn":false,"models":[]}',
    });
  });

  test('a plan lost by its holder while its settings are read is not answered', async () => {
    const home = await workspace();
    const served = serve(home);
    served.session.reading = () => home.access.claim(home.plan, 'team:bob');
    expect(await served.call('alice', 'GET', '/host/chatgpt')).toMatchObject({
      text: '{"available":true,"pending":false,"signedIn":false,"models":[]}',
    });
  });

  test('a plan taken by its reader mid-read is not answered with what was read before', async () => {
    const home = await workspace();
    const served = serve(home);
    served.session.reading = () => home.access.claim(home.plan, 'team:bob');
    expect(await served.call('bob', 'GET', '/host/chatgpt')).toMatchObject({
      text: '{"available":true,"pending":false,"signedIn":false,"models":[]}',
    });
  });

  test('a disconnected plan is told to no one but who disconnected it', async () => {
    const home = await workspace();
    const served = serve(home);
    const at = `/host/connections/${home.plan}`;
    await home.access.end(home.directory.get('alice'), home.plan);
    for (const actor of ['admin', 'bob']) {
      expect(await served.call(actor, 'GET', at), actor).toMatchObject({ status: 404 });
      const listed = await served.call(actor, 'GET', '/host/connections');
      expect(listed.text).not.toContain(home.plan);
    }
    // Disconnecting it answers as for a plan nobody signed in.
    expect(await served.call('admin', 'DELETE', at)).toMatchObject({ status: 404 });
    expect(served.effects.signOuts).toBe(0);
    // Alice repeats her own disconnect, whose sign-out may not have happened.
    expect(await served.call('alice', 'DELETE', at)).toMatchObject({ status: 200 });
    expect(served.effects.signOuts).toBe(1);
  });

  test.each([
    ['damaged', { version: 1, sequence: 0, owners: [], grants: [], extra: true }],
    ['newer', { version: 2, grants: 'anything' }],
  ])('a %s record grants nothing and is left as it is', async (_name, value) => {
    const home = await workspace();
    const held = await home.store.read(home.sharingKey);
    await home.store.write(home.sharingKey, value, held?.revision);
    home.fault.writes = 0;
    expect(await rejectionOf(make(home, 'bob'))).toMatchObject({ code: 'unreadable' });
    expect(await rejectionOf(home.access.claim(home.plan, 'team:bob'))).toMatchObject({
      code: 'unreadable',
    });
    expect(
      await rejectionOf(home.access.end(home.directory.get('alice'), home.plan)),
    ).toMatchObject({
      code: 'unreadable',
    });
    expect(await rejectionOf(home.access.mayUse(home.plan, 'team:alice'))).toMatchObject({
      code: 'unreadable',
    });
    const served = serve(home);
    expect(await served.call('alice', 'GET', '/host/connections')).toMatchObject({ status: 503 });
    expect(home.fault.writes).toBe(0);
    expect(await stored(home)).toEqual(value);
  });

  test('holds identities and permissions, and no reference, key or address', async () => {
    const home = await workspace();
    await make(home, 'bob');
    expect(JSON.stringify(await stored(home))).not.toContain(CANARY);
    expect(Object.keys((await stored(home)) as object)).toEqual([
      'version',
      'sequence',
      'owners',
      'grants',
    ]);
  });

  test('a failed write answers without the cause’s text', async () => {
    const home = await workspace();
    const served = serve(home);
    home.fault.write = 'before';
    const failed = await served.call(
      'alice',
      'POST',
      `/host/connections/${home.plan}/grants`,
      grant('bob'),
    );
    expect(failed.status).toBe(500);
  });

  test('refuses a grant request it cannot read', async () => {
    const home = await workspace();
    const served = serve(home);
    const at = `/host/connections/${home.plan}/grants`;
    for (const body of [{}, grant('bob', []), { ...grant('bob'), owner: 'team:carol' }, 'text'])
      expect(await served.call('alice', 'POST', at, body)).toMatchObject({ status: 400 });
  });
});
