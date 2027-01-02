/**
 * COR-1526 — `bureau.agents.definitions.*` and `bureau.agents.catalog` over a real Bureau and its
 * handler: the owner predicate and the operator scopes on every operation (a black-box test with
 * several principals, over the exported list so a later operation is covered without editing
 * it), each operation's results and typed faults, the audit trail, and the A2A opt-in.
 */
import { readFile } from 'node:fs/promises';

import { EventType } from '@ag-ui/core';
import { projectDescriptor, type BackendDescriptor } from '@lostgradient/operative';
import { afterEach, describe, expect, it } from 'bun:test';

import { MemoryStorage } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { createMemoryAssetStorage } from '../../assets/storage';
import { createBureau } from '../../create-bureau.ts';
import { runTask } from '../../test';
import {
  agentFileText,
  KNOWN_MODEL,
  OTHER_MODEL,
} from '../../testing/agent-file-fixtures.test-support.ts';
import { createVendorCatalog } from '../../testing/vendor-catalog.test-support';
import { versionedPlugin } from '../../testing/versioned-plugin-agent.test-support.ts';
import { runAgentInput, startRequest } from '../ag-ui-fixtures.test-support.ts';
import { readAgUiStream, typesOf } from '../ag-ui-stream.test-support.ts';
import { BUREAU_SCOPES } from '../bureau-scopes.ts';
import { BUREAU_HANDLER_OPERATIONS, createBureauHandler } from '../create-bureau-handler.ts';
import type { WorkspaceMembershipOptions } from '../workspace-principal.ts';
import {
  callAs,
  DEFINITION,
  disposeServed,
  listOf,
  ownerPath,
  seed,
  serve,
  serveWithExclusiveRename,
} from './agent-definitions-fixtures.test-support.ts';
import { bureauAgentDefinitionsOperations } from './agent-definitions-operations.ts';
import { rpc } from './management-fixtures.test-support.ts';

afterEach(disposeServed);

describe('the operations list', () => {
  it('serves the thirteen agent definition operations, with their scopes registered', () => {
    expect(bureauAgentDefinitionsOperations.map((operation) => operation.name)).toEqual([
      'bureau.agents.definitions.create',
      'bureau.agents.definitions.update',
      'bureau.agents.definitions.addreference',
      'bureau.agents.definitions.rename',
      'bureau.agents.definitions.delete',
      'bureau.agents.definitions.duplicate',
      'bureau.agents.definitions.get',
      'bureau.agents.definitions.list',
      'bureau.agents.definitions.revisions',
      'bureau.agents.catalog',
      'bureau.agents.versions.list',
      'bureau.agents.versions.restore',
      'bureau.agents.try',
    ]);
    expect(BUREAU_SCOPES).toContain('bureau.agents:read');
    expect(BUREAU_SCOPES).toContain('bureau.agents:write');
    for (const operation of bureauAgentDefinitionsOperations) {
      expect(BUREAU_HANDLER_OPERATIONS).toContain(operation);
    }
  });
});

describe('unavailable plugin agent visibility (COR-2023)', () => {
  it('keeps a hidden disabled plugin agent hidden in the definitions listing', async () => {
    const served = await serve({
      overrides: {
        plugins: [
          versionedPlugin({
            version: '1.0.0',
            visibility: 'hidden',
            generate: async () => ({ content: 'echoed', toolCalls: [] }),
          }),
        ],
        pluginConfiguration: { p: { enabled: false } },
      },
    });
    await served.bureau.plugins.ready();

    const listed = await callAs(served.owner, 'bureau.agents.definitions.list', {});
    const hidden = listOf(listed, 'agents').find((agent) => agent['id'] === 'p:echo');

    expect(hidden).toMatchObject({ state: 'unavailable', visibility: 'hidden' });
  });
});

type Call = {
  readonly method: string;
  readonly params: (hash: string) => unknown;
  readonly scope: 'read' | 'write';
  /** How a caller who may not use the operation is refused. */
  readonly denial: 'not-found' | 'empty-page' | 'forbidden';
};

const CALLS: readonly Call[] = [
  {
    method: 'bureau.agents.try',
    params: () => ({ definition: DEFINITION, message: 'hello' }),
    scope: 'write',
    denial: 'forbidden',
  },
  {
    method: 'bureau.agents.definitions.get',
    params: () => ({ id: 'researcher' }),
    scope: 'read',
    denial: 'not-found',
  },
  {
    method: 'bureau.agents.definitions.list',
    params: () => ({}),
    scope: 'read',
    denial: 'empty-page',
  },
  {
    method: 'bureau.agents.definitions.revisions',
    params: () => ({ id: 'researcher' }),
    scope: 'read',
    denial: 'not-found',
  },
  { method: 'bureau.agents.catalog', params: () => ({}), scope: 'read', denial: 'forbidden' },
  {
    method: 'bureau.agents.versions.list',
    params: () => ({ id: 'researcher' }),
    scope: 'read',
    denial: 'not-found',
  },
  {
    method: 'bureau.agents.versions.restore',
    params: (hash) => ({ id: 'researcher', revision: 1, expectedHash: hash }),
    scope: 'write',
    denial: 'not-found',
  },
  {
    method: 'bureau.agents.definitions.create',
    params: () => ({ id: 'another', definition: DEFINITION }),
    scope: 'write',
    denial: 'forbidden',
  },
  {
    method: 'bureau.agents.definitions.update',
    params: (hash) => ({
      id: 'researcher',
      expectedHash: hash,
      definition: { ...DEFINITION, name: 'Renamed' },
    }),
    scope: 'write',
    denial: 'not-found',
  },
  {
    method: 'bureau.agents.definitions.addreference',
    params: (hash) => ({
      id: 'researcher',
      expectedHash: hash,
      name: 'guide.txt',
      content: 'Shared guide',
    }),
    scope: 'write',
    denial: 'not-found',
  },
  {
    method: 'bureau.agents.definitions.rename',
    params: (hash) => ({ id: 'researcher', to: 'renamed-researcher', expectedHash: hash }),
    scope: 'write',
    denial: 'not-found',
  },
  {
    method: 'bureau.agents.definitions.delete',
    params: (hash) => ({ id: 'researcher', expectedHash: hash }),
    scope: 'write',
    denial: 'not-found',
  },
];

