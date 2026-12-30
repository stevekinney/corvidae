/**
 * COR-3682 — who may loosen an agent's approvals, over every operation that writes them: a
 * signed-in person may, on a one-person host and on a shared one. An administrator's key and a
 * connected app's token are `Forbidden`, whatever else the request changes, and nothing is written.
 * They may keep approvals as they are and make them stricter.
 */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { definePlugin } from '@lostgradient/interborough-plugin';
import {
  type AuthenticatedPrincipal,
  type AuthorizationScope,
  unauthenticatedLocalAuthContext,
} from '@lostgradient/backchannel';
import { createAgent } from '@lostgradient/operative';
import { MemoryStorage } from '@lostgradient/storage';
import { WEFT_SCOPE_VOCABULARY } from '@lostgradient/weft';
import { createTool, createToolbox } from 'armorer';
import { afterEach, describe, expect, it } from 'bun:test';
import { z } from 'zod';

import { APPROVAL_LOOSENING_MESSAGE } from '../../approval-loosening.ts';
import { FORK_LEDGER_KEY_PREFIX } from '../../session-fork.ts';
import type { ToolApprovalMode } from '../../tool-approval.ts';
import { agentFileDirectory } from '../../sources/agent-file-directory.ts';
import {
  type AgentFileOperations,
  nodeAgentFileOperations,
} from '../../sources/agent-file-operations.ts';
import {
  type FileBureauHarness,
  startFileBureau,
} from '../../testing/agent-file-bureau.test-support.ts';
import {
  agentFileText,
  KNOWN_MODEL,
  lookupTool,
} from '../../testing/agent-file-fixtures.test-support.ts';
import { type Answer, memberOf, serveCallers } from '../../testing/expired-reviews.test-support.ts';
import { createVendorCatalog } from '../../testing/vendor-catalog.test-support.ts';
import { BUREAU_SCOPES } from '../bureau-scopes.ts';

const harnesses: FileBureauHarness[] = [];
const directories: string[] = [];
afterEach(async () => {
  for (const harness of harnesses.splice(0).toReversed()) await harness.dispose();
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});

const toolOf = (
  name: string,
  metadata:
    { readonly mutates: true } | { readonly dangerous: true; readonly defaultApproval: string },
) =>
  createTool({
    name,
    description: name,
    input: z.object({}),
    metadata,
    execute: async () => 'done',
  });
/** Asks on changes by default. */
const refund = toolOf('issue-refund', { mutates: true });
/** Always asks by default, as the tools of a source a person saved do. */
const wipe = toolOf('wipe-orders', { dangerous: true, defaultApproval: 'always' });
const TOOLS = {
  'lookup-order': lookupTool,
  'issue-refund': refund,
  'issue-refund@1.0.0': refund,
  'wipe-orders': wipe,
  'wipe-orders@1.0.0': wipe,
};

const generate = async () => ({ content: 'Done.', toolCalls: [] });
/** The plugin's own tool, which asks on changes. */
const send = toolOf('send', { mutates: true });
const plugin = definePlugin({
  name: 'demo',
  version: '1.0.0',
  description: 'A plugin with agents.',
  setup: () => ({
    tools: [send],
    agents: [
      { name: 'sender', agent: createAgent({ name: 'sender', generate, tools: { send } }) },
      {
        name: 'ruled',
        agent: createAgent({ name: 'ruled', generate, toolbox: createToolbox([send]) }),
      },
    ],
  }),
});

const owned = { owner: 'owner:administrator', manages: true };
const local = unauthenticatedLocalAuthContext(WEFT_SCOPE_VOCABULARY).principal!;
const localScopes = new Set<AuthorizationScope>([...local.scopes, ...BUREAU_SCOPES]);
const CALLERS = {
  key: memberOf('administrator', { ...owned, method: 'api-key' }),
  app: { ...memberOf('administrator', owned), method: 'connector-token' },
  person: memberOf('administrator', owned),
  owner: {
    method: 'unauthenticated-local',
    scopes: localScopes,
    claims: undefined,
    subject: undefined,
    hasScope: (scope) => localScopes.has(scope),
  },
  memberKey: memberOf('member', { method: 'api-key' }),
  serviceKey: memberOf('service', { method: 'api-key', actorKind: 'service' }),
} satisfies Record<string, AuthenticatedPrincipal>;
type Caller = keyof typeof CALLERS;
const NOT_SIGNED_IN = ['key', 'app'] as const;
const SIGNED_IN = ['person', 'owner'] as const;
const EVERYONE = [...NOT_SIGNED_IN, ...SIGNED_IN] as const;

interface World {
  readonly harness: FileBureauHarness;
  readonly call: (who: Caller, method: string, params: object) => Promise<Answer>;
  readonly put: (id: string, fields: Parameters<typeof agentFileText>[0]) => Promise<void>;
  readonly hashOf: (id: string) => string;
  /** Everything a write could leave: the agent files, the saved overrides and the agents listed. */
  readonly state: () => Promise<unknown>;
}

/** While `stopped`, fails the write of a branch's receipt, after everything the branch holds. */
class StoppingStorage extends MemoryStorage {
  stopped = false;
  override async conditionalBatch(
    ...given: Parameters<MemoryStorage['conditionalBatch']>
  ): Promise<boolean> {
    const settles = given[1].some(
      (operation) =>
        operation.type === 'put' &&
        operation.key.startsWith(FORK_LEDGER_KEY_PREFIX) &&
        new TextDecoder().decode(operation.value).includes('"completed"'),
    );
    if (this.stopped && settles) throw new Error('interrupted');
    return super.conditionalBatch(...given);
  }
}

interface WorldOptions {
  readonly storage?: MemoryStorage;
  readonly operations?: Partial<AgentFileOperations>;
  /** Levels saved for the tools, which the tools themselves carry from the next start. */
  readonly saved?: Readonly<Record<string, ToolApprovalMode | 'unknown'>>;
  /** The agent files of the plugin `files`, by file name. */
  readonly pluginFiles?: Readonly<Record<string, string>>;
  /** Keeps chats and their steering in memory only. */
  readonly inMemory?: boolean;
  /** What the model answers. */
  readonly reply?: () => string | Promise<string>;
}

