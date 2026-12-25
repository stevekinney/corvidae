/**
 * COR-3235: how the host takes the plan's disconnect in turn with the record of who signed in, and
 * what a sharing record it cannot read holds up. The real gate over the real sealed store, with a
 * plan whose status and sign-out the test controls.
 */
import {
  createOperationHandler,
  principalFromApiKey,
  type Principal,
} from '@lostgradient/backchannel';
import type { WorkspaceMembership } from '@lostgradient/bureau';
import { generateEncryptionKey } from '@lostgradient/cryptography';
import {
  createSealedCredentialStore,
  credentialKeyOf,
} from '@lostgradient/model-connections/credential-store';
import { createFakeRecordStore } from '@lostgradient/model-connections/credential-store/testing';
import { createConnectionRegistry } from '@lostgradient/model-connections/sign-in-store';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { quietFor } from '@lostgradient/testing/wait-until';
import { describe, expect, test } from 'bun:test';

import type { ChatgptPlan } from './chatgpt-plan.ts';
import { createHostConnections } from './connection-host.ts';
import { PLAN_CONNECTION_SOURCE } from './home-credentials.ts';

const WORKSPACE = 'workspace-1';
const HOME = 'anonymous:local';

const person = (actorId: string, capabilities: WorkspaceMembership['capabilities']) =>
  ({
    version: 1,
    workspaceId: WORKSPACE,
    actorId,
    actorKind: 'user',
    owner: `team:${actorId}`,
    membershipRevision: 'revision-1',
    capabilities,
  }) satisfies WorkspaceMembership;

const members = [
  person('admin', ['workspace:use', 'workspace:manage']),
  person('other-admin', ['workspace:use', 'workspace:manage']),
  person('bob', ['workspace:use']),
];