describe('the owner predicate, with several principals', () => {
  it('covers every operation the module exports', () => {
    // `duplicate` addresses a plugin's agent, which this file's Bureau has none of: its own file
    // (`agent-definitions-duplicate.test.ts`) covers its scope and its faults over a plugin layer.
    expect(CALLS.map((call) => call.method).toSorted()).toEqual(
      bureauAgentDefinitionsOperations
        .map((operation) => operation.name)
        .filter((name) => name !== 'bureau.agents.definitions.duplicate')
        .toSorted(),
    );
  });

  for (const call of CALLS) {
    describe(call.method, () => {
      const serveOperation =
        call.method === 'bureau.agents.definitions.rename' ? serveWithExclusiveRename : serve;

      it('answers a caller who owns nothing and holds no scope as if no such agent existed, and changes nothing', async () => {
        const served = await serveOperation();
        const hash = await seed(served);
        const before = await readFile(ownerPath(served), 'utf8');
        const response = await rpc(served.keyed, call.method, call.params(hash), 'alice-key');
        if (call.denial === 'empty-page') {
          expect(response.error).toBeUndefined();
          expect(response.result?.['agents']).toEqual([]);
          expect(response.result?.['nextOffset']).toBeNull();
        } else {
          expect(response.error?.data?.httpStatus).toBe(call.denial === 'forbidden' ? 403 : 404);
          expect(response.result).toBeUndefined();
        }
        expect(await readFile(ownerPath(served), 'utf8')).toBe(before);
        expect(served.bureau.agents.list().map((listing) => listing.id)).toEqual([
          'alpha',
          'researcher',
        ]);
        expect(
          await served.bureau.internals.auditTrail?.query({ runId: 'agent:researcher' }),
        ).toEqual([]);
      });

      it(`is served to the operator scope for ${call.scope}, and not to the other scope`, async () => {
        const served = await serveOperation();
        const hash = await seed(served);
        const allowedKey = call.scope === 'read' ? 'agents-reader-key' : 'agents-writer-key';
        const deniedKey = call.scope === 'read' ? 'agents-writer-key' : 'agents-reader-key';
        const denied = await rpc(served.keyed, call.method, call.params(hash), deniedKey);
        if (call.denial === 'empty-page') {
          expect(denied.result?.['agents']).toEqual([]);
        } else {
          expect(denied.error?.data?.httpStatus).toBe(call.denial === 'forbidden' ? 403 : 404);
        }
        const allowed = await rpc(served.keyed, call.method, call.params(hash), allowedKey);
        expect(allowed.error).toBeUndefined();
        expect(allowed.result).toBeDefined();
      });

      it('is served to the owner of the deployment’s agents with no scope at all', async () => {
        const served = await serveOperation();
        const hash = await seed(served);
        const response = await callAs(served.owner, call.method, call.params(hash));
        expect(response.error).toBeUndefined();
        expect(response.result).toBeDefined();
      });

      it('is served to an operator who holds every Bureau scope', async () => {
        const served = await serveOperation();
        const hash = await seed(served);
        const response = await rpc(served.keyed, call.method, call.params(hash), 'operator-key');
        expect(response.error).toBeUndefined();
      });
    });
  }

  it('lets an operator list, read, and command another principal’s agents, and nobody else', async () => {
    const served = await serve();
    const hash = await seed(served);
    const listed = await rpc(served.keyed, 'bureau.agents.definitions.list', {}, 'operator-key');
    expect(listOf(listed, 'agents').map((entry) => entry['id'])).toEqual(['alpha', 'researcher']);
    const got = await rpc(
      served.keyed,
      'bureau.agents.definitions.get',
      { id: 'researcher' },
      'operator-key',
    );
    expect(got.result).toMatchObject({ id: 'researcher', hash, owner: 'anonymous:local' });
    const updated = await rpc(
      served.keyed,
      'bureau.agents.definitions.update',
      { id: 'researcher', expectedHash: hash, definition: { ...DEFINITION, a2a: true } },
      'operator-key',
    );
    expect(updated.error).toBeUndefined();
    // Neither of two principals without a scope sees it, however the other fared.
    for (const key of ['alice-key', 'bob-key']) {
      const denied = await rpc(
        served.keyed,
        'bureau.agents.definitions.get',
        { id: 'researcher' },
        key,
      );
      expect(denied.error?.data?.httpStatus).toBe(404);
    }
  });

  it('answers an identifier the same way whether or not the agent exists, to a caller who may not see it', async () => {
    const served = await serve();
    await seed(served);
    const real = await rpc(
      served.keyed,
      'bureau.agents.definitions.get',
      { id: 'researcher' },
      'alice-key',
    );
    const random = await rpc(
      served.keyed,
      'bureau.agents.definitions.get',
      { id: 'no-such-agent' },
      'alice-key',
    );
    expect(real.error?.data?.httpStatus).toBe(404);
    expect(JSON.stringify(real).replaceAll('researcher', '<id>')).toBe(
      JSON.stringify(random).replaceAll('no-such-agent', '<id>'),
    );
  });
});