async function world(options: WorldOptions = {}): Promise<World> {
  const { operations, saved = {}, pluginFiles, inMemory = false, reply, storage } = options;
  const directory = await mkdtemp(join(tmpdir(), 'bureau-approvals-'));
  directories.push(directory);
  const agentSource = [
    agentFileDirectory(directory, {
      tools: TOOLS,
      operations: { ...nodeAgentFileOperations, ...operations },
    }),
  ];
  if (pluginFiles !== undefined) {
    const files = await mkdtemp(join(tmpdir(), 'bureau-approvals-plugin-'));
    directories.push(files);
    for (const [name, body] of Object.entries(pluginFiles)) {
      await writeFile(join(files, name), body);
    }
    agentSource.push(agentFileDirectory(files, { plugin: 'files', tools: TOOLS }));
  }
  const harness = await startFileBureau({
    directory,
    scripts: { [KNOWN_MODEL.split('/')[1] as string]: () => reply?.() ?? 'Done.' },
    agents: {
      helper: createAgent({ name: 'helper', generate, tools: { 'issue-refund': refund } }),
      keeper: createAgent({ name: 'keeper', generate, toolbox: createToolbox([refund]) }),
    },
    overrides: {
      id: 'approvals-bureau',
      agentSource,
      ...(storage === undefined ? {} : { storage }),
      savedToolApprovals: async () => (tool) =>
        Object.hasOwn(saved, tool) ? saved[tool] : undefined,
      ...(inMemory
        ? { durable: false }
        : { savedAgentRenameRecovery: { exclusiveSourceAndScheduleOwner: true } }),
      codexFileAgent: (definition) => ({
        runner: {
          name: 'codex',
          async *runTurn() {
            await Promise.resolve();
            yield { type: 'message', text: 'Done.' };
          },
        },
        descriptor: {
          ...createVendorCatalog().descriptors[0]!,
          provider: 'openai',
          endpoint: 'codex',
          aliases: [],
          model: definition.model.slice('codex/'.length),
        },
      }),
      plugins: [{ descriptor: plugin, source: 'package', location: '@example/demo' }],
    },
  });
  harnesses.push(harness);
  const { bureau } = harness;
  await bureau.plugins.ready();
  const { rpc } = serveCallers(bureau, CALLERS, inMemory ? { agUi: false } : {});
  return {
    harness,
    call: (who, method, params) => rpc(who, `bureau.${method}`, params),
    async put(id, fields) {
      await writeFile(
        join(directory, `${id}.md`),
        agentFileText({ model: KNOWN_MODEL, ...fields }),
      );
      await bureau.agents.refresh();
    },
    hashOf(id) {
      const hash = bureau.agents.list().find((listing) => listing.id === id)?.definitionHash;
      if (hash === undefined) throw new Error(`Expected a file for "${id}".`);
      return hash;
    },
    async state() {
      const names = await readdir(directory);
      const files = names.filter((name) => name.endsWith('.md')).toSorted();
      return {
        files: await Promise.all(
          files.map(async (name) => [name, await readFile(join(directory, name), 'utf8')]),
        ),
        overrides: await Promise.all(
          ['helper', 'keeper'].map((id) => bureau.agents.overrides.get(id)),
        ),
        agents: bureau.agents
          .list()
          .map(({ id }) => id)
          .toSorted(),
      };
    },
  };
}

const forbidden = {
  message: APPROVAL_LOOSENING_MESSAGE,
  data: { httpStatus: 403 },
};

/** The definition of `writer`, with `issue-refund` and what `approvals` states. */
const definition = (approvals: Record<string, string> | null, changes: object = {}) => ({
  name: 'Writer',
  model: KNOWN_MODEL,
  tools: ['issue-refund'],
  approvals,
  instructions: 'Write well.\n',
  ...changes,
});
const LOOSE = definition({ 'issue-refund': 'never' });
const STRICT = definition({ 'issue-refund': 'always' });

const text = { model: KNOWN_MODEL, name: 'Writer', tools: '[issue-refund]' };
/** The overrides in force for `id`, as an update of them names them. */
const overridesHash = async ({ harness }: World, id: string) =>
  (await harness.bureau.agents.overrides.get(id))!.hash;

interface Way {
  readonly way: string;
  readonly method: string;
  /** Makes what the call changes, and answers what the call says to loosen it, or to tighten it. */
  readonly prepare: (made: World, change: 'looser' | 'stricter') => Promise<object>;
}

const WAYS: readonly Way[] = [
  {
    way: 'creating an agent',
    method: 'agents.definitions.create',
    prepare: async (_made, change) => ({
      id: 'writer',
      definition: change === 'looser' ? LOOSE : STRICT,
    }),
  },
  {
    way: 'updating an agent',
    method: 'agents.definitions.update',
    prepare: async (made, change) => {
      await made.put('writer', text);
      return {
        id: 'writer',
        expectedHash: made.hashOf('writer'),
        definition: change === 'looser' ? LOOSE : STRICT,
      };
    },
  },
  {
    way: 'renaming an agent with a definition',
    method: 'agents.definitions.rename',
    prepare: async (made, change) => {
      await made.put('writer', text);
      return {
        id: 'writer',
        to: 'author',
        expectedHash: made.hashOf('writer'),
        definition: change === 'looser' ? LOOSE : STRICT,
      };
    },
  },
  {
    way: 'restoring a version of a file agent',
    method: 'agents.versions.restore',
    prepare: async (made, change) => {
      const [wanted, held] = change === 'looser' ? [LOOSE, STRICT] : [STRICT, LOOSE];
      const { agents } = made.harness.bureau;
      const first = await agents.create('writer', wanted as never);
      await agents.update('writer', held as never, { expectedHash: first.hash });
      return { id: 'writer', revision: 1, expectedHash: made.hashOf('writer') };
    },
  },
  {
    way: 'restoring a version of a code agent',
    method: 'agents.versions.restore',
    prepare: async (made, change) => {
      const [wanted, held] =
        change === 'looser' ? (['never', 'always'] as const) : (['always', 'never'] as const);
      const { overrides } = made.harness.bureau.agents;
      for (const level of [wanted, held]) {
        await overrides.save(
          'helper',
          { approvals: { 'issue-refund': level } },
          { expectedHash: await overridesHash(made, 'helper') },
        );
      }
      return {
        id: 'helper',
        revision: 1,
        expectedHash: await overridesHash(made, 'helper'),
      };
    },
  },
  {
    way: 'saving a code agent’s overrides',
    method: 'agents.overrides.update',
    prepare: async (made, change) => {
      const { overrides } = made.harness.bureau.agents;
      await overrides.save(
        'helper',
        { approvals: { 'issue-refund': 'on-changes' } },
        { expectedHash: await overridesHash(made, 'helper') },
      );
      return {
        id: 'helper',
        expectedHash: await overridesHash(made, 'helper'),
        overrides: { approvals: { 'issue-refund': change === 'looser' ? 'never' : 'always' } },
      };
    },
  },
  {
    way: 'trying an agent',
    method: 'agents.try',
    prepare: async (_made, change) => ({
      definition: change === 'looser' ? LOOSE : STRICT,
      message: 'Go.',
    }),
  },
];