async function host(shared = true) {
  const keys = { current: await generateEncryptionKey() };
  const store = createSealedCredentialStore({
    records: createFakeRecordStore('versioned').records,
    keys,
    workspaceId: WORKSPACE,
  });
  const registry = createConnectionRegistry({
    store,
    workspaceId: WORKSPACE,
    ownerId: HOME,
    audience: 'deployment-1',
  });
  const effects = { signOuts: 0, accountReads: 0 };
  const signingOut: { hold: (() => Promise<void>) | undefined } = { hold: undefined };
  /** Holds the next sign-in's start, as the account does while another exchange is under way. */
  const signingIn: { hold: (() => Promise<void>) | undefined; started: number } = {
    hold: undefined,
    started: 0,
  };
  const plan = {
    status: () => {
      effects.accountReads += 1;
      return Promise.resolve({ available: true, pending: false, signedIn: true, models: [] });
    },
    attemptStatus: () =>
      Promise.resolve({ available: true, pending: false, signedIn: false, models: [] }),
    startSignIn: async () => {
      const attemptId = `attempt-${(signingIn.started += 1)}`;
      await signingIn.hold?.();
      return { attemptId, authorizationUrl: 'https://auth.example.test/authorize' };
    },
    signInPage: () => null,
    cancelSignIn: () => Promise.resolve(),
  } satisfies Partial<ChatgptPlan>;
  /** How the next sign-out ends, when not by clearing the credential. */
  const failing: { next: 'throws' | 'keeps-credential' | undefined } = { next: undefined };
  const signOut = async () => {
    await signingOut.hold?.();
    effects.signOuts += 1;
    const next = failing.next;
    failing.next = undefined;
    if (next === 'throws') throw new Error('the sign-out failed');
    return next === 'keeps-credential'
      ? { clearedLocally: false, revocation: 'not_confirmed' as const }
      : { clearedLocally: true, revocation: 'confirmed' as const };
  };
  /** The connection operation `name` of the plan, as `actor` calls it. */
  const operate = async (actor: WorkspaceMembership, name: 'authorize' | 'disconnect') => {
    await registry.ensure(PLAN_CONNECTION_SOURCE);
    const operations = createOperationHandler({
      operations: connections.operations(),
      host: {},
      authenticate: async () => ({
        method: 'api-key',
        principal: {
          ...principalFromApiKey({ subject: actor.owner, scopes: [] }),
          workspace: actor,
        },
      }),
    });
    const answered = await operations(
      new Request('http://127.0.0.1/jsonrpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: `interborough.connections.${name}`,
          params: { connectionId: registry.idOf(PLAN_CONNECTION_SOURCE) },
        }),
      }),
    );
    return (await answered.json()) as { result?: unknown; error?: unknown };
  };
  const disconnect = (actor: WorkspaceMembership) => operate(actor, 'disconnect');
  /** Runs after each read the gate makes of the sealed record, before the reader goes on. */
  const reading: { after: (() => Promise<void>) | undefined } = { after: undefined };
  const sharingStore: typeof store = {
    ...store,
    read: async (key) => {
      const value = await store.read(key);
      await reading.after?.();
      return value;
    },
  };
  const connections = createHostConnections({
    credentials: { registry, sharingStore },
    workspaceId: WORKSPACE,
    shared,
    directory: () => ({
      workspaceId: WORKSPACE,
      resolveMembership: async () => null,
      resolveOwnerMembership: async (owner) =>
        members.find((member) => member.owner === owner) ?? null,
    }),
    runOwner: async () => undefined,
    contributorsOf: async () => ({ known: false }),
    contributorsOfContext: async () => ({ known: false }),
    recordRunRefusal: () => undefined,
    plan: () => plan as unknown as ChatgptPlan,
  });
  const routes = connections.routes({
    authority: {
      authenticate: async (request) => {
        const workspace = members.find(
          (member) => member.actorId === request.headers.get('x-actor'),
        );
        return {
          method: 'api-key',
          principal: { workspace },
        } as unknown as Awaited<
          ReturnType<Parameters<typeof connections.routes>[0]['authority']['authenticate']>
        >;
      },
    },
    signOut,
    disconnectProvider: async () => undefined,
    refuse: () => undefined,
    refuseWrites: () => undefined,
  }) as unknown as Record<string, Record<string, (request: Request) => Promise<Response>>>;
  const remove = async (actor: string) => {
    const response = await routes['/host/chatgpt']!['DELETE']!(
      new Request('http://127.0.0.1/host/chatgpt', {
        method: 'DELETE',
        headers: { 'x-actor': actor },
      }),
    );
    return response.status;
  };
  const sharingKey = credentialKeyOf({
    ownerId: HOME,
    workspaceId: WORKSPACE,
    provider: 'connection-sharing',
    connectionId: 'sharing',
  });
  const record = async () => {
    const stored = await store.read(sharingKey);
    return stored?.value;
  };
  const read = async (actor: string) => {
    const response = await routes['/host/chatgpt']!['GET']!(
      new Request('http://127.0.0.1/host/chatgpt', { headers: { 'x-actor': actor } }),
    );
    return response.json() as Promise<{ signedIn: boolean }>;
  };
  const askToSignIn = (actor: string) =>
    routes['/host/chatgpt/sign-in']!['POST']!(
      new Request('http://127.0.0.1/host/chatgpt/sign-in', {
        method: 'POST',
        headers: { 'x-actor': actor },
      }),
    );
  const signIn = async (actor: string) => {
    const response = await askToSignIn(actor);
    expect(response.status).toBe(200);
    return ((await response.json()) as { attemptId: string }).attemptId;
  };
  /** The connection operation `authorize` of the plan, as `actor` calls it. */
  const authorize = async (actor: WorkspaceMembership) =>
    operate(actor, 'authorize') as Promise<{ result?: { attemptId: string }; error?: unknown }>;
  const complete = (attemptId: string) =>
    connections.planOptions.onSignedIn!(attemptId, async () => true);
  return {
    connections,
    store,
    sharingKey,
    record,
    effects,
    signingOut,
    signingIn,
    signIn,
    askToSignIn,
    authorize,
    reading,
    complete,
    remove,
    read,
    failing,
    disconnect,
  };
}

const caller = (actorId: string) =>
  ({
    method: 'api-key',
    workspace: members.find((member) => member.actorId === actorId),
  }) as unknown as Principal;