describe('results', () => {
  it('lets workspace members read shared definitions and administrators edit them', async () => {
    const workspace: WorkspaceMembershipOptions = {
      workspaceId: 'workspace-a',
      resolveMembership: async ({ subject }) => ({
        version: 1,
        workspaceId: 'workspace-a',
        actorId: subject ?? 'unknown',
        actorKind: 'user' as const,
        owner: `api-key:${subject ?? 'unknown'}`,
        membershipRevision: 'revision-1',
        capabilities: ['workspace:use', 'workspace:manage'] as const,
      }),
    };
    const served = await serve({ overrides: { workspace } });
    const created = await callAs(served.owner, 'bureau.agents.definitions.create', {
      id: 'shared-writer',
      definition: DEFINITION,
    });
    const listed = await rpc(served.keyed, 'bureau.agents.definitions.list', {}, 'alice-key');
    expect(listOf(listed, 'agents').map((agent) => agent['id'])).toContain('shared-writer');
    const updated = await rpc(
      served.keyed,
      'bureau.agents.definitions.update',
      { id: 'shared-writer', expectedHash: created.result?.['hash'], definition: DEFINITION },
      'operator-key',
    );
    expect(updated.error).toBeUndefined();
  });

  it('creates a file a person could write by hand, and reads it back with its hash and state', async () => {
    const served = await serve();
    const created = await callAs(served.owner, 'bureau.agents.definitions.create', {
      id: 'writer',
      definition: DEFINITION,
    });
    expect(created.result?.['id']).toBe('writer');
    const text = await readFile(ownerPath(served, 'writer'), 'utf8');
    expect(text).toContain('model: anthropic/claude-opus-5-5');
    expect(text).toContain('a2a: false');
    expect(text.endsWith('Write well.\n')).toBe(true);

    const got = await callAs(served.owner, 'bureau.agents.definitions.get', { id: 'writer' });
    expect(got.result).toMatchObject({
      id: 'writer',
      source: 'file',
      state: 'ready',
      name: 'Writer',
      description: 'Writes things',
      a2a: false,
      owner: 'anonymous:local',
      hash: created.result?.['hash'],
      problem: null,
      text,
      definition: {
        name: 'Writer',
        description: 'Writes things',
        model: KNOWN_MODEL,
        tools: ['lookup-order'],
        card: [],
        a2a: false,
        instructions: 'Write well.\n',
      },
    });
    // The agent is in the catalog, and runs, before the call returned.
    expect(served.bureau.agents.find('writer')).toBeDefined();
  });

  it('lists code-defined agents first, then files by identifier, with their state and hash, and pages', async () => {
    const served = await serve();
    await served.put('b-agent.md', agentFileText({ model: KNOWN_MODEL }));
    await served.put('a-agent.md', agentFileText({ model: KNOWN_MODEL }));
    await served.put('broken.md', agentFileText({ model: 'anthropic/none' }));
    await served.bureau.agents.refresh();
    const all = await callAs(served.owner, 'bureau.agents.definitions.list', {});
    expect(
      listOf(all, 'agents').map((entry) => [entry['id'], entry['source'], entry['state']]),
    ).toEqual([
      ['alpha', 'code', 'ready'],
      ['a-agent', 'file', 'ready'],
      ['b-agent', 'file', 'ready'],
      ['broken', 'file', 'invalid'],
    ]);
    const broken = listOf(all, 'agents').find((entry) => entry['id'] === 'broken');
    expect(broken).toMatchObject({
      hash: served.hashOf('broken'),
      problem: { code: 'unknown-model' },
    });
    expect(listOf(all, 'agents')[0]).toMatchObject({ hash: null, problem: null });
    expect(listOf(all, 'agents')[0]).not.toHaveProperty('visibility');

    const first = await callAs(served.owner, 'bureau.agents.definitions.list', { limit: 3 });
    expect(listOf(first, 'agents').length).toBe(3);
    expect(first.result?.['nextOffset']).toBe(3);
    const second = await callAs(served.owner, 'bureau.agents.definitions.list', {
      limit: 3,
      offset: 3,
    });
    expect(listOf(second, 'agents').map((entry) => entry['id'])).toEqual(['broken']);
    expect(second.result?.['nextOffset']).toBeNull();
  });

  it('reads an invalid file with its problem, its hash, and its exact text', async () => {
    const served = await serve();
    const text = agentFileText({ model: 'anthropic/none', owner: 'me' }, 'Body.\n');
    await served.put('broken.md', text);
    await served.bureau.agents.refresh();
    const got = await callAs(served.owner, 'bureau.agents.definitions.get', { id: 'broken' });
    expect(got.result).toMatchObject({
      state: 'invalid',
      text,
      hash: served.hashOf('broken'),
      problem: { code: 'unknown-model' },
    });
    // The frontmatter parsed, so the definition is shown beside the reason it cannot run.
    expect(got.result?.['definition']).toMatchObject({ model: 'anthropic/none' });
  });

  it('reads a code-defined agent, with no hash, text, or definition', async () => {
    const served = await serve();
    const got = await callAs(served.owner, 'bureau.agents.definitions.get', { id: 'alpha' });
    expect(got.result).toMatchObject({
      id: 'alpha',
      source: 'code',
      state: 'ready',
      hash: null,
      text: null,
      definition: null,
      owner: 'anonymous:local',
    });
  });

  it('updates a definition, keeps the keys Bureau does not know and the agent’s A2A opt-in', async () => {
    const served = await serve();
    await served.put(
      'researcher.md',
      '---\nname: Researcher\nmodel: anthropic/claude-opus-5-5\na2a: true\ncreated: 2026-10-18\n---\nOriginal.\n',
    );
    await served.bureau.agents.refresh();
    const hash = served.hashOf('researcher');
    const updated = await callAs(served.owner, 'bureau.agents.definitions.update', {
      id: 'researcher',
      expectedHash: hash,
      definition: { model: OTHER_MODEL, name: 'Researcher', instructions: 'Rewritten.\n' },
    });
    expect(updated.error).toBeUndefined();
    const text = await readFile(ownerPath(served), 'utf8');
    expect(text).toContain('created: 2026-10-18');
    expect(text).toContain('a2a: true');
    expect(text).toContain(`model: ${OTHER_MODEL}`);
    expect(text.endsWith('Rewritten.\n')).toBe(true);
    expect(updated.result?.['hash']).toBe(served.hashOf('researcher'));
    const afterwards = await callAs(served.owner, 'bureau.agents.definitions.get', {
      id: 'researcher',
    });
    expect(afterwards.result).toMatchObject({ a2a: true });
  });

  it('takes the definition a read answers back as an update, with approvals added (COR-1913)', async () => {
    const served = await serve();
    const hash = await seed(served);
    const read = await callAs(served.owner, 'bureau.agents.definitions.get', { id: 'researcher' });
    const definition = read.result?.['definition'] as Record<string, unknown>;

    const updated = await callAs(served.owner, 'bureau.agents.definitions.update', {
      id: 'researcher',
      expectedHash: hash,
      definition: { ...definition, approvals: { 'lookup-order': 'never' } },
    });

    expect(updated.error).toBeUndefined();
    const afterwards = await callAs(served.owner, 'bureau.agents.definitions.get', {
      id: 'researcher',
    });
    expect(afterwards.result?.['definition']).toMatchObject({
      tools: ['lookup-order'],
      approvals: { 'lookup-order': 'never' },
    });
    const refused = await callAs(served.owner, 'bureau.agents.definitions.update', {
      id: 'researcher',
      expectedHash: served.hashOf('researcher'),
      definition: { ...definition, approvals: { ghost: 'never' } },
    });
    expect(refused.error?.data).toMatchObject({ reason: 'unknown-approval-tool' });
  });

  it('takes the definition a read answers back as an update, with a limits.cost.chat and limits.tools added (COR-1915)', async () => {
    const served = await serve();
    const hash = await seed(served);
    const read = await callAs(served.owner, 'bureau.agents.definitions.get', { id: 'researcher' });
    const definition = read.result?.['definition'] as Record<string, unknown>;
    expect(definition['limits']).toEqual({ steps: null, cost: null, tools: null });

    const updated = await callAs(served.owner, 'bureau.agents.definitions.update', {
      id: 'researcher',
      expectedHash: hash,
      definition: {
        ...definition,
        limits: { cost: { run: 1, chat: 5 }, tools: { calls: 3, seconds: 60 } },
      },
    });

    expect(updated.error).toBeUndefined();
    const afterwards = await callAs(served.owner, 'bureau.agents.definitions.get', {
      id: 'researcher',
    });
    expect(afterwards.result?.['definition']).toMatchObject({
      limits: { cost: { run: 1, chat: 5 }, tools: { calls: 3, seconds: 60 } },
    });
    const refused = await callAs(served.owner, 'bureau.agents.definitions.update', {
      id: 'researcher',
      expectedHash: served.hashOf('researcher'),
      definition: { ...definition, limits: { tools: {} } },
    });
    expect(refused.error).toBeDefined();
  });

  it('keeps the limits an update leaves out of limits, and removes the one it sets to null (COR-2138)', async () => {
    const served = await serve();
    const hash = await seed(served);
    const read = await callAs(served.owner, 'bureau.agents.definitions.get', { id: 'researcher' });
    const definition = read.result?.['definition'] as Record<string, unknown>;
    const first = await callAs(served.owner, 'bureau.agents.definitions.update', {
      id: 'researcher',
      expectedHash: hash,
      definition: {
        ...definition,
        limits: { steps: 9, cost: { run: 1 }, tools: { calls: 3 } },
      },
    });
    expect(first.error).toBeUndefined();

    const second = await callAs(served.owner, 'bureau.agents.definitions.update', {
      id: 'researcher',
      expectedHash: first.result?.['hash'],
      definition: { ...definition, limits: { cost: { run: 2 }, tools: null } },
    });
    expect(second.error).toBeUndefined();
    const afterwards = await callAs(served.owner, 'bureau.agents.definitions.get', {
      id: 'researcher',
    });
    expect(afterwards.result?.['definition']).toMatchObject({
      limits: { steps: 9, cost: { run: 2 }, tools: null },
    });

    const third = await callAs(served.owner, 'bureau.agents.definitions.update', {
      id: 'researcher',
      expectedHash: second.result?.['hash'],
      definition: { ...definition, limits: null },
    });
    expect(third.error).toBeUndefined();
    const cleared = await callAs(served.owner, 'bureau.agents.definitions.get', {
      id: 'researcher',
    });
    expect(cleared.result?.['definition']).toMatchObject({
      limits: { steps: null, cost: null, tools: null },
    });
  });

  it('refuses the old limit keys and field names on a write (COR-2138)', async () => {
    const served = await serve();
    for (const limit of [
      { stepLimit: 5 },
      { costBudget: { perRunUsd: 1 } },
      { toolBudget: { maxCalls: 1 } },
      { limits: { cost: { perRunUsd: 1 } } },
      { limits: { tools: { maxDurationSeconds: 1 } } },
    ]) {
      const response = await callAs(served.owner, 'bureau.agents.definitions.create', {
        id: 'strict',
        definition: { ...DEFINITION, ...limit },
      });
      expect([JSON.stringify(limit), response.error?.data?.httpStatus]).toEqual([
        JSON.stringify(limit),
        400,
      ]);
    }
  });

  it('writes nothing for an update that changes nothing, and returns the same hash', async () => {
    const served = await serve();
    const hash = await seed(served);
    const before = await readFile(ownerPath(served), 'utf8');
    const same = await callAs(served.owner, 'bureau.agents.definitions.update', {
      id: 'researcher',
      expectedHash: hash,
      definition: {
        name: 'Researcher',
        model: KNOWN_MODEL,
        tools: ['lookup-order'],
        instructions: 'You are careful.\n',
      },
    });
    expect(same.result?.['hash']).toBe(hash);
    expect(await readFile(ownerPath(served), 'utf8')).toBe(before);
    expect(await served.bureau.internals.auditTrail?.query({ runId: 'agent:researcher' })).toEqual(
      [],
    );
  });

  it('writes an update over the revision it names, and refuses it over any later one of the same content (COR-3748)', async () => {
    const served = await serve();
    const expectedHash = await seed(served);
    const detail = await callAs(served.owner, 'bureau.agents.definitions.get', {
      id: 'researcher',
    });
    const expectedRevision = detail.result?.['savedRevision'];
    expect(expectedRevision).toBe(1);
    const update = (hash: unknown, revision: unknown, instructions: string) =>
      callAs(served.owner, 'bureau.agents.definitions.update', {
        id: 'researcher',
        expectedHash: hash,
        expectedRevision: revision,
        definition: { ...DEFINITION, instructions },
      });

    const first = await update(expectedHash, expectedRevision, 'Another.\n');
    expect(first.result).toMatchObject({ savedRevision: 2 });
    const hash = first.result?.['hash'];
    const second = await update(hash, 2, 'A third.\n');
    const back = await update(second.result?.['hash'], 3, 'Another.\n');
    expect(back.result).toMatchObject({ hash, savedRevision: 4 });

    const refused = await update(hash, 2, 'A third.\n');
    expect(refused.error?.data).toMatchObject({
      httpStatus: 409,
      expectedRevision: hash,
      currentRevision: hash,
    });
  });

  it('lists the revisions that have run, newest first, each with the definition it ran', async () => {
    const served = await serve();
    const first = await seed(served);
    const updated = await callAs(served.owner, 'bureau.agents.definitions.update', {
      id: 'researcher',
      expectedHash: first,
      definition: { name: 'Researcher', model: KNOWN_MODEL, instructions: 'Second.\n' },
    });
    // A revision saved and never run is not listed.
    expect(
      listOf(
        await callAs(served.owner, 'bureau.agents.definitions.revisions', { id: 'researcher' }),
        'revisions',
      ).length,
    ).toBe(1);
    await runTask(served.bureau, 'researcher', 'again');
    const revisions = listOf(
      await callAs(served.owner, 'bureau.agents.definitions.revisions', { id: 'researcher' }),
      'revisions',
    );
    expect(revisions.map((revision) => revision['hash'])).toEqual([
      updated.result?.['hash'],
      first,
    ]);
    expect(revisions[0]?.['definition']).toMatchObject({ instructions: 'Second.\n', tools: [] });
    expect(revisions[1]?.['definition']).toMatchObject({
      instructions: 'You are careful.\n',
      tools: ['lookup-order'],
    });
  });

  it('answers revisions for a code-defined agent with none, and for an unknown identifier with NotFound', async () => {
    const served = await serve();
    const code = await callAs(served.owner, 'bureau.agents.definitions.revisions', {
      id: 'alpha',
    });
    expect(code.result?.['revisions']).toEqual([]);
    const unknown = await callAs(served.owner, 'bureau.agents.definitions.revisions', {
      id: 'nobody',
    });
    expect(unknown.error?.data?.httpStatus).toBe(404);
  });
});