describe('loosening an agent’s approvals (COR-3682)', () => {
  for (const { way, method, prepare } of WAYS) {
    describe(way, () => {
      // One request, asked by each in turn: nothing the refused ones left stands in the way of it.
      it.each(SIGNED_IN)('is Forbidden to a key and an app, and works for the %s', async (who) => {
        const made = await world();
        const params = await prepare(made, 'looser');
        const held = await made.state();
        for (const refused of NOT_SIGNED_IN) {
          const answer = await made.call(refused, method, params);
          expect(answer.error).toMatchObject(forbidden);
          expect(await made.state()).toEqual(held);
        }
        const tasks = made.harness.observed.length;
        const answer = await made.call(who, method, params);
        expect(answer.error).toBeUndefined();
        expect(tasks).toBe(0);
      });

      it.each(NOT_SIGNED_IN)('lets the %s make them stricter', async (who) => {
        const made = await world();
        const answer = await made.call(who, method, await prepare(made, 'stricter'));
        expect(answer.error).toBeUndefined();
      });
    });
  }
});

describe('what a key may write (COR-3682)', () => {
  it('edits an agent with loose approvals and leaves them alone', async () => {
    const made = await world();
    await made.put('writer', { ...text, approvals: '{ issue-refund: never }' });
    const answer = await made.call('key', 'agents.definitions.update', {
      id: 'writer',
      expectedHash: made.hashOf('writer'),
      definition: { ...LOOSE, instructions: 'Write better.\n' },
    });
    expect(answer.error).toBeUndefined();
  });

  it('adds any tool at its default, and removes one', async () => {
    const made = await world();
    await made.put('writer', text);
    const answer = await made.call('key', 'agents.definitions.update', {
      id: 'writer',
      expectedHash: made.hashOf('writer'),
      definition: definition(null, { tools: ['lookup-order', 'wipe-orders'] }),
    });
    expect(answer.error).toBeUndefined();
  });

  it('is refused a mixed request as a whole', async () => {
    const made = await world();
    await made.put('writer', { ...text, tools: '[issue-refund, wipe-orders]' });
    const held = await made.state();
    const answer = await made.call('key', 'agents.definitions.update', {
      id: 'writer',
      expectedHash: made.hashOf('writer'),
      definition: definition(
        { 'issue-refund': 'blocked', 'wipe-orders': 'on-changes' },
        { tools: ['issue-refund', 'wipe-orders'], instructions: 'Write better.\n' },
      ),
    });
    expect(answer.error).toMatchObject(forbidden);
    expect(await made.state()).toEqual(held);
  });

  it('is refused an entry that is left out, when the default is looser', async () => {
    const made = await world();
    await made.put('writer', { ...text, approvals: '{ issue-refund: always }' });
    const answer = await made.call('key', 'agents.definitions.update', {
      id: 'writer',
      expectedHash: made.hashOf('writer'),
      definition: definition(null),
    });
    expect(answer.error).toMatchObject(forbidden);
  });

  it('is refused a rename as a whole, so the agent keeps its identifier', async () => {
    const made = await world();
    await made.put('writer', text);
    const expectedHash = made.hashOf('writer');
    await made.call('key', 'agents.definitions.rename', {
      id: 'writer',
      to: 'author',
      expectedHash,
      definition: LOOSE,
    });
    const renamed = await made.call('key', 'agents.definitions.rename', {
      id: 'writer',
      to: 'author',
      expectedHash,
    });
    expect(renamed.error).toBeUndefined();
    expect(made.harness.bureau.agents.list().map(({ id }) => id)).toContain('author');
  });

  it('is told of a stale hash when approvals changed since the agent was read', async () => {
    const made = await world();
    await made.put('writer', { ...text, approvals: '{ issue-refund: never }' });
    const expectedHash = made.hashOf('writer');
    await made.put('writer', { ...text, approvals: '{ issue-refund: always }' });
    const held = await made.state();
    const answer = await made.call('key', 'agents.definitions.update', {
      id: 'writer',
      expectedHash,
      definition: { ...LOOSE, instructions: 'Write better.\n' },
    });
    expect(answer.error?.data?.httpStatus).toBe(409);
    expect(await made.state()).toEqual(held);
  });

  it.each(['memberKey', 'serviceKey'] as const)('keeps the refusal of a %s', async (who) => {
    const made = await world();
    await made.put('writer', text);
    const id = 'writer';
    const update = await made.call(who, 'agents.definitions.update', {
      id,
      expectedHash: made.hashOf(id),
      definition: LOOSE,
    });
    const create = await made.call(who, 'agents.definitions.create', {
      id: 'new',
      definition: LOOSE,
    });
    expect(update.error?.message).not.toBe(APPROVAL_LOOSENING_MESSAGE);
    expect(update.error).toBeDefined();
    expect(create.error?.message).not.toBe(APPROVAL_LOOSENING_MESSAGE);
    expect(create.error).toBeDefined();
  });
});

