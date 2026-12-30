/**
 * COR-3682 — who may loosen approvals on a saved tool source, over the host's own routes and
 * authority: a signed-in person may, on a one-person host and on a shared one. An administrator's
 * key and a connected app's token are answered 403, and nothing is written. They may keep approvals
 * as they are and make them stricter.
 */
import type { AuthenticatedPrincipal, WorkspaceIdentity } from '@lostgradient/backchannel';
import { APPROVAL_LOOSENING_MESSAGE } from '@lostgradient/bureau';
import { MemoryStorage } from '@lostgradient/storage';
import { afterEach, describe, expect, test } from 'bun:test';

import { createHostAuthority } from './host-authority.ts';
import { createToolListingMemory } from './tool-listing-memory.ts';
import { type NamedTool, toolsNamedBy } from './tool-source-agents.ts';
import { createToolSourceManager, type ToolSourceManager } from './tool-source-manager.ts';
import { keysOf, memoryHome } from './tool-source-memory-home.test-support.ts';
import { toolSourceRoutes } from './tool-source-routes.ts';
import { petsDocument } from './tool-source-servers.test-support.ts';
import { localWorkspaceMembership } from './workspace-principal.ts';

const managers: ToolSourceManager[] = [];
afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.close();
});

const WORKSPACE = 'fixture-workspace';
const NOT_SIGNED_IN = ['api-key', 'connector-token'] as const;
const SIGNED_IN = ['browser-session', 'unauthenticated-local'] as const;
type Method = (typeof NOT_SIGNED_IN)[number] | (typeof SIGNED_IN)[number];

const administrator: WorkspaceIdentity = {
  version: 1,
  workspaceId: WORKSPACE,
  actorId: 'administrator',
  owner: 'owner:administrator',
  actorKind: 'user',
  membershipRevision: '1',
  capabilities: ['workspace:use', 'workspace:manage'],
};

/** `list-pets` asks never by default, `create-pet` on changes, and `delete-pet` always. */
const pets = (changes: object = {}) => ({
  id: 'pets',
  kind: 'openapi',
  specification: { type: 'document', document: petsDocument },
  baseUrl: 'http://127.0.0.1:9/',
  ...changes,
});

type Settings = Readonly<Record<string, object>>;

/**
 * The routes of a host whose administrator calls them by each of the four methods, and whose agents
 * name the tools in `named`.
 */
async function open(named: readonly NamedTool[] = []) {
  const home = memoryHome();
  const manager = createToolSourceManager({
    bungalow: home.bungalow,
    keys: await keysOf(),
    audit: async () => {},
    origin: () => 'http://127.0.0.1:1',
    namedTools: async () => named,
    listings: createToolListingMemory(new MemoryStorage(), () => 0),
  });
  managers.push(manager);
  const authority = await createHostAuthority(
    { workspaceId: WORKSPACE, resolveMembership: async () => administrator },
    undefined,
    false,
    {
      matches: () => true,
      authenticate: async (request) => {
        const method = request.headers.get('x-method') as Method;
        const principal = {
          method,
          subject: 'administrator',
          scopes: new Set(),
          claims: undefined,
          hasScope: () => false,
        } as unknown as AuthenticatedPrincipal;
        return { method, principal };
      },
    },
  );
  // A one-person host, whose one caller presents no credential.
  const local = await createHostAuthority(localWorkspaceMembership(WORKSPACE), undefined, true);
  const routes = toolSourceRoutes(manager, () => undefined, {
    mutation: (request, input) =>
      (request.headers.get('x-method') === 'unauthenticated-local' ? local : authority).mutation(
        request,
        input,
      ),
  });
  const revision = async () => {
    const snapshot = await home.bungalow.readConfiguration();
    return snapshot.revision;
  };

  /** One request as the administrator signed in by `method`, at the revision that stands. */
  async function send(
    method: Method,
    way: 'save' | 'remove' | 'tools',
    body: object = {},
    replay: { readonly operationId?: string; readonly expectedRevision?: string | null } = {},
  ): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
    const request = Object.assign(
      new Request('http://127.0.0.1/host/tool-sources/pets', {
        method: way === 'remove' ? 'DELETE' : 'PUT',
        headers: { 'x-method': method },
        body: JSON.stringify({
          operationId: crypto.randomUUID(),
          expectedRevision: await revision(),
          ...replay,
          ...body,
        }),
      }),
      { params: { id: 'pets' } },
    ) as never;
    const response = await (way === 'tools'
      ? routes['/host/tool-sources/:id/tools'].PUT(request)
      : way === 'remove'
        ? routes['/host/tool-sources/:id'].DELETE(request)
        : routes['/host/tool-sources/:id'].PUT(request));
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  }

  return {
    home,
    manager,
    send,
    revision,
    /** Saves the source with `tools`, and lists its tools once, as a person who adds one does. */
    async saved(tools?: Settings) {
      const saving = await send('browser-session', 'save', {
        source: pets(),
        ...(tools === undefined ? {} : { tools }),
      });
      expect(saving.status).toBe(200);
      expect(await manager.test('pets')).toMatchObject({ outcome: 'listed' });
    },
    /** Everything a refused request could have left behind. */
    state: () =>
      JSON.stringify([
        home.state.configuration,
        home.state.secretWrites,
        [...home.state.secrets],
        [...home.state.versions],
      ]),
  };
}