describe('the A2A opt-in', () => {
  it('sets a2a in the frontmatter and keeps the comment, the unknown keys, and the body', async () => {
    const served = await serve();
    await served.put(
      'researcher.md',
      '---\nmodel: anthropic/claude-opus-5-5\n# a comment\ncreated: 2026-10-18\n---\n  Body kept.\n',
    );
    await served.bureau.agents.refresh();
    const hash = served.hashOf('researcher');
    const definition = { model: KNOWN_MODEL, instructions: '  Body kept.\n' };
    const optedIn = await callAs(served.owner, 'bureau.agents.definitions.update', {
      id: 'researcher',
      expectedHash: hash,
      definition: { ...definition, a2a: true },
    });
    expect(optedIn.error).toBeUndefined();
    expect(await readFile(ownerPath(served), 'utf8')).toBe(
      '---\nmodel: anthropic/claude-opus-5-5\n# a comment\ncreated: 2026-10-18\na2a: true\n---\n  Body kept.\n',
    );
    expect(optedIn.result?.['hash']).toBe(served.hashOf('researcher'));

    const optedOut = await callAs(served.owner, 'bureau.agents.definitions.update', {
      id: 'researcher',
      expectedHash: optedIn.result?.['hash'],
      definition: { ...definition, a2a: false },
    });
    expect(optedOut.error).toBeUndefined();
    expect(await readFile(ownerPath(served), 'utf8')).toBe(
      '---\nmodel: anthropic/claude-opus-5-5\n# a comment\ncreated: 2026-10-18\na2a: false\n---\n  Body kept.\n',
    );
  });

  it('keeps an opt-in an update leaves out, and audits only the writes that changed the file', async () => {
    const served = await serve();
    const hash = await seed(served);
    const definition = { model: KNOWN_MODEL, name: 'Researcher', instructions: 'Original.\n' };
    const optedIn = await callAs(served.owner, 'bureau.agents.definitions.update', {
      id: 'researcher',
      expectedHash: hash,
      definition: { ...definition, a2a: true },
    });
    const left = await callAs(served.owner, 'bureau.agents.definitions.update', {
      id: 'researcher',
      expectedHash: optedIn.result?.['hash'],
      definition,
    });
    // Leaving `a2a` out is not a change to it, so nothing was written.
    expect(left.result?.['hash']).toBe(optedIn.result?.['hash']);
    const got = await callAs(served.owner, 'bureau.agents.definitions.get', { id: 'researcher' });
    expect(got.result).toMatchObject({ a2a: true, definition: { a2a: true } });
    const entries = await served.bureau.internals.auditTrail?.query({ runId: 'agent:researcher' });
    expect(entries?.map((entry) => entry.type)).toEqual(['agent.updated']);
  });

  it('lists a persisted agent as opted in only when its file says so, and every ready agent either way', async () => {
    const served = await serve();
    const hash = await seed(served);
    const before = await callAs(served.local, 'bureau.agents.list', {});
    // The allowlist names the code-defined `alpha`; the file has not opted in.
    expect(listOf(before, 'agents').map((entry) => [entry['name'], entry['a2a']])).toEqual([
      ['alpha', true],
      ['researcher', false],
    ]);

    await callAs(served.local, 'bureau.agents.definitions.update', {
      id: 'researcher',
      expectedHash: hash,
      definition: {
        model: KNOWN_MODEL,
        name: 'Researcher',
        instructions: 'Original.\n',
        a2a: true,
      },
    });
    const during = await callAs(served.local, 'bureau.agents.list', {});
    expect(listOf(during, 'agents').map((entry) => [entry['name'], entry['a2a']])).toEqual([
      ['alpha', true],
      ['researcher', true],
    ]);
    expect(listOf(during, 'agents')[1]).toMatchObject({
      displayName: 'Researcher',
      description: null,
    });
    const deployment = await callAs(served.local, 'bureau.deployment.get', {});
    expect(deployment.result?.['agents']).toEqual(['alpha', 'researcher']);
  });

  it('keeps the allowlist as the only way for a code-defined agent to opt in, and lists it regardless', async () => {
    const served = await serve();
    const handler = createBureauHandler(served.bureau, { unauthenticatedAccess: 'allow' });
    const none = await callAs(handler, 'bureau.agents.list', {});
    expect(listOf(none, 'agents').map((entry) => [entry['name'], entry['a2a']])).toEqual([
      ['alpha', false],
    ]);
    const deployment = await callAs(handler, 'bureau.deployment.get', {});
    expect(deployment.result?.['agents']).toEqual(['alpha']);
  });

  it('lets the AG-UI mount start any ready agent, whatever its A2A opt-in', async () => {
    const served = await serve();
    await seed(served);
    const handler = createBureauHandler(served.bureau, {
      unauthenticatedAccess: 'allow',
      agUi: {},
    });
    const start = async (threadId: string, agentName: string) =>
      typesOf(
        await readAgUiStream(
          await handler(startRequest(runAgentInput({ threadId }), {}, agentName)),
        ),
      );
    // `researcher` has not opted in, and `alpha` is not in the handler's allowlist.
    expect(await start('thread-file', 'researcher')).toContain(EventType.RUN_FINISHED);
    expect(await start('thread-code', 'alpha')).toContain(EventType.RUN_FINISHED);
    expect(await start('thread-missing', 'nobody')).toEqual([EventType.RUN_ERROR]);
  });

  // Chat keeps its composer on this answer (COR-3265): only a new run asks for the agent.
  it('takes a message for a run that is going after its agent was deleted, and starts no new one', async () => {
    const step = Promise.withResolvers<string>();
    const served = await serve({ scripts: { [KNOWN_MODEL.split('/')[1]!]: () => step.promise } });
    await served.put('researcher.md', agentFileText({ name: 'Researcher', model: KNOWN_MODEL }));
    await served.bureau.agents.refresh();
    const handler = createBureauHandler(served.bureau, {
      unauthenticatedAccess: 'allow',
      agUi: {},
    });
    const running = await handler(
      startRequest(runAgentInput({ threadId: 'thread-file' }), {}, 'researcher'),
    );
    await waitUntil(() => served.observed.length === 1, { message: 'the first step is under way' });
    const deleted = await callAs(served.local, 'bureau.agents.definitions.delete', {
      id: 'researcher',
      expectedHash: served.hashOf('researcher'),
    });
    expect(deleted.error).toBeUndefined();

    const sent = await callAs(handler, 'bureau.contexts.input', {
      contextId: 'thread-file',
      input: { id: 'input-1', payload: 'and one more thing' },
    });
    expect(sent.result).toMatchObject({ outcome: 'admitted' });
    step.resolve('done');
    expect(typesOf(await readAgUiStream(running))).toContain(EventType.RUN_FINISHED);
    // The run took another step to answer it.
    expect(served.observed).toHaveLength(2);

    const next = await handler(
      startRequest(runAgentInput({ threadId: 'thread-file' }), {}, 'researcher'),
    );
    expect(await next.text()).toContain('THREAD_NOT_FOUND');
  });
});