describe('a code agent’s overrides (COR-3682)', () => {
  const save = async (made: World, who: Caller, id: string, overrides: object) =>
    made.call(who, 'agents.overrides.update', {
      id,
      expectedHash: await overridesHash(made, id),
      overrides,
    });

  it('are compared with the defaults of the agent’s own tools the first time', async () => {
    const made = await world();
    const looser = await save(made, 'key', 'helper', { approvals: { 'issue-refund': 'never' } });
    expect(looser.error).toMatchObject(forbidden);
    const stricter = await save(made, 'key', 'helper', { approvals: { 'issue-refund': 'always' } });
    expect(stricter.error).toBeUndefined();
  });

  it('may drop a tool, add one at its default, and change what approvals do not name', async () => {
    const made = await world();
    const added = await save(made, 'key', 'helper', { tools: ['wipe-orders'] });
    expect(added.error).toBeUndefined();
    const model = await save(made, 'key', 'keeper', { model: KNOWN_MODEL });
    expect(model.error).toBeUndefined();
  });

  it('cannot be compared once they give the agent its own toolbox back', async () => {
    const made = await world();
    await save(made, 'person', 'helper', { approvals: { 'issue-refund': 'always' } });
    const held = await made.state();
    const answer = await save(made, 'key', 'helper', {});
    expect(answer.error).toMatchObject(forbidden);
    expect(await made.state()).toEqual(held);
  });

  it('cannot be compared with the rules of a toolbox the agent was made with', async () => {
    const made = await world();
    const stricter = { approvals: { 'issue-refund': 'blocked' } };
    expect(await save(made, 'key', 'keeper', stricter)).toMatchObject({ error: forbidden });
    expect(await save(made, 'person', 'keeper', stricter)).toHaveProperty('result');
  });

  it('are refused as changed when another save came first', async () => {
    const made = await world();
    const expectedHash = await overridesHash(made, 'helper');
    await save(made, 'person', 'helper', { approvals: { 'issue-refund': 'always' } });
    const answer = await made.call('key', 'agents.overrides.update', {
      id: 'helper',
      expectedHash,
      overrides: { approvals: { 'issue-refund': 'on-changes' } },
    });
    expect(answer.error?.data?.httpStatus).toBe(409);
  });
});

describe('a copy made by a key (COR-3682)', () => {
  it('asks at the stricter of the source’s level and the default', async () => {
    const made = await world();
    const { overrides } = made.harness.bureau.agents;
    for (const [level, copied] of [
      // The agent states no level, and the plugin's tool has the same default in both.
      [undefined, undefined],
      ['never', undefined],
      ['always', 'always'],
    ] as const) {
      await overrides.save(
        'demo:sender',
        level === undefined ? {} : { approvals: { send: level } },
        { expectedHash: await overridesHash(made, 'demo:sender') },
      );
      const copy = await made.call('key', 'agents.definitions.duplicate', { id: 'demo:sender' });
      expect(copy.error).toBeUndefined();
      const { definition: written } = (await made.harness.bureau.agents.detail('sender'))!;
      expect(written?.tools).toEqual(['demo:send']);
      expect(written?.approvals ?? {}).toEqual(copied === undefined ? {} : { 'demo:send': copied });
      await made.harness.bureau.agents.delete('sender', { expectedHash: made.hashOf('sender') });
    }
  });

  it('is Forbidden of an agent whose toolbox holds its own rules, and works for a person', async () => {
    const made = await world();
    const held = await made.state();
    const copy = await made.call('key', 'agents.definitions.duplicate', { id: 'demo:ruled' });
    expect(copy.error).toMatchObject(forbidden);
    expect(await made.state()).toEqual(held);
    const own = await made.call('person', 'agents.definitions.duplicate', { id: 'demo:ruled' });
    expect(own.error).toBeUndefined();
  });

  it('is no looser than the agent `copyOf` names', async () => {
    const made = await world();
    await made.put('writer', { ...text, approvals: '{ issue-refund: always }' });
    const create = (who: Caller, id: string, body: object) =>
      made.call(who, 'agents.definitions.create', { id, copyOf: 'writer', definition: body });
    expect(await create('key', 'looser', definition(null))).toMatchObject({ error: forbidden });
    expect(await create('key', 'same', STRICT)).toHaveProperty('result');
    // It may leave a tool of the source out.
    const without = definition(null, { tools: ['lookup-order'] });
    expect(await create('key', 'smaller', without)).toHaveProperty('result');
    expect(await create('person', 'by-person', definition(null))).toHaveProperty('result');
  });
});

/** The answer that refuses to drop `tools`, whose level is stricter than their default. */
const kept = (...tools: string[]) => ({
  message: `${APPROVAL_LOOSENING_MESSAGE}. Set ${tools.map((tool) => `"${tool}"`).join(', ')} to "blocked" instead of removing ${tools.length === 1 ? 'it' : 'them'}.`,
  data: { httpStatus: 403 },
});