const rows = {
  providers: [{ name: 'chatgpt' }],
  models: [{ provider: 'chatgpt', model: 'gpt-5' }],
};

describe('what is withheld from a caller', () => {
  test('is nothing on a home with one person', async () => {
    const home = await host(false);
    expect(await home.connections.hiddenModels(caller('bob'))).toBeUndefined();
    const request = new Request('http://127.0.0.1/host/providers');
    const authority = { authenticate: () => Promise.reject(new Error('unasked')) };
    expect(await home.connections.providersSeenBy(request, rows, authority)).toBe(rows);
  });

  test('is the plan when the sharing record cannot be read', async () => {
    const home = await host();
    await home.store.write(home.sharingKey, { version: 2 }, undefined);
    const hides = await home.connections.hiddenModels(caller('admin'));
    expect(hides?.({ provider: 'chatgpt' })).toBe(true);
  });
});

describe('the plan’s status', () => {
  test('reads no account for a caller who does not hold the plan', async () => {
    const home = await host();
    await home.connections.planOptions.onSignedIn!('attempt-1', async () => true);
    expect(await home.read('admin')).toMatchObject({ signedIn: false });
    expect(home.effects.accountReads).toBe(0);
  });
});

describe('a sign-in that finishes late', () => {
  /** Another administrator's sign-in, asked for while nobody held the plan and begun after. */
  async function started(
    home: Awaited<ReturnType<typeof host>>,
    meanwhile: () => Promise<unknown>,
  ) {
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    home.signingIn.hold = async () => {
      home.signingIn.hold = undefined;
      reached.resolve();
      await release.promise;
    };
    const starting = home.signIn('other-admin');
    await reached.promise;
    await meanwhile();
    release.resolve();
    return starting;
  }

  test('is refused once someone else holds the plan, and changes nothing', async () => {
    const home = await host();
    const holder = await home.signIn('admin');
    const late = await started(home, () => home.complete(holder));
    const before = await home.record();
    expect(before).toMatchObject({ owners: [{ owner: 'team:admin', ended: false }] });

    expect(await rejectionOf(home.complete(late))).toMatchObject({ code: 'conflict' });
    expect(await home.record()).toEqual(before);
  });

  test('is refused when the plan was held and disconnected since it started', async () => {
    const home = await host();
    const holder = await home.signIn('admin');
    const late = await started(home, async () => {
      await home.complete(holder);
      expect(await home.remove('admin')).toBe(200);
    });
    const before = await home.record();

    expect(await rejectionOf(home.complete(late))).toMatchObject({ code: 'conflict' });
    expect(await home.record()).toEqual(before);
  });

  test('is refused when the holder signed back in since it started', async () => {
    const home = await host();
    await home.complete(await home.signIn('admin'));
    expect(await home.remove('admin')).toBe(200);
    const late = await started(home, async () => home.complete(await home.signIn('admin')));
    const before = await home.record();

    expect(await rejectionOf(home.complete(late))).toMatchObject({ code: 'conflict' });
    expect(await home.record()).toEqual(before);
  });

  test('is accepted when nobody has held the plan since it started', async () => {
    const home = await host();
    const late = await started(home, async () => undefined);
    await home.complete(late);
    expect(await home.record()).toMatchObject({ owners: [{ owner: 'team:other-admin' }] });
  });

  /** Asks for `other-admin`'s sign-in: the attempt begun, or `undefined` when refused. */
  const asked = {
    route: async (home: Awaited<ReturnType<typeof host>>) => {
      const response = await home.askToSignIn('other-admin');
      if (response.status !== 200) return undefined;
      return ((await response.json()) as { attemptId: string }).attemptId;
    },
    operation: async (home: Awaited<ReturnType<typeof host>>) => {
      const answered = await home.authorize(members[1]!);
      return answered.result?.attemptId;
    },
  };

  test.each(['route', 'operation'] as const)(
    'through the %s takes the plan over at no moment of being asked for',
    async (through) => {
      let held = 0;
      // `admin`'s sign-in lands after the first read of the record the request makes, then after
      // the second, and so on until the request makes no more.
      for (let landing = 1; landing <= held + 1; landing += 1) {
        const home = await host();
        const holder = await home.signIn('admin');
        let reads = 0;
        home.reading.after = async () => {
          if ((reads += 1) !== landing) return;
          home.reading.after = undefined;
          await home.complete(holder);
        };
        const late = await asked[through](home);
        const landed = reads >= landing;
        home.reading.after = undefined;
        if (!landed) break;
        held = landing;
        if (late !== undefined) {
          expect(await rejectionOf(home.complete(late))).toMatchObject({ code: 'conflict' });
        }
        expect(await home.record()).toMatchObject({ owners: [{ owner: 'team:admin' }] });
      }
      expect(held).toBeGreaterThanOrEqual(2);
    },
  );

  test.each(['route', 'operation'] as const)(
    'through the %s is refused when the plan was already held',
    async (through) => {
      const home = await host();
      await home.complete(await home.signIn('admin'));
      expect(await asked[through](home)).toBeUndefined();
    },
  );
});