describe('delete', () => {
  it('removes the file and the agent, and keeps its revisions while its runs are retained', async () => {
    const served = await serve();
    const hash = await seed(served);
    const deleted = await callAs(served.owner, 'bureau.agents.definitions.delete', {
      id: 'researcher',
      expectedHash: hash,
    });
    expect(deleted.error).toBeUndefined();
    await served.bureau.agents.refresh();
    expect(served.bureau.agents.find('researcher')).toBeUndefined();
    const gone = await callAs(served.owner, 'bureau.agents.definitions.get', { id: 'researcher' });
    expect(gone.error?.data?.httpStatus).toBe(404);
    // The run that began on the file is retained, so the snapshot it began on is too.
    const revisions = await callAs(served.owner, 'bureau.agents.definitions.revisions', {
      id: 'researcher',
    });
    expect(listOf(revisions, 'revisions').map((revision) => revision['hash'])).toEqual([hash]);
  });
});

describe('code-defined agents', () => {
  it('are refused not-found-shaped when updated or deleted', async () => {
    const served = await serve();
    for (const [method, extra] of [
      ['update', { definition: DEFINITION }],
      ['delete', {}],
    ] as const) {
      for (const handler of [served.owner, served.local]) {
        const response = await callAs(handler, `bureau.agents.definitions.${method}`, {
          id: 'alpha',
          expectedHash: 'x',
          ...extra,
        });
        expect([method, response.error?.data?.httpStatus]).toEqual([method, 404]);
      }
    }
    expect(served.bureau.agents.find('alpha')).toBeDefined();
  });

  it('keep their key against a create, as a taken identifier', async () => {
    const served = await serve();
    const response = await callAs(served.owner, 'bureau.agents.definitions.create', {
      id: 'alpha',
      definition: DEFINITION,
    });
    expect(response.error?.data?.httpStatus).toBe(409);
    expect(response.error?.data).toMatchObject({ reason: 'shadows-code-agent' });
    expect(await Bun.file(ownerPath(served, 'alpha')).exists()).toBe(false);
  });
});