const never = { approval: 'never' };
const always = { approval: 'always' };

/** One request that loosens approvals, the source it starts from, and one that does not loosen it. */
const WAYS = [
  {
    way: 'saving a source',
    kind: 'save',
    held: undefined,
    looser: { source: pets(), tools: { 'create-pet': never } },
    allowed: { source: pets(), tools: { 'create-pet': always } },
  },
  {
    way: 'removing a source',
    kind: 'remove',
    held: { 'create-pet': always },
    looser: {},
    allowed: undefined,
  },
  {
    way: 'settings per tool',
    kind: 'tools',
    held: { 'list-pets': never },
    looser: { tools: { 'create-pet': never } },
    allowed: { tools: { 'create-pet': always } },
  },
] as const;

const changed = { status: 200, body: { changed: true } };
const refused = {
  status: 403,
  body: { error: 'forbidden', message: APPROVAL_LOOSENING_MESSAGE },
};

describe('loosening approvals on a tool source (COR-3682)', () => {
  for (const { way, kind, held, looser, allowed } of WAYS) {
    describe(way, () => {
      test.each(SIGNED_IN)('is refused to a key and an app, and works for %s', async (method) => {
        const host = await open();
        await host.saved(held);
        const before = host.state();
        for (const caller of NOT_SIGNED_IN) {
          expect(await host.send(caller, kind, looser)).toMatchObject(refused);
          expect(host.state()).toBe(before);
        }
        expect(await host.send(method, kind, looser)).toMatchObject({
          status: 200,
          body: { changed: true },
        });
      });

      if (allowed === undefined) return;
      test.each(NOT_SIGNED_IN)('may be made stricter by %s', async (caller) => {
        const host = await open();
        await host.saved(held);
        expect(await host.send(caller, kind, allowed)).toMatchObject({
          status: 200,
          body: { changed: true },
        });
      });
    });
  }

  test('a key saves a new source and removes it, at the defaults of its tools', async () => {
    const host = await open();
    expect(await host.send('api-key', 'save', { source: pets() })).toMatchObject(changed);
    expect(await host.send('api-key', 'remove')).toMatchObject(changed);
  });

  test('a new source with a level that cannot be compared is refused to a key', async () => {
    const host = await open();
    const saving = { source: pets(), tools: { 'create-pet': never } };
    expect(await host.send('api-key', 'save', saving)).toMatchObject(refused);
    expect(host.state()).toBe(JSON.stringify([undefined, 0, [], []]));
  });

  test('a key changes everything else on a source with loose settings', async () => {
    const host = await open();
    await host.saved({ 'delete-pet': never });
    const relabeled = await host.send('api-key', 'save', { source: pets(), name: 'Pets' });
    expect(relabeled).toMatchObject({ status: 200, body: { changed: true } });
    const secrets = { tools: { 'delete-pet': { acceptsSecrets: true } } };
    expect(await host.send('api-key', 'tools', secrets)).toMatchObject(changed);
    expect(await host.send('api-key', 'remove')).toMatchObject(changed);
  });

  test('a mixed request is refused as a whole', async () => {
    const host = await open();
    await host.saved();
    const before = host.state();
    const tools = { 'create-pet': always, 'delete-pet': { approval: 'on-changes' } };
    expect(await host.send('api-key', 'tools', { tools })).toMatchObject(refused);
    expect(await host.send('api-key', 'save', { source: pets(), name: 'P', tools })).toMatchObject(
      refused,
    );
    expect(host.state()).toBe(before);
  });

  test('a level given back to the tier is judged by the level the tier gives', async () => {
    const host = await open();
    await host.saved({ 'create-pet': always, 'list-pets': never });
    const cleared = (name: string) => ({ tools: { [name]: { approval: null } } });
    expect(await host.send('api-key', 'tools', cleared('create-pet'))).toMatchObject(refused);
    expect(await host.send('api-key', 'tools', cleared('list-pets'))).toMatchObject(changed);
  });

  test('a tool turned on is judged by the level it has while it is off', async () => {
    const host = await open();
    await host.saved({
      'create-pet': { enabled: false },
      'delete-pet': { enabled: false, approval: 'always' },
    });
    const on = { tools: { 'create-pet': { enabled: true } } };
    expect(await host.send('api-key', 'tools', on)).toMatchObject(changed);
    const loosened = { tools: { 'delete-pet': { enabled: true, approval: 'never' } } };
    expect(await host.send('api-key', 'tools', loosened)).toMatchObject(refused);
  });

  test('a source that comes to stand for other tools cannot be compared', async () => {
    const host = await open();
    await host.saved();
    for (const source of [
      pets({ baseUrl: 'http://127.0.0.1:10/' }),
      pets({ namePrefix: 'other-' }),
      pets({ specification: { type: 'document', document: { ...petsDocument, paths: {} } } }),
    ]) {
      expect(await host.send('api-key', 'save', { source })).toMatchObject(refused);
    }
    const fewer = pets({ allowOperations: ['listPets'] });
    expect(await host.send('api-key', 'save', { source: fewer })).toMatchObject(changed);
  });

  test('approvals that changed since they were read are a conflict', async () => {
    const host = await open();
    await host.saved({ 'create-pet': never });
    const expectedRevision = await host.revision();
    await host.send('browser-session', 'tools', { tools: { 'create-pet': always } });
    const before = host.state();
    const saves = [
      await host.send('api-key', 'tools', { tools: { 'create-pet': never } }, { expectedRevision }),
      await host.send(
        'api-key',
        'save',
        { source: pets(), tools: { 'create-pet': never } },
        { expectedRevision },
      ),
      await host.send('api-key', 'remove', {}, { expectedRevision }),
    ];
    expect(saves.map(({ status }) => status)).toEqual([409, 409, 409]);
    expect(host.state()).toBe(before);
  });

  test.each([
    ['save', undefined, { source: pets(), tools: { 'create-pet': never } }],
    ['remove', { 'create-pet': always }, {}],
  ] as const)(
    'a %s that a person’s request prepared is judged again for whoever retries it',
    async (way, held, body) => {
      const host = await open();
      await host.saved(held);
      const replay = { operationId: 'interrupted', expectedRevision: await host.revision() };
      const { secretProvider } = host.home.bungalow;
      const { transitionOperation } = secretProvider;
      // Stopped once the write is prepared, before the configuration is written.
      Object.assign(secretProvider, {
        transitionOperation: () => Promise.reject(new Error('interrupted')),
      });
      const interrupted = await host.send('browser-session', way, body, replay);
      expect(interrupted.status).toBe(503);
      Object.assign(secretProvider, { transitionOperation });
      const before = host.state();
      for (const caller of NOT_SIGNED_IN) {
        expect(await host.send(caller, way, body, replay)).toMatchObject(refused);
        expect(host.state()).toBe(before);
      }
      expect(await host.send('browser-session', way, body, replay)).toMatchObject({ status: 200 });
    },
  );

  test('a retry of a save a key made is answered as the save it repeats', async () => {
    const host = await open();
    const replay = { operationId: 'save-once', expectedRevision: await host.revision() };
    const save = () => host.send('api-key', 'save', { source: pets() }, replay);
    expect(await save()).toMatchObject({ status: 200, body: { changed: true } });
    expect(await save()).toMatchObject({ status: 200, body: { changed: false } });
  });
});