describe('a level saved for a tool that waits for a restart (COR-3682)', () => {
  const ON_CHANGES = definition({ 'issue-refund': 'on-changes' });

  it.each(NOT_SIGNED_IN)(
    'is what a new, a tried and a changed agent of the %s is compared with',
    async (who) => {
      const made = await world({ saved: { 'issue-refund': 'always' } });
      const held = await made.state();
      const create = { id: 'writer', definition: ON_CHANGES };
      expect(await made.call(who, 'agents.definitions.create', create)).toMatchObject({
        error: forbidden,
      });
      const tried = { definition: ON_CHANGES, message: 'Go.' };
      expect(await made.call(who, 'agents.try', tried)).toMatchObject({ error: forbidden });
      expect(await made.state()).toEqual(held);
      await made.put('writer', text);
      const update = {
        id: 'writer',
        expectedHash: made.hashOf('writer'),
        definition: ON_CHANGES,
      };
      expect(await made.call(who, 'agents.definitions.update', update)).toMatchObject({
        error: forbidden,
      });
      expect(await made.call('person', 'agents.definitions.update', update)).toHaveProperty(
        'result',
      );
    },
  );

  it('is what the overrides of a code agent are compared with', async () => {
    const made = await world({ saved: { 'demo:send': 'always' } });
    const save = async (who: Caller) =>
      made.call(who, 'agents.overrides.update', {
        id: 'helper',
        expectedHash: await overridesHash(made, 'helper'),
        overrides: { tools: ['demo:send'], approvals: { 'demo:send': 'on-changes' } },
      });
    expect(await save('key')).toMatchObject({ error: forbidden });
    expect(await save('person')).toHaveProperty('result');
  });

  it.each([
    ['helper', 'issue-refund', 'issue-refund'],
    ['demo:sender', 'send', 'demo:send'],
  ])('is what a tool of %s’s own is compared with: %s', async (id, tool, deployed) => {
    const made = await world({ saved: { [deployed]: 'always' } });
    const state = async (who: Caller, level: ToolApprovalMode) =>
      made.call(who, 'agents.overrides.update', {
        id,
        expectedHash: await overridesHash(made, id),
        overrides: { approvals: { [tool]: level } },
      });
    expect(await state('key', 'on-changes')).toMatchObject({ error: forbidden });
    expect(await state('key', 'always')).toHaveProperty('result');
    expect(await state('person', 'on-changes')).toHaveProperty('result');
  });

  it('is what the entry of a tool of an agent’s own comes to rely on, when it is the looser', async () => {
    const made = await world({ saved: { 'issue-refund': 'never' } });
    const state = async (who: Caller, approvals: object) =>
      made.call(who, 'agents.overrides.update', {
        id: 'helper',
        expectedHash: await overridesHash(made, 'helper'),
        overrides: { tools: ['issue-refund'], approvals },
      });
    expect(await state('person', { 'issue-refund': 'on-changes' })).toHaveProperty('result');
    expect(await state('key', {})).toMatchObject({ error: forbidden });
  });

  it('is what a version of the tool is compared with', async () => {
    const made = await world({ saved: { 'issue-refund': 'always' } });
    const create = (level: ToolApprovalMode) =>
      made.call('key', 'agents.definitions.create', {
        id: 'pinned',
        definition: definition({ 'issue-refund@1.0.0': level }, { tools: ['issue-refund@1.0.0'] }),
      });
    expect(await create('on-changes')).toMatchObject({ error: forbidden });
    expect(await create('always')).toHaveProperty('result');
  });

  it('is what an agent that states its own level comes to rely on, when it is the looser', async () => {
    const made = await world({ saved: { 'wipe-orders': 'on-changes' } });
    const strict = { tools: ['wipe-orders'] };
    await made.put('writer', {
      ...text,
      tools: '[wipe-orders]',
      approvals: '{ wipe-orders: always }',
    });
    const answer = await made.call('key', 'agents.definitions.update', {
      id: 'writer',
      expectedHash: made.hashOf('writer'),
      definition: definition(null, strict),
    });
    expect(answer.error).toMatchObject(forbidden);
  });

  it('is the strictest there is when it cannot be read', async () => {
    const made = await world({ saved: { 'issue-refund': 'unknown' } });
    const create = (id: string, body: object) =>
      made.call('key', 'agents.definitions.create', { id, definition: body });
    expect(await create('one', ON_CHANGES)).toMatchObject({ error: forbidden });
    expect(await create('two', definition(null))).toHaveProperty('result');
    expect(await create('three', STRICT)).toHaveProperty('result');
  });
});