describe('faults', () => {
  it('Conflict for a taken identifier, with the reason, and the file untouched', async () => {
    const served = await serve();
    await seed(served);
    const before = await readFile(ownerPath(served), 'utf8');
    const response = await callAs(served.owner, 'bureau.agents.definitions.create', {
      id: 'researcher',
      definition: DEFINITION,
    });
    expect(response.error?.data?.httpStatus).toBe(409);
    expect(response.error?.data).toMatchObject({ reason: 'agent-file-exists' });
    expect(await readFile(ownerPath(served), 'utf8')).toBe(before);
  });

  it('StaleRevision for a stale expectedHash, carrying the hash on disk, and writes nothing', async () => {
    const served = await serve();
    const hash = await seed(served);
    const edited = agentFileText({ model: OTHER_MODEL }, 'Edited by hand.\n');
    await served.put('researcher.md', edited);
    for (const method of ['update', 'delete'] as const) {
      const response = await callAs(served.owner, `bureau.agents.definitions.${method}`, {
        id: 'researcher',
        expectedHash: hash,
        ...(method === 'update' ? { definition: DEFINITION } : {}),
      });
      expect(response.error?.data?.httpStatus, method).toBe(409);
      expect(response.error?.data?.['expectedRevision'], method).toBe(hash);
      expect(response.error?.data?.['currentRevision'], method).toBe(
        new Bun.CryptoHasher('sha256').update(edited).digest('hex'),
      );
    }
    expect(await readFile(ownerPath(served), 'utf8')).toBe(edited);
    expect(await served.bureau.internals.auditTrail?.query({ runId: 'agent:researcher' })).toEqual(
      [],
    );
  });

  it('Unprocessable for a definition naming a row that only decides, saying so, and writes nothing (COR-2156)', async () => {
    const [first] = createVendorCatalog().descriptors;
    if (first === undefined) throw new Error('Expected the seed catalog to hold rows.');
    const decisionOnly: BackendDescriptor = {
      ...first,
      provider: 'typesafe',
      model: 'jev',
      aliases: [],
      decisions: { kinds: ['boolean', 'choice', 'scale'], only: true },
    };
    const served = await serve({ overrides: { models: { catalog: [first, decisionOnly] } } });
    expect(served.bureau.models.catalog().descriptors.map((row) => row.model)).toContain('jev');

    const created = await callAs(served.owner, 'bureau.agents.definitions.create', {
      id: 'decider',
      definition: { ...DEFINITION, model: 'typesafe/jev' },
    });

    expect(created.error?.data?.httpStatus).toBe(422);
    expect(created.error?.data).toMatchObject({ reason: 'unknown-model' });
    expect(JSON.stringify(created.error)).toContain('only decides');
    expect(await Bun.file(ownerPath(served, 'decider')).exists()).toBe(false);
  });

  it('Unprocessable for a definition that would not load, with the problem, and writes nothing', async () => {
    const served = await serve();
    const unknownModel = await callAs(served.owner, 'bureau.agents.definitions.create', {
      id: 'broken',
      definition: { ...DEFINITION, model: 'anthropic/none' },
    });
    expect(unknownModel.error?.data?.httpStatus).toBe(422);
    expect(unknownModel.error?.data).toMatchObject({ reason: 'unknown-model' });
    const unknownTool = await callAs(served.owner, 'bureau.agents.definitions.create', {
      id: 'broken',
      definition: { ...DEFINITION, tools: ['refund'] },
    });
    expect(unknownTool.error?.data).toMatchObject({ reason: 'unknown-tool' });
    expect(served.bureau.agents.list().map((listing) => listing.id)).toEqual(['alpha']);
    expect(await Bun.file(ownerPath(served, 'broken')).exists()).toBe(false);
  });

  it('InvalidParams for an identifier that is not valid, for a key the operation does not declare, and for one the definition does not', async () => {
    const served = await serve();
    const bad = await callAs(served.owner, 'bureau.agents.definitions.create', {
      id: 'Bad_Name',
      definition: DEFINITION,
    });
    expect(bad.error?.data?.httpStatus).toBe(400);
    const extra = await callAs(served.owner, 'bureau.agents.definitions.get', {
      id: 'alpha',
      owner: 'me',
    });
    expect(extra.error?.data?.httpStatus).toBe(400);
    for (const key of ['owner', 'tool']) {
      const response = await callAs(served.owner, 'bureau.agents.definitions.create', {
        id: 'strict',
        definition: { ...DEFINITION, [key]: true },
      });
      expect([key, response.error?.data?.httpStatus]).toEqual([key, 400]);
    }
    expect(await Bun.file(ownerPath(served, 'strict')).exists()).toBe(false);
  });

  it('NotFound for a write to a file that is gone', async () => {
    const served = await serve();
    for (const method of ['update', 'delete'] as const) {
      const response = await callAs(served.owner, `bureau.agents.definitions.${method}`, {
        id: 'nobody',
        expectedHash: 'abc',
        ...(method === 'update' ? { definition: DEFINITION } : {}),
      });
      expect([method, response.error?.data?.httpStatus]).toEqual([method, 404]);
    }
  });

  it('UnsupportedCapability to write on a Bureau with no agent directory, while it still lists its code agents', async () => {
    const bureau = await createBureau({
      assets: { storage: createMemoryAssetStorage() },
      id: 'no-directory',
      agents: {},
      storage: new MemoryStorage(),
    });
    try {
      const handler = createBureauHandler(bureau, { unauthenticatedAccess: 'allow' });
      const created = await callAs(handler, 'bureau.agents.definitions.create', {
        id: 'writer',
        definition: DEFINITION,
      });
      expect(created.error?.data?.httpStatus).toBe(501);
      const listed = await callAs(handler, 'bureau.agents.definitions.list', {});
      expect(listed.error).toBeUndefined();
      expect(listed.result?.['agents']).toEqual([]);
      const catalog = await callAs(handler, 'bureau.agents.catalog', {});
      expect(catalog.result?.['tools']).toEqual([]);
    } finally {
      await bureau.dispose();
    }
  });
});

describe('the audit trail', () => {
  it('records every write that changed a file, attributed to the caller, and a denied write records none', async () => {
    const served = await serve();
    const created = await callAs(served.local, 'bureau.agents.definitions.create', {
      id: 'researcher',
      definition: { ...DEFINITION, name: 'Researcher' },
    });
    const createdHash = created.result?.['hash'] as string;
    const updated = await rpc(
      served.keyed,
      'bureau.agents.definitions.update',
      {
        id: 'researcher',
        expectedHash: createdHash,
        definition: { ...DEFINITION, name: 'Researcher', instructions: 'Second.\n' },
      },
      'operator-key',
    );
    const updatedHash = updated.result?.['hash'] as string;
    const denied = await rpc(
      served.keyed,
      'bureau.agents.definitions.update',
      {
        id: 'researcher',
        expectedHash: updatedHash,
        definition: { ...DEFINITION, name: 'Researcher', a2a: true },
      },
      'alice-key',
    );
    expect(denied.error?.data?.httpStatus).toBe(404);
    const optedIn = await callAs(served.local, 'bureau.agents.definitions.update', {
      id: 'researcher',
      expectedHash: updatedHash,
      definition: { ...DEFINITION, name: 'Researcher', instructions: 'Second.\n', a2a: true },
    });
    const optedInHash = optedIn.result?.['hash'] as string;
    await callAs(served.local, 'bureau.agents.definitions.delete', {
      id: 'researcher',
      expectedHash: optedInHash,
    });

    const entries = await served.bureau.internals.auditTrail?.query({ runId: 'agent:researcher' });
    expect(entries?.map((entry) => [entry.type, entry.principal, entry.detail])).toEqual([
      [
        'agent.created',
        'anonymous:local',
        {
          id: 'researcher',
          hash: createdHash,
          // COR-2009: the saved version each write made, what changed, and the tools it added.
          agentName: 'researcher',
          revision: 1,
          changedKeys: 'name,description,model,tools,card,a2a,instructions',
          toolsAdded: 'lookup-order',
        },
      ],
      [
        'agent.updated',
        'api-key:operator',
        {
          id: 'researcher',
          hash: updatedHash,
          previousHash: createdHash,
          agentName: 'researcher',
          revision: 2,
          previousRevision: 1,
          changedKeys: 'instructions',
        },
      ],
      [
        'agent.updated',
        'anonymous:local',
        {
          id: 'researcher',
          hash: optedInHash,
          previousHash: updatedHash,
          agentName: 'researcher',
          revision: 3,
          previousRevision: 2,
          changedKeys: 'a2a',
        },
      ],
      [
        'agent.deleted',
        'anonymous:local',
        { id: 'researcher', hash: optedInHash, previousHash: optedInHash, agentName: 'researcher' },
      ],
    ]);
  });

  it('files an entry under an owner the deployment can resolve, so an operator and the owner read it', async () => {
    const served = await serve();
    expect(await served.bureau.ownerOf({ kind: 'audit', runId: 'agent:researcher' })).toBe(
      'anonymous:local',
    );
  });

  it('writes none, and does not fail the write, on a Bureau that keeps no audit trail', async () => {
    const served = await serve();
    expect(served.bureau.internals.auditTrail).toBeDefined();
    const source = Object.create(served.bureau, {
      internals: { value: { ...served.bureau.internals, auditTrail: undefined } },
    }) as Parameters<typeof createBureauHandler>[0];
    const handler = createBureauHandler(source, { unauthenticatedAccess: 'allow' });
    const created = await callAs(handler, 'bureau.agents.definitions.create', {
      id: 'quiet',
      definition: DEFINITION,
    });
    expect(created.error).toBeUndefined();
  });
});