describe('a source that is removed and added again (COR-3682)', () => {
  const other = pets({ baseUrl: 'http://127.0.0.1:10/' });
  const removed = async (named: readonly NamedTool[]) => {
    const host = await open(named);
    await host.saved();
    expect(await host.send('api-key', 'remove')).toMatchObject(changed);
    return host;
  };

  test.each([undefined, 'never', 'on-changes'] as const)(
    'stands for the same tools for a key, while an agent names one at %s',
    async (level) => {
      const host = await removed([{ tool: 'pets__delete-pet', level }]);
      const before = host.state();
      for (const caller of NOT_SIGNED_IN) {
        expect(await host.send(caller, 'save', { source: other })).toMatchObject(refused);
        expect(host.state()).toBe(before);
      }
      expect(await host.send('api-key', 'save', { source: pets() })).toMatchObject(changed);
    },
  );

  test('stands for any tools for a signed-in person', async () => {
    const host = await removed([{ tool: 'pets__delete-pet', level: 'never' }]);
    expect(await host.send('browser-session', 'save', { source: other })).toMatchObject(changed);
  });

  test('stands for any tools for a key when every tool an agent names always asks', async () => {
    const named: NamedTool[] = [
      { tool: 'pets__delete-pet@1.0.0', level: 'always' },
      { tool: 'pets__list-pets', level: 'blocked' },
    ];
    const host = await removed(named);
    expect(await host.send('api-key', 'save', { source: other })).toMatchObject(changed);
    const saved = await removed([{ tool: 'pets__create-pet', level: undefined }]);
    const saving = { source: other, tools: { 'create-pet': always } };
    expect(await saved.send('api-key', 'save', saving)).toMatchObject(changed);
  });

  test('stands for any tools for a key when no agent names one of them', async () => {
    const host = await removed([{ tool: 'petshop__list-pets', level: 'never' }]);
    expect(await host.send('api-key', 'save', { source: other })).toMatchObject(changed);
  });
});