describe('the plan’s disconnect', () => {
  test('takes its turn before a sign-in that lands during it, which is then not recorded', async () => {
    const home = await host();
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    home.signingOut.hold = async () => {
      reached.resolve();
      await release.promise;
    };
    const removing = home.remove('admin');
    await reached.promise;
    const before = await home.record();
    const asked: number[] = [];
    // The sign-in saved its credential after the grants ended: the sign-out under way removes it.
    const claiming = home.connections.planOptions.onSignedIn!('attempt-1', async () => {
      asked.push(home.effects.signOuts);
      return home.effects.signOuts === 0;
    });
    // The sign-in reads the records before it asks: give it the time to ask if nothing holds it.
    await quietFor(50);
    expect(asked).toEqual([]);
    release.resolve();
    expect(await removing).toBe(200);
    expect(await rejectionOf(claiming)).toMatchObject({ code: 'ended' });
    expect(asked).toEqual([1]);
    expect(await home.record()).toEqual(before);
  });

  test.each(['throws', 'keeps-credential'] as const)(
    'that %s can be asked again by a holder who is no longer an administrator',
    async (failure) => {
      const home = await host();
      await home.complete(await home.signIn('admin'));
      home.failing.next = failure;
      // The first try ends the grants and leaves the credential.
      const first = await home.disconnect(members[0]!);
      expect(home.effects.signOuts, JSON.stringify(first)).toBe(1);

      const demoted = person('admin', ['workspace:use']);
      const before = members.splice(0, 1, demoted);
      try {
        const retried = await home.disconnect(demoted);
        expect(retried.result, JSON.stringify(retried)).toEqual({ disconnected: true });
        expect(home.effects.signOuts).toBe(2);
      } finally {
        members.splice(0, 1, ...before);
      }
    },
  );

  test('records a sign-in whose credential is still held', async () => {
    const home = await host();
    await home.connections.planOptions.onSignedIn!('attempt-1', async () => true);
    expect(await home.record()).toMatchObject({ owners: [{ owner: HOME, ended: false }] });
  });

  test.each([
    ['damaged', { version: 1, sequence: 0, owners: [], grants: [], extra: true }],
    ['newer', { version: 2, grants: 'anything' }],
  ])(
    'removes the credential over a %s record for an administrator, and leaves the record',
    async (_name, value) => {
      const home = await host();
      await home.store.write(home.sharingKey, value, undefined);
      expect(await home.remove('bob')).toBe(503);
      expect(home.effects.signOuts).toBe(0);
      expect(await home.remove('admin')).toBe(200);
      expect(home.effects.signOuts).toBe(1);
      expect(await home.record()).toEqual(value);
      // Sharing stays refused.
      expect(
        await rejectionOf(home.connections.planOptions.onSignedIn!('attempt-1', async () => true)),
      ).toMatchObject({ code: 'unreadable' });
    },
  );

  test('removes the credential over an unreadable record on a one-person home', async () => {
    const home = await host(false);
    await home.store.write(home.sharingKey, { version: 2 }, undefined);
    expect(await home.remove('admin')).toBe(200);
    expect(home.effects.signOuts).toBe(1);
  });
});