describe('bureau.agents.catalog', () => {
  /** A model-catalog row that carries what the general audience must never see. */
  function rows(): readonly BackendDescriptor[] {
    const [first, second, third] = createVendorCatalog().descriptors;
    if (first === undefined || second === undefined || third === undefined) {
      throw new Error('Expected the seed catalog to hold rows.');
    }
    return [
      {
        ...first,
        modelClass: 'Balanced',
        pricing: {
          inputPerMillionTokens: 3,
          outputPerMillionTokens: 15,
          currency: 'USD',
        },
      },
      {
        ...second,
        endpointAmbiguous: true,
        endpoint: 'https://proxy.internal.example.com/v1/messages',
      },
      { ...third, lifecycle: 'retired' },
    ];
  }

  it('returns the models in the catalog unfiltered, projected for the general audience, to a principal holding only bureau.agents:read', async () => {
    const installed = rows();
    const served = await serve({ overrides: { models: { catalog: installed } } });
    // Every row is restamped as an operator override, so the set to compare against is what the
    // catalog holds now, not the rows passed in.
    const held = served.bureau.models.catalog().descriptors;
    expect(held.some((row) => row.pricing !== undefined)).toBe(true);
    expect(held.some((row) => row.endpointAmbiguous === true)).toBe(true);
    expect(held.some((row) => row.modelClass === 'Balanced')).toBe(true);
    expect(held.some((row) => row.lifecycle === 'retired')).toBe(true);

    const response = await rpc(served.keyed, 'bureau.agents.catalog', {}, 'agents-reader-key');
    expect(response.error).toBeUndefined();
    const models = listOf(response, 'models');
    const pairs = (entries: ReadonlyArray<{ provider: unknown; model: unknown }>) =>
      entries.map((entry) => `${String(entry.provider)}/${String(entry.model)}`).toSorted();
    expect(pairs(models as never)).toEqual(pairs(held));
    expect(models.length).toBe(held.length);
    expect(models).toContainEqual(expect.objectContaining({ modelClass: 'Balanced' }));
    for (const model of models) {
      expect(Object.hasOwn(model, 'pricing')).toBe(false);
      expect(Object.hasOwn(model, 'endpointAmbiguous')).toBe(false);
    }
    // Every key the general projection keeps reaches the wire, so a field added later is not lost.
    for (const [index, row] of held.entries()) {
      const expected = Object.entries(projectDescriptor(row, 'general'))
        .filter(([, value]) => value !== undefined)
        .map(([key]) => key)
        .toSorted();
      expect(Object.keys(models[index] ?? {}).toSorted()).toEqual(expected);
    }
    // The general audience gets an endpoint's operation, never the host that serves it.
    expect(JSON.stringify(response)).not.toContain('proxy.internal.example.com');
    expect(JSON.stringify(response)).not.toContain('pricing');
    expect(JSON.stringify(response)).not.toContain('endpointAmbiguous');
  });

  it('leaves out a row that only decides, which an agent cannot choose, and keeps a retired row (COR-2156)', async () => {
    const [first, second] = rows();
    if (first === undefined || second === undefined) throw new Error('Expected rows.');
    const decisionOnly: BackendDescriptor = {
      ...first,
      provider: 'typesafe',
      model: 'jev',
      aliases: [],
      decisions: { kinds: ['boolean', 'choice', 'scale'], only: true },
    };
    const served = await serve({
      overrides: {
        models: { catalog: [first, { ...second, lifecycle: 'retired' }, decisionOnly] },
      },
    });
    const held = served.bureau.models.catalog().descriptors;
    expect(held.some((row) => row.provider === 'typesafe')).toBe(true);

    const response = await rpc(served.keyed, 'bureau.agents.catalog', {}, 'agents-reader-key');

    expect(response.error).toBeUndefined();
    const listed = listOf(response, 'models').map(
      (entry) => `${String(entry['provider'])}/${String(entry['model'])}`,
    );
    expect(listed).not.toContain('typesafe/jev');
    // Every other row is served, a retired one included, so the editor can say why it cannot be chosen.
    expect(listed.toSorted()).toEqual(
      held
        .filter((row) => row.provider !== 'typesafe')
        .map((row) => `${row.provider}/${row.model}`)
        .toSorted(),
    );
    expect(listed.length).toBe(2);
  });

  it('returns the same general projection to the owner and to an operator', async () => {
    const served = await serve();
    const fromOwner = await callAs(served.owner, 'bureau.agents.catalog', {});
    const fromOperator = await rpc(served.keyed, 'bureau.agents.catalog', {}, 'operator-key');
    expect(fromOwner.result).toEqual(fromOperator.result as never);
    expect(listOf(fromOwner, 'models').length).toBe(
      served.bureau.models.catalog().descriptors.length,
    );
  });

  it('lists the tools an agent file may name, by name', async () => {
    const served = await serve();
    const response = await callAs(served.owner, 'bureau.agents.catalog', {});
    // COR-1710: Bureau's own settings tools are in every catalog, for an agent file to name, and so
    // are the built-in `bureau` plugin's discovery, asset, and child-run tools
    // (COR-1890/COR-2028/COR-2032).
    expect(response.result?.['tools']).toEqual([
      expect.objectContaining({ name: 'bureau:assets-publish', source: 'bureau' }),
      expect.objectContaining({ name: 'bureau:assets-read', source: 'bureau' }),
      expect.objectContaining({ name: 'bureau:child-runs-cancel', source: 'bureau' }),
      expect.objectContaining({ name: 'bureau:child-runs-dispatch', source: 'bureau' }),
      expect.objectContaining({ name: 'bureau:child-runs-get', source: 'bureau' }),
      expect.objectContaining({ name: 'bureau:child-runs-list', source: 'bureau' }),
      expect.objectContaining({ name: 'bureau:child-runs-wait', source: 'bureau' }),
      expect.objectContaining({ name: 'bureau:discover-agents', source: 'bureau' }),
      expect.objectContaining({ name: 'bureau:runs-timeline', source: 'bureau' }),
      expect.objectContaining({ name: 'bureau:tasks-explain', source: 'bureau' }),
      expect.objectContaining({
        name: 'lookup-order',
        description: 'Looks an order up',
        shortDescription: null,
      }),
      expect.objectContaining({ name: 'settings-get' }),
      expect.objectContaining({ name: 'settings-update' }),
    ]);
  });

  it('describes a credential that holds only bureau.agents:write as unable to read it', async () => {
    const served = await serve();
    const response = await rpc(served.keyed, 'bureau.agents.catalog', {}, 'agents-writer-key');
    expect(response.error?.data?.httpStatus).toBe(403);
  });
});

