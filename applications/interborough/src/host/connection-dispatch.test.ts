/**
 * COR-3235: whether a run may spend the plan in a workspace with members, judged by the gate the
 * host hands the plan: everyone who shaped the run must be a person who may use the plan now. The
 * real gate over the real sealed store; who shaped a run is what Bureau would answer.
 */
import type { Bureau, WorkspaceMembership } from '@lostgradient/bureau';
import { generateEncryptionKey } from '@lostgradient/cryptography';
import {
  createSealedCredentialStore,
  type SealedCredentialStore,
} from '@lostgradient/model-connections/credential-store';
import { createFakeRecordStore } from '@lostgradient/model-connections/credential-store/testing';
import { createConnectionRegistry } from '@lostgradient/model-connections/sign-in-store';
import { describe, expect, test } from 'bun:test';

import type { ChatgptPlan } from './chatgpt-plan.ts';
import { createHostConnections } from './connection-host.ts';
import { PLAN_CONNECTION_SOURCE } from './home-credentials.ts';

type RunContributors = Awaited<ReturnType<Bureau['contributorsOf']>>;

const WORKSPACE = 'workspace-1';
const HOME = 'anonymous:local';
const RUN = 'run-1';

const member = (actorId: string, actorKind: WorkspaceMembership['actorKind'] = 'user') =>
  ({
    version: 1,
    workspaceId: WORKSPACE,
    actorId,
    actorKind,
    owner: `team:${actorId}`,
    membershipRevision: 'revision-1',
    capabilities: ['workspace:use'],
  }) satisfies WorkspaceMembership;

const known = (...people: string[]) =>
  ({ known: true, people: people.map((name) => `team:${name}`) }) satisfies RunContributors;

/** The reads the judgment makes, each of which a test may hold open. */
type Read = 'contributors' | 'chat' | 'owner' | 'member' | 'record';

async function home() {
  const directory = new Map(
    [member('alice'), member('bob'), member('carol'), member('robot', 'service')].map((entry) => [
      entry.owner,
      entry,
    ]),
  );
  const run: { owner: string | undefined; shaped: RunContributors | Error; chat: RunContributors } =
    { owner: 'team:alice', shaped: known('alice'), chat: known() };
  // One read is held open after it has its answer, so the answer it gives is the old one.
  const held: { read?: Read | undefined; reached: () => void; release: Promise<void> } = {
    reached: () => undefined,
    release: Promise.resolve(),
  };
  const answer = async <Value>(read: Read, value: Value): Promise<Value> => {
    if (held.read !== read) return value;
    held.read = undefined;
    held.reached();
    await held.release;
    return value;
  };
  const sealed = createSealedCredentialStore({
    records: createFakeRecordStore('versioned').records,
    keys: { current: await generateEncryptionKey() },
    workspaceId: WORKSPACE,
  });
  const store: SealedCredentialStore = {
    ...sealed,
    read: async (key) => answer('record', await sealed.read(key)),
  };
  const registry = createConnectionRegistry({
    store: sealed,
    workspaceId: WORKSPACE,
    ownerId: HOME,
    audience: 'deployment-1',
  });
  const connections = createHostConnections({
    credentials: { registry, sharingStore: store },
    workspaceId: WORKSPACE,
    shared: true,
    directory: () => ({
      workspaceId: WORKSPACE,
      resolveMembership: async () => null,
      resolveOwnerMembership: async (owner) => answer('member', directory.get(owner) ?? null),
    }),
    runOwner: async () => answer('owner', run.owner),
    contributorsOf: async () => {
      const { shaped } = run;
      if (shaped instanceof Error) throw shaped;
      return answer('contributors', shaped);
    },
    contributorsOfContext: async () => answer('chat', run.chat),
    recordRunRefusal: () => undefined,
    plan: () => ({}) as ChatgptPlan,
  });
  const { connection } = await registry.ensure(PLAN_CONNECTION_SOURCE);
  const planId = connection.id;
  await connections.access.claim(planId, 'team:alice');
  const alice = member('alice');
  const grant = (name: string) =>
    connections.access.createGrant(
      alice,
      planId,
      { grantee: `team:${name}`, permissions: ['use'], expiresAt: null, expectedRevision: null },
      async () => true,
    );
  const revoke = (name: string) =>
    connections.access.revokeGrant(alice, planId, `team:${name}`, async () => true);
  const mayUse = (runId: string | undefined = RUN) => connections.planOptions.mayUse!(runId);

  /** The judgment with `change` landing while its first `read` is held open. */
  const during = async (read: Read, change: () => unknown): Promise<boolean> => {
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    Object.assign(held, { read, reached: reached.resolve, release: release.promise });
    const judged = mayUse();
    await reached.promise;
    await change();
    release.resolve();
    return judged;
  };
  return { directory, run, grant, revoke, mayUse, during, connections };
}