describe('one change after another (COR-3682)', () => {
  const update = (made: World, who: Caller, body: object) =>
    made.call(who, 'agents.definitions.update', {
      id: 'writer',
      expectedHash: made.hashOf('writer'),
      definition: body,
    });
  const NONE = definition(null, { tools: [] });

  it('a key sets a tool with a stricter level to blocked, and does not remove it', async () => {
    const made = await world();
    await made.put('writer', { ...text, approvals: '{ issue-refund: always }' });
    const held = await made.state();
    for (const who of NOT_SIGNED_IN) {
      expect(await update(made, who, NONE)).toMatchObject({ error: kept('issue-refund') });
      expect(await made.state()).toEqual(held);
    }
    expect(await update(made, 'key', definition({ 'issue-refund': 'blocked' }))).toHaveProperty(
      'result',
    );
    expect(await update(made, 'key', definition(null))).toMatchObject({ error: forbidden });
    expect(await update(made, 'person', NONE)).toHaveProperty('result');
  });

  it('a key removes a tool with a looser level, and adds it at its default', async () => {
    const made = await world();
    await made.put('writer', { ...text, approvals: '{ issue-refund: never }' });
    expect(await update(made, 'key', NONE)).toHaveProperty('result');
    expect(await update(made, 'key', LOOSE)).toMatchObject({ error: forbidden });
    expect(await update(made, 'key', definition(null))).toHaveProperty('result');
  });

  it('a rename does not remove a tool with a stricter level for a key', async () => {
    const made = await world();
    await made.put('writer', { ...text, approvals: '{ issue-refund: always }' });
    const rename = (who: Caller) =>
      made.call(who, 'agents.definitions.rename', {
        id: 'writer',
        to: 'author',
        expectedHash: made.hashOf('writer'),
        definition: NONE,
      });
    expect(await rename('key')).toMatchObject({ error: kept('issue-refund') });
    expect(await rename('person')).toHaveProperty('result');
  });

  it('an agent created under an id that was used is compared with its last version', async () => {
    const made = await world();
    const { agents } = made.harness.bureau;
    const create = (who: Caller, body: object) =>
      made.call(who, 'agents.definitions.create', { id: 'writer', definition: body });
    await create('person', STRICT);
    for (const who of NOT_SIGNED_IN) {
      const deleted = await made.call(who, 'agents.definitions.delete', {
        id: 'writer',
        expectedHash: made.hashOf('writer'),
      });
      expect(deleted.error).toBeUndefined();
      const held = await made.state();
      expect(await create(who, definition(null))).toMatchObject({ error: forbidden });
      expect(await create(who, NONE)).toMatchObject({ error: kept('issue-refund') });
      expect(await made.state()).toEqual(held);
      expect(await create(who, STRICT)).toHaveProperty('result');
    }
    await agents.delete('writer', { expectedHash: made.hashOf('writer') });
    expect(await create('person', definition(null))).toHaveProperty('result');
  });

  it('an agent created under the id a rename left is compared with its last version', async () => {
    const made = await world();
    await made.put('writer', { ...text, approvals: '{ issue-refund: always }' });
    const renamed = await made.call('key', 'agents.definitions.rename', {
      id: 'writer',
      to: 'author',
      expectedHash: made.hashOf('writer'),
    });
    expect(renamed.error).toBeUndefined();
    const create = (body: object) =>
      made.call('key', 'agents.definitions.create', { id: 'writer', definition: body });
    expect(await create(definition(null))).toMatchObject({ error: forbidden });
    expect(await create(STRICT)).toHaveProperty('result');
  });

  it('an agent created under the id a rename gave is compared with its last version', async () => {
    const made = await world();
    await made.put('writer', { ...text, approvals: '{ issue-refund: always }' });
    const renamed = await made.call('key', 'agents.definitions.rename', {
      id: 'writer',
      to: 'author',
      expectedHash: made.hashOf('writer'),
    });
    expect(renamed.error).toBeUndefined();
    const deleted = await made.call('key', 'agents.definitions.delete', {
      id: 'author',
      expectedHash: made.hashOf('author'),
    });
    expect(deleted.error).toBeUndefined();
    const create = (body: object) =>
      made.call('key', 'agents.definitions.create', { id: 'author', definition: body });
    expect(await create(definition(null))).toMatchObject({ error: forbidden });
  });

  it.each([
    ['is gone', {}],
    ['comes back at the next start', { gone: 'unknown' }],
  ] as const)('a person saves the agent without a tool whose source %s', async (_what, saved) => {
    const made = await world({ saved });
    await made.put('writer', {
      ...text,
      tools: '[issue-refund, gone]',
      approvals: '{ gone: always, issue-refund: always }',
    });
    const without = { 'issue-refund': 'always' };
    expect(await update(made, 'key', definition(without))).toMatchObject({
      error: {
        message: `${APPROVAL_LOOSENING_MESSAGE}. The deployment has no tool "gone", so a signed-in person has to save the agent without it.`,
      },
    });
    expect(await update(made, 'key', NONE)).toMatchObject({
      error: {
        message: `${APPROVAL_LOOSENING_MESSAGE}. Set "issue-refund" to "blocked" instead of removing it. The deployment has no tool "gone", so a signed-in person has to save the agent without it.`,
      },
    });
    // No caller can name the tool, at any level.
    const blocked = definition(
      { ...without, gone: 'blocked' },
      { tools: ['issue-refund', 'gone'] },
    );
    expect(await update(made, 'key', blocked)).toHaveProperty('error');
    expect(await update(made, 'person', definition(without))).toHaveProperty('result');
    const edited = definition(without, { instructions: 'Write short.\n' });
    expect(await update(made, 'key', edited)).toHaveProperty('result');
  });

  const save = async (made: World, who: Caller, id: string, overrides: object) =>
    made.call(who, 'agents.overrides.update', {
      id,
      expectedHash: await overridesHash(made, id),
      overrides,
    });
  const inForce = async ({ harness }: World, id: string) =>
    (await harness.bureau.agents.overrides.get(id))!.overrides;

  it.each(NOT_SIGNED_IN)(
    'the %s takes a code agent’s tool away, and its level stays for when it is back',
    async (who) => {
      const made = await world();
      await save(made, 'person', 'helper', { approvals: { 'issue-refund': 'always' } });
      expect(await save(made, who, 'helper', { tools: [] })).toHaveProperty('result');
      const without = { tools: [], approvals: { 'issue-refund': 'always' } };
      expect(await inForce(made, 'helper')).toEqual(without as never);
      // The same request again changes nothing, and the overrides as read can be saved.
      expect(await save(made, who, 'helper', { tools: [] })).toHaveProperty('result');
      expect(await save(made, who, 'helper', without)).toHaveProperty('result');
      expect(await save(made, 'person', 'helper', without)).toHaveProperty('result');
      expect(await inForce(made, 'helper')).toEqual(without as never);
      const back = { tools: ['issue-refund'] };
      expect(await save(made, who, 'helper', back)).toMatchObject({ error: forbidden });
      expect(
        await save(made, who, 'helper', { ...back, approvals: { 'issue-refund': 'always' } }),
      ).toHaveProperty('result');
      // A person may drop the level with the tool.
      expect(await save(made, 'person', 'helper', { tools: [] })).toHaveProperty('result');
      expect(await inForce(made, 'helper')).toEqual({ tools: [] });
    },
  );

  it('a version a key restores keeps the level of a tool it does not offer', async () => {
    const made = await world();
    await save(made, 'person', 'helper', { tools: [] });
    await save(made, 'person', 'helper', { approvals: { 'issue-refund': 'always' } });
    const restored = await made.call('key', 'agents.versions.restore', {
      id: 'helper',
      revision: 1,
      expectedHash: await overridesHash(made, 'helper'),
    });
    expect(restored.error).toBeUndefined();
    expect(await inForce(made, 'helper')).toEqual({
      tools: [],
      approvals: { 'issue-refund': 'always' },
    });
  });

  it('a plugin’s tool is one tool, by its own name and by the plugin’s', async () => {
    const made = await world();
    const id = 'demo:sender';
    await save(made, 'person', id, { approvals: { send: 'always' } });
    const swapped = { tools: ['demo:send'] };
    expect(await save(made, 'key', id, swapped)).toMatchObject({ error: forbidden });
    expect(
      await save(made, 'key', id, { ...swapped, approvals: { 'demo:send': 'on-changes' } }),
    ).toMatchObject({ error: forbidden });
    expect(
      await save(made, 'key', id, { ...swapped, approvals: { 'demo:send': 'always' } }),
    ).toHaveProperty('result');
    expect(await save(made, 'key', id, { tools: ['send'] })).toMatchObject({ error: forbidden });
  });
});