describe('bureau.agents.disable and bureau.agents.enable (COR-2429)', () => {
  it('disables a code agent through the one gate every lookup by name consults, and enables it again', async () => {
    const served = await serve();
    await seed(served);
    expect(served.bureau.agents.find('alpha')).toBeDefined();

    const disabled = await callAs(served.local, 'bureau.agents.disable', { id: 'alpha' });
    expect(disabled.error).toBeUndefined();
    expect(disabled.result).toEqual({ id: 'alpha', disabled: true });

    // Still listed and readable, as `disabled`, and answering no A2A caller.
    const listed = await callAs(served.local, 'bureau.agents.definitions.list', {});
    expect(listOf(listed, 'agents').map((entry) => [entry['id'], entry['state']])).toEqual([
      ['alpha', 'disabled'],
      ['researcher', 'ready'],
    ]);
    const got = await callAs(served.local, 'bureau.agents.definitions.get', { id: 'alpha' });
    expect(got.result).toMatchObject({ id: 'alpha', state: 'disabled', a2a: false });
    expect(got.result?.['codeDefinition']).not.toBeNull();
    // Its overrides and versions can still be read, so the page can show Enable agent.
    const overrides = await callAs(served.local, 'bureau.agents.overrides.get', { id: 'alpha' });
    expect(overrides.error).toBeUndefined();

    // Every lookup by name: the catalog, the agents a chat offers, and a run's start.
    expect(served.bureau.agents.find('alpha')).toBeUndefined();
    const offered = await callAs(served.local, 'bureau.agents.list', {});
    expect(listOf(offered, 'agents').map((entry) => entry['name'])).toEqual(['researcher']);
    expect(await rejectionOf(runTask(served.bureau, 'alpha', 'hello'))).toBeDefined();
    const schedule = await callAs(served.local, 'bureau.schedules.create', {
      agentName: 'alpha',
      spec: '1d',
      input: 'hello',
    });
    expect(schedule.error?.data?.httpStatus).toBe(404);
    // Another agent is untouched.
    const other = await runTask(served.bureau, 'researcher', 'hello');
    expect(other.content).toBeString();

    const again = await callAs(served.local, 'bureau.agents.disable', { id: 'alpha' });
    expect(again.result).toEqual({ id: 'alpha', disabled: true });

    const enabled = await callAs(served.local, 'bureau.agents.enable', { id: 'alpha' });
    expect(enabled.result).toEqual({ id: 'alpha', disabled: false });
    expect(served.bureau.agents.find('alpha')).toBeDefined();
    const after = await callAs(served.local, 'bureau.agents.definitions.get', { id: 'alpha' });
    expect(after.result).toMatchObject({ id: 'alpha', state: 'ready' });
    const resumed = await runTask(served.bureau, 'alpha', 'hello');
    expect(resumed.content).toBe('alpha');

    // One audit entry for each change, none for the repeated disable.
    const trail = await served.bureau.internals.auditTrail?.query({ runId: 'agent:alpha' });
    expect(trail?.map((entry) => entry.type)).toEqual(['agent.disabled', 'agent.enabled']);
  });

  it('audits one disable for two sent at once, and one enable for two sent at once', async () => {
    const served = await serve();
    await seed(served);

    const disables = await Promise.all([
      callAs(served.local, 'bureau.agents.disable', { id: 'alpha' }),
      callAs(served.local, 'bureau.agents.disable', { id: 'alpha' }),
    ]);
    const enables = await Promise.all([
      callAs(served.local, 'bureau.agents.enable', { id: 'alpha' }),
      callAs(served.local, 'bureau.agents.enable', { id: 'alpha' }),
    ]);

    expect(disables.map((answer) => answer.result)).toEqual([
      { id: 'alpha', disabled: true },
      { id: 'alpha', disabled: true },
    ]);
    expect(enables.map((answer) => answer.result)).toEqual([
      { id: 'alpha', disabled: false },
      { id: 'alpha', disabled: false },
    ]);
    const trail = await served.bureau.internals.auditTrail?.query({ runId: 'agent:alpha' });
    expect(trail?.map((entry) => entry.type)).toEqual(['agent.disabled', 'agent.enabled']);
  });

  it('keeps an agent disabled across a restart over the same store', async () => {
    const storage = new MemoryStorage();
    const first = await serve({ overrides: { storage } });
    await callAs(first.local, 'bureau.agents.disable', { id: 'alpha' });
    await first.dispose();

    const second = await serve({ overrides: { storage } });
    expect(second.bureau.agents.find('alpha')).toBeUndefined();
    expect(second.bureau.agents.list().find((listing) => listing.id === 'alpha')?.state).toBe(
      'disabled',
    );
    await callAs(second.local, 'bureau.agents.enable', { id: 'alpha' });
    expect(second.bureau.agents.find('alpha')).toBeDefined();
  });

  it('disables an agent file the same way', async () => {
    const served = await serve();
    await seed(served);
    await callAs(served.local, 'bureau.agents.disable', { id: 'researcher' });
    expect(served.bureau.agents.find('researcher')).toBeUndefined();
    expect(await rejectionOf(runTask(served.bureau, 'researcher', 'hello'))).toBeDefined();
    await callAs(served.local, 'bureau.agents.enable', { id: 'researcher' });
    expect(served.bureau.agents.find('researcher')).toBeDefined();
  });

  it('answers an unknown agent, and a caller who may not write, as NotFound and writes nothing', async () => {
    const served = await serve();
    for (const method of ['bureau.agents.disable', 'bureau.agents.enable']) {
      const unknown = await callAs(served.local, method, { id: 'nobody' });
      expect(unknown.error?.data?.httpStatus).toBe(404);
      const reader = await rpc(served.keyed, method, { id: 'alpha' }, 'agents-reader-key');
      expect(reader.error?.data?.httpStatus).toBe(404);
    }
    expect(served.bureau.agents.find('alpha')).toBeDefined();
    const writer = await rpc(
      served.keyed,
      'bureau.agents.disable',
      { id: 'alpha' },
      'agents-writer-key',
    );
    expect(writer.result).toEqual({ id: 'alpha', disabled: true });
    expect(served.bureau.agents.isDisabled('alpha')).toBe(true);
  });
});

describe('credentials', () => {
  it('refuses a request with no credentials, and one with a key the deployment does not know', async () => {
    const served = await serve();
    for (const operation of bureauAgentDefinitionsOperations) {
      const anonymous = await served.keyed(
        new Request('http://localhost/jsonrpc', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: operation.name, params: {} }),
        }),
      );
      expect([operation.name, anonymous.status]).toEqual([operation.name, 401]);
      const unknown = await rpc(served.keyed, operation.name, {}, 'unknown-key');
      expect(unknown.error).toBeDefined();
    }
  });
});