describe('a run in a workspace with members', () => {
  test('uses the plan when everyone who shaped it may', async () => {
    const shared = await home();
    expect(await shared.mayUse()).toBe(true);
    await shared.grant('bob');
    shared.run.shaped = known('alice', 'bob');
    expect(await shared.mayUse()).toBe(true);
    shared.run.owner = 'team:bob';
    expect(await shared.mayUse()).toBe(true);
  });

  test('does not when any one of them may not', async () => {
    const shared = await home();
    await shared.grant('bob');
    const refused: [string, () => void][] = [
      ['nobody knows who', () => (shared.run.shaped = { known: false })],
      ['nobody is named', () => (shared.run.shaped = known())],
      ['the record cannot be read', () => (shared.run.shaped = new Error('unreadable'))],
      ['no owner is recorded', () => (shared.run.owner = undefined)],
      ['the owner holds no grant', () => (shared.run.owner = 'team:carol')],
      ['one of them holds no grant', () => (shared.run.shaped = known('alice', 'carol'))],
      ['one of them is no member', () => (shared.run.shaped = known('alice', 'mallory'))],
      ['one of them is a service', () => (shared.run.shaped = known('alice', 'robot'))],
    ];
    for (const [why, change] of refused) {
      Object.assign(shared.run, { owner: 'team:alice', shaped: known('alice') });
      expect(await shared.mayUse(), why).toBe(true);
      change();
      expect(await shared.mayUse().catch(() => false), why).toBe(false);
    }
    Object.assign(shared.run, { owner: 'team:alice', shaped: known('alice') });
    expect(await shared.connections.planOptions.mayUse!(undefined)).toBe(false);
  });

  test('judges everyone who shaped the chat with everyone who shaped the run', async () => {
    const shared = await home();
    await shared.grant('bob');
    // A run with no chat answers with nobody, and is judged on its own record.
    expect(await shared.mayUse()).toBe(true);
    shared.run.chat = known('alice', 'bob');
    expect(await shared.mayUse()).toBe(true);
    shared.run.chat = known('carol');
    expect(await shared.mayUse()).toBe(false);
    shared.run.chat = { known: false };
    expect(await shared.mayUse()).toBe(false);
    // The chat's people never stand in for the run's.
    Object.assign(shared.run, { shaped: known(), chat: known('alice') });
    expect(await shared.mayUse()).toBe(false);
  });

  test('sees someone write in the chat while the judgment is under way', async () => {
    const shared = await home();
    expect(await shared.mayUse()).toBe(true);
    expect(await shared.during('chat', () => (shared.run.chat = known('carol')))).toBe(false);
  });

  // A person is any member who is not a service: the home's local operator is one.
  test('uses it for the local operator only with a grant', async () => {
    const shared = await home();
    shared.directory.set('team:local', member('local', 'local'));
    shared.run.shaped = known('alice', 'local');
    expect(await shared.mayUse()).toBe(false);
    await shared.grant('local');
    expect(await shared.mayUse()).toBe(true);
  });

  test('does not through a service that holds a grant, or whose grant was revoked', async () => {
    const shared = await home();
    await shared.grant('bob');
    shared.run.shaped = known('alice', 'bob');
    expect(await shared.mayUse()).toBe(true);
    shared.directory.set('team:bob', member('bob', 'service'));
    expect(await shared.mayUse()).toBe(false);
    shared.directory.set('team:bob', member('bob'));
    await shared.revoke('bob');
    expect(await shared.mayUse()).toBe(false);
  });

  const outsider = (shared: Awaited<ReturnType<typeof home>>) => () => {
    shared.run.shaped = known('alice', 'carol');
  };
  test.each([
    ['contributors', outsider],
    ['owner', outsider],
    ['member', (shared) => () => shared.directory.delete('team:alice')],
    ['record', (shared) => () => shared.revoke('bob')],
  ] satisfies [Read, (shared: Awaited<ReturnType<typeof home>>) => () => unknown][])(
    'sees a change that lands while the %s read is under way',
    async (read, change) => {
      const shared = await home();
      await shared.grant('bob');
      shared.run.shaped = known('alice', 'bob');
      expect(await shared.mayUse()).toBe(true);
      expect(await shared.during(read, change(shared))).toBe(false);
    },
  );

  test('takes nobody at all as no permission', async () => {
    const shared = await home();
    const { access } = shared.connections;
    const [plan] = await access.list(member('alice'));
    expect(await access.mayAllUse(plan!.id, ['team:alice'])).toBe(true);
    expect(await access.mayAllUse(plan!.id, [])).toBe(false);
  });

  test('says why only to an owner who may use the plan', async () => {
    const shared = await home();
    const why = () => shared.connections.planOptions.refusalMessage!(RUN);
    expect(await why()).toContain('can’t be used for this run');
    shared.run.owner = 'team:carol';
    expect(await why()).toBeUndefined();
  });
});