describe('a copy of a plugin’s agent file made by a key (COR-3682)', () => {
  const PLUGIN_FILES = {
    'loose.md': agentFileText({
      ...text,
      tools: '[issue-refund, wipe-orders]',
      approvals: '{ issue-refund: never, wipe-orders: blocked }',
    }),
    'pinned.md': agentFileText({
      ...text,
      tools: '["lookup-order@1.0.0", "issue-refund@1.0.0"]',
      approvals: '{ "issue-refund@1.0.0": always }',
    }),
    'coder.md': agentFileText({
      model: 'codex/gpt-5',
      codex: '{ workingDirectory: /work, approvals: commands-only }',
    }),
  };
  const copyOf = async (who: Caller, name: string) => {
    const made = await world({ pluginFiles: PLUGIN_FILES });
    const copy = await made.call(who, 'agents.definitions.duplicate', { id: `files:${name}` });
    expect(copy.error).toBeUndefined();
    const detail = await made.harness.bureau.agents.detail(name);
    return detail?.definition;
  };

  it('asks at the stricter of the file’s level and the default', async () => {
    const byKey = await copyOf('key', 'loose');
    expect(byKey?.approvals).toEqual({ 'wipe-orders': 'blocked' });
    const byPerson = await copyOf('person', 'loose');
    expect(byPerson?.approvals).toEqual({ 'issue-refund': 'never', 'wipe-orders': 'blocked' });
  });

  it('asks for a pinned tool as the file does', async () => {
    const copy = await copyOf('key', 'pinned');
    expect(copy?.tools).toEqual(['lookup-order', 'issue-refund']);
    expect(copy?.approvals).toEqual({ 'issue-refund': 'always' });
  });

  it('has Codex ask about commands and file changes', async () => {
    const byKey = await copyOf('key', 'coder');
    expect(byKey?.codex).toBeDefined();
    expect(byKey?.codex?.approvals).not.toBe('commands-only');
    const byPerson = await copyOf('person', 'coder');
    expect(byPerson?.codex?.approvals).toBe('commands-only');
  });

  it('is compared with the last version of an agent that had its id', async () => {
    const made = await world({ pluginFiles: PLUGIN_FILES });
    await made.put('loose', { ...text, approvals: '{ issue-refund: always }' });
    await made.harness.bureau.agents.delete('loose', { expectedHash: made.hashOf('loose') });
    const copy = (who: Caller) =>
      made.call(who, 'agents.definitions.duplicate', { id: 'files:loose' });
    expect(await copy('key')).toMatchObject({ error: forbidden });
    expect(await copy('person')).toHaveProperty('result');
  });
});

describe('another version of a tool (COR-3682)', () => {
  const pinnedAt = (approvals: Record<string, string> | null) =>
    definition(approvals, { tools: ['issue-refund@1.0.0'] });

  it('has the level of the one an agent file names', async () => {
    const made = await world();
    await made.put('writer', { ...text, approvals: '{ issue-refund: always }' });
    const update = (body: object) =>
      made.call('key', 'agents.definitions.update', {
        id: 'writer',
        expectedHash: made.hashOf('writer'),
        definition: body,
      });
    expect(await update(pinnedAt(null))).toMatchObject({ error: forbidden });
    expect(await update(pinnedAt({ 'issue-refund@1.0.0': 'always' }))).toHaveProperty('result');
  });

  it('has the level of the one a code agent’s overrides name', async () => {
    const made = await world();
    const save = async (who: Caller, overrides: object) =>
      made.call(who, 'agents.overrides.update', {
        id: 'helper',
        expectedHash: await overridesHash(made, 'helper'),
        overrides,
      });
    await save('person', { tools: ['wipe-orders'], approvals: { 'wipe-orders': 'blocked' } });
    const pinned = { tools: ['wipe-orders@1.0.0'] };
    expect(await save('key', pinned)).toMatchObject({ error: forbidden });
    expect(
      await save('key', { ...pinned, approvals: { 'wipe-orders@1.0.0': 'blocked' } }),
    ).toHaveProperty('result');
  });
});

describe('finishing an interrupted rename (COR-3682)', () => {
  it('judges the definition again for whoever resumes it', async () => {
    let fail = true;
    const made = await world({
      operations: {
        async rename(from, to) {
          if (fail && basename(to) === 'author.md') {
            fail = false;
            throw new Error('interrupted');
          }
          await nodeAgentFileOperations.rename(from, to);
        },
      },
    });
    await made.put('writer', text);
    const params = {
      id: 'writer',
      to: 'author',
      expectedHash: made.hashOf('writer'),
      definition: LOOSE,
    };
    const rename = (who: Caller) => made.call(who, 'agents.definitions.rename', params);
    // The file operation above stops it, with its definition reserved.
    expect(await rename('person')).toMatchObject({ error: { message: 'internal error' } });
    const held = await made.state();
    expect(await rename('key')).toMatchObject({ error: forbidden });
    expect(await made.state()).toEqual(held);
  });
});