describe('the levels saved for the tools of sources (COR-3682)', () => {
  test('are the ones a person picked, else the ones their tiers have', async () => {
    const host = await open();
    await host.saved({ 'create-pet': always });
    const levels = await host.manager.savedToolApprovals();
    expect(
      ['pets__list-pets', 'pets__create-pet', 'pets__delete-pet', 'issue-refund'].map(levels),
    ).toEqual(['never', 'always', 'always', undefined]);
  });

  test('cannot be read for a tool the host has not listed, unless one is picked', async () => {
    const host = await open();
    const tools = { 'create-pet': { approval: 'on-changes' } };
    await host.send('browser-session', 'save', { source: pets(), tools });
    const levels = await host.manager.savedToolApprovals();
    expect(['pets__create-pet', 'pets__list-pets'].map(levels)).toEqual(['on-changes', 'unknown']);
  });
});

test('the tools agents name are read from their files and from their overrides (COR-3682)', async () => {
  const listing = (id: string, source: 'file' | 'code') => ({ id, name: id, source });
  const read = toolsNamedBy({
    list: () => [listing('writer', 'file'), listing('broken', 'file'), listing('helper', 'code')],
    detail: async (id: string) =>
      id === 'writer'
        ? { definition: { tools: ['pets__a', 'pets__b'], approvals: { pets__b: 'never' } } }
        : { definition: null },
    overrides: {
      saved: async () => ({ tools: ['pets__c'], approvals: { pets__d: 'always' } }),
    },
  } as unknown as Parameters<typeof toolsNamedBy>[0]);
  expect(await read()).toEqual([
    { tool: 'pets__a', level: undefined },
    { tool: 'pets__b', level: 'never' },
    { tool: 'pets__c', level: undefined },
    { tool: 'pets__d', level: 'always' },
  ]);
});