describe('a chat’s permission mode (COR-3682)', () => {
  const RANK = ['allow-all', 'on-changes', 'always', 'read-only'] as const;
  type Mode = (typeof RANK)[number];

  /** A chat of `who`'s own, in `mode`. */
  async function chatIn(made: World, who: Caller, mode?: Mode): Promise<string> {
    await made.put('writer', text);
    const { bureau } = made.harness;
    const principal = who === 'owner' ? 'anonymous:local' : (CALLERS[who].workspace?.owner ?? '');
    const run = await bureau.tasks.start('writer', 'Go.', { principal });
    await run.result();
    if (mode !== undefined) {
      const set = await bureau.contexts.steer(run.contextId, {
        id: `set-${run.contextId}`,
        principal,
        requestedValue: { target: 'permission-mode', override: mode },
      });
      expect(set.outcome).toBe('accepted');
    }
    return run.contextId;
  }
  const steer = (made: World, who: Caller, contextId: string, permissionMode: Mode, id = 'one') =>
    made.call(who, 'contexts.steer', { contextId, commandId: id, permissionMode });
  const modeOf = async ({ harness }: World, contextId: string) => {
    const steering = await harness.bureau.contexts.steering(contextId);
    return steering?.permissionMode;
  };

  it.each(NOT_SIGNED_IN)('is loosened by no %s, and the chat keeps it', async (who) => {
    const made = await world();
    const contextId = await chatIn(made, who);
    for (const [from, to] of [
      ['on-changes', 'allow-all'],
      ['always', 'on-changes'],
      ['read-only', 'always'],
    ] as const) {
      await steer(made, who, contextId, from, `to-${from}`);
      const held = await modeOf(made, contextId);
      expect(await steer(made, who, contextId, to, `loosen-${from}`)).toMatchObject({
        error: forbidden,
      });
      expect(await modeOf(made, contextId)).toBe(held);
    }
    expect(await modeOf(made, contextId)).toBe('read-only');
  });

  it.each(SIGNED_IN)('is loosened by the signed-in %s', async (who) => {
    const made = await world();
    const contextId = await chatIn(made, who, 'read-only');
    const answer = await steer(made, who, contextId, 'allow-all');
    expect(answer.result).toMatchObject({ outcome: 'accepted' });
    expect(await modeOf(made, contextId)).toBe('allow-all');
  });

  it.each(NOT_SIGNED_IN)('may be kept or made stricter by the %s', async (who) => {
    const made = await world();
    const contextId = await chatIn(made, who, 'allow-all');
    for (const mode of RANK) {
      const answer = await steer(made, who, contextId, mode, `to-${mode}`);
      expect(answer.result).toMatchObject({ outcome: 'accepted' });
    }
    // The answer to a command a retry repeats is the one it had.
    expect(await steer(made, who, contextId, 'allow-all', 'to-allow-all')).toMatchObject({
      result: { outcome: 'replayed' },
    });
    expect(await modeOf(made, contextId)).toBe('read-only');
  });

  it('is carried into a branch by a person, and only where it is no looser by a key', async () => {
    const made = await world();
    const branch = async (who: Caller, mode: Mode, id: string) => {
      const contextId = await chatIn(made, who, mode);
      const answer = await made.call(who, 'contexts.fork', {
        contextId,
        commandId: id,
        throughMessageId: null,
      });
      expect(answer.error).toBeUndefined();
      return modeOf(made, answer.result.contextId as string);
    };
    expect(await branch('person', 'allow-all', 'a')).toBe('allow-all');
    for (const who of NOT_SIGNED_IN) {
      expect((await branch(who, 'allow-all', `b-${who}`)) ?? 'on-changes').toBe('on-changes');
      expect(await branch(who, 'read-only', `c-${who}`)).toBe('read-only');
    }
  });

  it.each([
    ['person', 'key', 'allow-all'],
    ['key', 'person', 'allow-all'],
    ['key', 'app', null],
  ] as const)(
    'is what the receipt of a branch says when the %s begins it and the %s finishes it',
    async (begins, finishes, mode) => {
      const storage = new StoppingStorage();
      const made = await world({ storage });
      const contextId = await chatIn(made, begins, 'allow-all');
      const fork = (who: Caller) =>
        made.call(who, 'contexts.fork', { contextId, commandId: 'one', throughMessageId: null });
      storage.stopped = true;
      expect(await fork(begins)).toMatchObject({ error: { message: 'internal error' } });
      storage.stopped = false;
      const { result } = await fork(finishes);
      const receipt = result?.carriedPermissionMode as { outcome: string } | null;
      expect(receipt === null).toBe(mode === null);
      if (receipt !== null) expect(['accepted', 'replayed']).toContain(receipt.outcome);
      expect((await modeOf(made, result?.contextId as string)) ?? null).toBe(mode);
      // The command is settled: each of them is answered the same.
      const again = await fork(begins);
      expect(again.result).toEqual(result);
    },
  );
});

describe('a chat’s permission mode on a Bureau that keeps chats in memory (COR-3682)', () => {
  it('is loosened by a signed-in person, and by no key', async () => {
    const release = Promise.withResolvers<string>();
    const made = await world({ inMemory: true, reply: () => release.promise });
    await made.put('writer', text);
    const { bureau } = made.harness;
    const run = await bureau.tasks.start('writer', 'Go.', {
      principal: CALLERS.key.workspace?.owner ?? '',
    });
    try {
      const steer = (who: Caller, permissionMode: string) =>
        made.call(who, 'contexts.steer', {
          contextId: run.contextId,
          commandId: `${who}-${permissionMode}`,
          permissionMode,
        });
      for (const who of NOT_SIGNED_IN) {
        expect(await steer(who, 'allow-all')).toMatchObject({ error: forbidden });
      }
      expect(await steer('key', 'always')).toMatchObject({ result: { outcome: 'accepted' } });
      expect(await steer('key', 'on-changes')).toMatchObject({ error: forbidden });
      expect(await steer('person', 'allow-all')).toMatchObject({ result: { outcome: 'accepted' } });
    } finally {
      release.resolve('Done.');
      await run.result();
    }
  });
});

describe('Codex (COR-3682)', () => {
  it.each(EVERYONE)('asks about fewer things only for a signed-in person: %s', async (who) => {
    const made = await world();
    const codex = { workingDirectory: '/work' };
    await made.put('coder', { model: 'codex/gpt-5', codex: '{ workingDirectory: /work }' });
    const answer = await made.call(who, 'agents.definitions.update', {
      id: 'coder',
      expectedHash: made.hashOf('coder'),
      definition: {
        model: 'codex/gpt-5',
        codex: { ...codex, approvals: 'commands-only' },
        instructions: 'Work.\n',
      },
    });
    if ((SIGNED_IN as readonly string[]).includes(who)) expect(answer.error).toBeUndefined();
    else expect(answer.error).toMatchObject(forbidden);
  });
});
