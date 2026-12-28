/**
 * COR-3265 — who pays for a Codex agent is saved in its file as `codex.billing`, is never changed
 * by anything but a write that names another payer, and stops every start while Codex would use the
 * other one.
 *
 * The host's half is a stand-in here: a resolver that answers as `codex-host.ts` does, with a runner
 * per payer that counts the turns it was asked for. The real one is Interborough's
 * `codex-host.test.ts`.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createManualRuntimeServices } from '@lostgradient/lifecycle';
import type { ExternalRunner } from '@lostgradient/operative';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import { agentFileDefinitionSchema, type AgentFileDefinition } from './agent-file';
import type { CodexFileAgentResolver } from './agent-file-catalog';
import {
  AGENT_RUN_REFERENCE_KEY_PREFIX,
  AGENT_SNAPSHOT_KEY_PREFIX,
  createAgentSnapshotStore,
} from './agent-snapshot-store';
import { createControlledRunner } from './external-runner.test-support';
import {
  callAs,
  disposeServed,
  serve,
  serveWithExclusiveRename,
  type Served,
} from './http/management/agent-definitions-fixtures.test-support';
import { rpc } from './http/management/management-fixtures.test-support';
import { createBureauHandler } from './http/create-bureau-handler';
import { agentFileDirectory } from './sources/agent-file-directory';
import { createSqliteStorageFixture } from './test/storage-fixtures';
import { createVendorCatalog } from './testing/vendor-catalog.test-support';

type Payer = 'plan' | 'api-key';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  await disposeServed();
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

const MESSAGE: Readonly<Record<Payer, string>> = {
  plan: 'Its codex.billing is plan, which Codex is not using.',
  'api-key': 'Its codex.billing is api-key, which Codex is not using.',
};
/** What a person reads when a run cannot go on after a restart. */
const UNRECORDED_ACCOUNT_MESSAGE =
  'This run started before Interborough recorded which account pays for it, so it can’t continue after a restart. Send the message again to start a new run.';
const UNREADABLE_RECORD_MESSAGE =
  'This run can’t continue after a restart, because the record of the agent it started with can’t be read. Send the message again to start a new run.';
const CHANGED_ACCOUNT_MESSAGE =
  'This run started on another account than the one its agent uses now, so it stopped. Send the message again to start a new run.';
const ROW = createVendorCatalog().descriptors.find((row) => row.provider === 'openai')!;

/** The host's Codex: the payer it uses, the models it lists, and the turns each payer was sent. */
function fakeCodex(payer: Payer | undefined = 'plan', models: string[] = ['gpt-5', 'gpt-6']) {
  const state = {
    payer: payer as Payer | undefined,
    models,
    /** Whether the host's answer names the payer it resolved with. */
    answers: true,
    turns: { plan: 0, 'api-key': 0 },
  };
  const runnerFor = (billing: Payer): ExternalRunner => ({
    name: 'codex',
    async *runTurn() {
      await Promise.resolve();
      state.turns[billing] += 1;
      yield { type: 'message', text: `paid by ${billing}` };
    },
  });
  let runner = runnerFor;
  const resolve: CodexFileAgentResolver = (definition) => {
    const codex = definition.codex!;
    if (codex.workingDirectory === '/missing') {
      return { code: 'invalid-frontmatter', message: 'Choose a folder that exists.' };
    }
    const id = definition.model.slice('codex/'.length);
    const listed = state.models.includes(id);
    const row = (billing: Payer) => ({
      ...ROW,
      provider: billing === 'plan' ? 'chatgpt' : 'openai',
      endpoint: 'codex',
      aliases: [],
      model: id,
    });
    if (codex.billing !== undefined && codex.billing !== state.payer) {
      const message = MESSAGE[codex.billing];
      return {
        code: 'needs-setup',
        message,
        issues: [{ path: 'codex.billing', message }],
        unusedPayer: { descriptor: row(codex.billing), modelListed: listed },
      };
    }
    if (!listed || state.payer === undefined) {
      return { code: 'needs-setup', message: 'Choose a model that is available in Codex.' };
    }
    return {
      runner: runner(state.payer),
      descriptor: row(state.payer),
      ...(state.answers ? { billing: state.payer } : {}),
    };
  };
  return Object.assign(state, {
    resolve,
    use(next: (billing: Payer) => ExternalRunner) {
      runner = next;
    },
  });
}
type FakeCodex = ReturnType<typeof fakeCodex>;

const CODEX = { workingDirectory: '/work' };
const definition = (codex: object = CODEX, more: object = {}) => ({
  name: 'Helper',
  model: 'codex/gpt-5',
  codex,
  instructions: 'Work.\n',
  ...more,
});
const text = (billing?: string, model = 'codex/gpt-5') =>
  [
    '---',
    'name: Helper',
    `model: ${model}`,
    'codex:',
    '  workingDirectory: /work',
    ...(billing === undefined ? [] : [`  billing: ${billing}`]),
    '---',
    'Work.',
    '',
  ].join('\n');

const open = (codex: FakeCodex, options: Parameters<typeof serve>[0] = {}) =>
  serve({ ...options, overrides: { codexFileAgent: codex.resolve, ...options.overrides } });

const fileOf = (served: Served, id = 'helper') =>
  readFile(join(served.directory, `${id}.md`), 'utf8');
type Answer = Awaited<ReturnType<typeof callAs>>;
/** What an operation that must be accepted answers. */
async function accepted(asking: Promise<Answer>, message?: string) {
  const { error, result } = await asking;
  expect(error, message).toBeUndefined();
  return result!;
}
/** The refusal of an operation, or `undefined` for one that was accepted. */
async function errorOf(asking: Promise<Answer>) {
  const { error } = await asking;
  return error;
}
const get = (served: Served, id = 'helper') =>
  accepted(callAs(served.owner, 'bureau.agents.definitions.get', { id }));
async function billingOf(served: Served, id = 'helper') {
  const detail = await get(served, id);
  return (detail['definition'] as AgentFileDefinition).codex?.billing;
}
const create = (served: Served, id: string, input: object, more: object = {}) =>
  callAs(served.owner, 'bureau.agents.definitions.create', { id, definition: input, ...more });
const update = (served: Served, input: object, id = 'helper', expectedHash = served.hashOf(id)) =>
  callAs(served.owner, 'bureau.agents.definitions.update', { id, expectedHash, definition: input });
const restore = (served: Served, revision: number, id = 'helper') =>
  callAs(served.owner, 'bureau.agents.versions.restore', {
    id,
    revision,
    expectedHash: served.hashOf(id),
  });

/** Writes the file by hand, as a person does, and has the catalog read it. */
async function put(served: Served, billing?: string, id = 'helper', model?: string) {
  await served.put(`${id}.md`, text(billing, model));
  await served.bureau.agents.refresh();
}

/** What a write that would choose a payer Codex does not use is answered. */
const REFUSED = { weftCode: 'Unprocessable', reason: 'needs-setup' };

describe('codex.billing in a file', () => {
  it.each(['plan', 'api-key'] as const)(
    'keeps %s wherever the definition goes',
    async (billing) => {
      const codex = fakeCodex(billing);
      const served = await open(codex);
      await put(served, billing);

      expect(await billingOf(served)).toBe(billing);
      expect(await fileOf(served)).toContain(`billing: ${billing}`);
      // An update that sends another `codex` without the payer, and one that sends no `codex` at all.
      await accepted(update(served, definition({ ...CODEX, approvals: 'commands-only' })));
      expect(await billingOf(served)).toBe(billing);
      const { codex: _codex, ...without } = definition(CODEX, { description: 'Edited' });
      await accepted(update(served, without));
      expect(await billingOf(served)).toBe(billing);
      const { versions } = (await accepted(
        callAs(served.owner, 'bureau.agents.versions.list', { id: 'helper' }),
      )) as unknown as { versions: { definition: AgentFileDefinition }[] };
      expect(versions.map((version) => version.definition.codex?.billing)).toEqual([
        billing,
        billing,
        billing,
      ]);
      await accepted(restore(served, 1));
      expect(await billingOf(served)).toBe(billing);
    },
  );

  it('is in the snapshot a run keeps', async () => {
    const codex = fakeCodex('plan');
    const served = await open(codex);
    await put(served, 'plan');

    const task = await served.bureau.tasks.start('helper', 'go', {});
    await task.result();

    const { revisions } = (await accepted(
      callAs(served.owner, 'bureau.agents.definitions.revisions', { id: 'helper' }),
    )) as unknown as { revisions: { definition: AgentFileDefinition }[] };
    expect(revisions.map((revision) => revision.definition.codex)).toEqual([
      { ...CODEX, billing: 'plan' },
    ]);
    expect(codex.turns).toEqual({ plan: 1, 'api-key': 0 });
  });

  it.each([
    ['platform', 'platform'],
    ['none', 'none'],
    ['empty', "''"],
    ['a number', '3'],
    ['null', 'null'],
  ])('is refused as %s: in a file, on the wire, and in a stored run', async (_name, written) => {
    const codex = fakeCodex('plan');
    const served = await open(codex);
    await put(served, written);

    const listed = served.bureau.agents.list().find((listing) => listing.id === 'helper');
    expect(listed).toMatchObject({
      state: 'invalid',
      problem: { code: 'invalid-frontmatter', issues: [{ path: 'codex.billing' }] },
    });
    expect(await rejectionOf(served.bureau.tasks.start('helper', 'go', {}))).toBeDefined();

    const value = written === "''" ? '' : (JSON.parse(quoted(written)) as unknown);
    const answers = [
      await create(served, 'other', definition({ ...CODEX, billing: value })),
      await callAs(served.owner, 'bureau.agents.try', {
        definition: definition({ ...CODEX, billing: value }),
        message: 'go',
      }),
    ];
    for (const answer of answers) {
      expect(answer.error?.data).toMatchObject({ weftCode: 'InvalidParams' });
    }
    expect(await readdir(served.directory)).toEqual(['helper.md']);
    const stored = {
      name: 'Helper',
      description: null,
      tools: [],
      instructions: 'Work.',
      model: 'codex/gpt-5',
    };
    const parse = (billing: unknown) =>
      agentFileDefinitionSchema.safeParse({ ...stored, codex: { ...CODEX, billing } }).success;
    expect(parse(value)).toBe(false);
    expect(parse('plan')).toBe(true);
    expect(codex.turns).toEqual({ plan: 0, 'api-key': 0 });
  });
});

/** A YAML scalar as JSON: a word is quoted, a number and `null` are themselves. */
const quoted = (scalar: string) => (/^(\d+|null)$/.test(scalar) ? scalar : JSON.stringify(scalar));

describe('the payer a new Codex agent is written with', () => {
  it.each(['plan', 'api-key'] as const)('is %s when Codex uses it', async (payer) => {
    const served = await open(fakeCodex(payer));

    await accepted(create(served, 'helper', definition()));
    expect(await billingOf(served)).toBe(payer);

    await accepted(create(served, 'named', definition({ ...CODEX, billing: payer })));
    expect(await billingOf(served, 'named')).toBe(payer);
  });

  it('is none when the host does not say', async () => {
    const codex = fakeCodex('plan');
    codex.answers = false;
    const served = await open(codex);

    await accepted(create(served, 'helper', definition()));
    expect(await fileOf(served)).not.toContain('billing');
  });

  it('is written by no scan, update, rename or restore', async () => {
    const codex = fakeCodex('plan');
    const served = await serveWithExclusiveRename({ overrides: { codexFileAgent: codex.resolve } });
    await put(served);
    expect(await fileOf(served)).toBe(text());

    await accepted(update(served, definition(CODEX, { description: 'Edited' })));
    expect(await billingOf(served)).toBeUndefined();
    await accepted(restore(served, 1));
    expect(await billingOf(served)).toBeUndefined();
    const renamed = await callAs(served.local, 'bureau.agents.definitions.rename', {
      id: 'helper',
      to: 'renamed',
      expectedHash: served.hashOf('helper'),
    });
    expect(renamed.error).toBeUndefined();
    expect(await billingOf(served, 'renamed')).toBeUndefined();
  });

  it('changes with an update that names another, and not with a stale one', async () => {
    const codex = fakeCodex('plan');
    const served = await open(codex);
    await put(served, 'plan');
    const stale = served.hashOf('helper');
    codex.payer = 'api-key';

    const change = definition({ ...CODEX, billing: 'api-key' });
    await accepted(update(served, change));
    expect(await billingOf(served)).toBe('api-key');

    const before = await fileOf(served);
    codex.payer = 'plan';
    const late = await update(served, definition({ ...CODEX, billing: 'plan' }), 'helper', stale);
    expect(late.error?.data).toMatchObject({ weftCode: 'StaleRevision' });
    expect(await fileOf(served)).toBe(before);
  });

  it('is the source’s in a duplicate, and the one Codex uses when the source names none', async () => {
    const codex = fakeCodex('plan');
    const plugin = await mkdtemp(join(tmpdir(), 'bureau-codex-billing-'));
    const directory = await mkdtemp(join(tmpdir(), 'bureau-codex-billing-'));
    cleanups.push(async () => {
      await rm(plugin, { recursive: true, force: true });
      await rm(directory, { recursive: true, force: true });
    });
    await writeFile(join(plugin, 'keyed.md'), text('api-key'));
    await writeFile(join(plugin, 'open.md'), text());
    const served = await open(codex, {
      directory,
      overrides: {
        agentSource: [
          agentFileDirectory(directory, { tools: {} }),
          agentFileDirectory(plugin, { plugin: 'shipped', tools: {} }),
        ],
      },
    });
    await served.bureau.agents.refresh();

    for (const name of ['keyed', 'open']) {
      const copied = await callAs(served.owner, 'bureau.agents.definitions.duplicate', {
        id: `shipped:${name}`,
      });
      expect(copied.error, name).toBeUndefined();
    }
    // Codex uses the plan, so the copy of the `api-key` agent waits, as its source does.
    expect(await billingOf(served, 'keyed')).toBe('api-key');
    expect(await get(served, 'keyed')).toMatchObject({ problem: { code: 'needs-setup' } });
    expect(await billingOf(served, 'open')).toBe('plan');
  });
});

describe('restoring a version', () => {
  it('puts back exactly its payer, and removes one it did not have', async () => {
    const codex = fakeCodex('plan');
    const served = await open(codex);
    await put(served);
    await put(served, 'plan');
    expect(await billingOf(served)).toBe('plan');

    await accepted(restore(served, 1));
    expect(await fileOf(served)).not.toContain('billing');
    await accepted(restore(served, 2));
    expect(await billingOf(served)).toBe('plan');
  });

  it('removes `codex` with a version of an agent that had none', async () => {
    const served = await open(fakeCodex('plan'));
    await served.put(
      'helper.md',
      `---\nname: Helper\nmodel: ${ROW.provider}/${ROW.model}\n---\nWork.\n`,
    );
    await served.bureau.agents.refresh();
    await put(served, 'plan');

    await accepted(restore(served, 1));
    expect(await fileOf(served)).not.toContain('codex');
  });
});

describe('a write while Codex uses another payer', () => {
  /** A plan agent, with an older version that names none, on a host signed out with no key. */
  async function signedOut() {
    const codex = fakeCodex('plan');
    const served = await serveWithExclusiveRename({ overrides: { codexFileAgent: codex.resolve } });
    await put(served, 'plan');
    await update(served, definition(CODEX, { description: 'Second' }));
    codex.payer = undefined;
    codex.models = [];
    await served.bureau.agents.refresh();
    return { codex, served };
  }
  const waits = { state: 'invalid', problem: { code: 'needs-setup', message: MESSAGE.plan } };

  it('is saved when it leaves the payer: an edit, a restore, a rename and a reference', async () => {
    const { codex, served } = await signedOut();

    const edit = definition(CODEX, { instructions: 'Work harder.\n' });
    await accepted(update(served, edit));
    expect(await fileOf(served)).toContain('Work harder.');
    expect(await get(served)).toMatchObject(waits);
    await accepted(restore(served, 1));
    expect(await billingOf(served)).toBe('plan');
    const added = await callAs(served.owner, 'bureau.agents.definitions.addreference', {
      id: 'helper',
      expectedHash: served.hashOf('helper'),
      name: 'guide.md',
      content: 'Guide',
    });
    expect(added.error).toBeUndefined();
    const renamed = await callAs(served.local, 'bureau.agents.definitions.rename', {
      id: 'helper',
      to: 'renamed',
      expectedHash: served.hashOf('helper'),
      definition: definition(CODEX, { name: 'Renamed' }),
    });
    expect(renamed.error).toBeUndefined();
    expect(await billingOf(served, 'renamed')).toBe('plan');
    expect(await get(served, 'renamed')).toMatchObject(waits);
    expect(codex.turns).toEqual({ plan: 0, 'api-key': 0 });
  });

  it.each([
    ['a missing folder', definition({ workingDirectory: '/missing' })],
    ['compaction', definition(CODEX, { compaction: { enabled: true } })],
    ['a skill', definition(CODEX, { skills: ['nothing'] })],
    ['an effort', definition(CODEX, { effort: 'high' })],
    ['a reference that is not there', definition(CODEX, { references: ['references/none.md'] })],
    ['a model Codex does not list', definition(CODEX, { model: 'codex/gpt-9' })],
  ])('is still refused for %s', async (_name, change) => {
    const { served } = await signedOut();
    const before = await fileOf(served);

    const error = await errorOf(update(served, change));
    expect(error?.data).toMatchObject({ weftCode: 'Unprocessable' });
    expect(await fileOf(served)).toBe(before);
  });

  it('is still refused for a model the policy forbids', async () => {
    const codex = fakeCodex('plan');
    const served = await open(codex, {
      overrides: { modelPolicy: { policyRevision: 1, bureau: { deniedModels: ['gpt-5'] } } },
    });
    await put(served, 'plan');
    codex.payer = undefined;

    const answer = await update(served, definition(CODEX, { description: 'Edited' }));
    expect(answer.error?.data).toMatchObject({ reason: 'model-policy-denied' });
  });

  it('may change to a model Codex lists', async () => {
    const { codex, served } = await signedOut();
    codex.payer = 'api-key';
    codex.models = ['gpt-6'];
    const change = definition(CODEX, { model: 'codex/gpt-6' });
    await accepted(update(served, change));
    expect(await get(served)).toMatchObject(waits);
  });

  it('is refused when it chooses the payer Codex does not use, and writes nothing', async () => {
    const codex = fakeCodex('plan');
    const served = await open(codex);
    await put(served, 'plan', 'open');
    await put(served, undefined, 'open');
    await put(served, 'plan');
    codex.payer = 'api-key';
    await served.bureau.agents.refresh();
    const contents = async () => {
      const names = await readdir(served.directory);
      return Promise.all(names.toSorted().map((name) => fileOf(served, name.slice(0, -3))));
    };
    await put(served, 'api-key', 'keyed');
    await served.bureau.agents.refresh();
    const before = await contents();

    const planned = definition({ ...CODEX, billing: 'plan' });
    const answers = {
      create: await create(served, 'new', planned),
      update: await update(served, planned, 'keyed'),
      'update from none': await update(served, planned, 'open'),
      'restore over none': await restore(served, 1, 'open'),
      try: await callAs(served.owner, 'bureau.agents.try', { definition: planned, message: 'go' }),
    };
    for (const [name, answer] of Object.entries(answers)) {
      expect(answer.error?.data, name).toMatchObject(REFUSED);
      expect(JSON.stringify(answer.error), name).toContain(MESSAGE.plan);
      expect(JSON.stringify(answer.error), name).not.toContain('unusedPayer');
    }
    expect(await contents()).toEqual(before);
    expect(codex.turns).toEqual({ plan: 0, 'api-key': 0 });
  });

  it('is refused as a restore over another payer', async () => {
    const codex = fakeCodex('plan');
    const served = await open(codex);
    await put(served, 'plan');
    codex.payer = 'api-key';
    await put(served, 'api-key');
    const before = await fileOf(served);

    const error = await errorOf(restore(served, 1));
    expect(error?.data).toMatchObject(REFUSED);
    expect(await fileOf(served)).toBe(before);
  });

  it('never lists what the host tells the writer', async () => {
    const { served } = await signedOut();
    const listed = await callAs(served.owner, 'bureau.agents.definitions.list', {});
    expect(JSON.stringify([await get(served), listed, served.bureau.agents.list()])).not.toContain(
      'unusedPayer',
    );
  });
});

describe('a copy through create', () => {
  const planned = definition({ ...CODEX, billing: 'plan' });

  async function withSource() {
    const codex = fakeCodex('plan');
    const served = await open(codex);
    await put(served, 'plan');
    codex.payer = undefined;
    codex.models = [];
    await served.bureau.agents.refresh();
    return { codex, served };
  }

  it('keeps the payer of the agent it names, and stores nothing of that name', async () => {
    const { served } = await withSource();

    const copied = await create(served, 'copy', planned, { copyOf: 'helper' });
    expect(copied.error).toBeUndefined();
    expect(await billingOf(served, 'copy')).toBe('plan');
    expect(await get(served, 'copy')).toMatchObject({ problem: { code: 'needs-setup' } });
    expect(await fileOf(served, 'copy')).not.toContain('helper');
  });

  it('answers a source that is missing, another payer’s, or a code agent as no source', async () => {
    const { codex, served } = await withSource();
    codex.payer = 'api-key';
    await put(served, 'api-key', 'keyed');
    codex.payer = undefined;

    const plain = await create(served, 'copy', planned);
    expect(plain.error?.data).toMatchObject(REFUSED);
    for (const copyOf of ['missing', 'keyed', 'alpha', 'shipped:none']) {
      const error = await errorOf(create(served, 'copy', planned, { copyOf }));
      expect(error, copyOf).toEqual(plain.error);
    }
    const files = await readdir(served.directory);
    expect(files.toSorted()).toEqual(['helper.md', 'keyed.md']);
  });

  it('answers a source the caller cannot read, or whose model is hidden, as a missing one', async () => {
    const { codex, served } = await withSource();
    // Codex lists another model, so only the source's own row can end the exemption.
    codex.models = ['gpt-6'];
    const other = { ...planned, model: 'codex/gpt-6' };
    const hiding = createBureauHandler(served.bureau, {
      unauthenticatedAccess: 'allow',
      hiddenModels: async () => (row) => row.provider === 'chatgpt' && row.model === 'gpt-5',
    });
    const asked = async (method: 'hidden' | 'unread', input: object, copyOf: string) => {
      const parameters = { id: 'copy', definition: input, copyOf };
      const name = 'bureau.agents.definitions.create';
      return method === 'hidden'
        ? callAs(hiding, name, parameters)
        : rpc(served.keyed, name, parameters, 'agents-writer-key');
    };
    for (const method of ['hidden', 'unread'] as const) {
      for (const input of [planned, other]) {
        const missing = await asked(method, input, 'missing');
        expect(missing.error?.data, method).toMatchObject(REFUSED);
        const error = await errorOf(asked(method, input, 'helper'));
        expect(error, method).toEqual(missing.error);
      }
    }
    expect(await readdir(served.directory)).toEqual(['helper.md']);
    await accepted(create(served, 'copy', other, { copyOf: 'helper' }));
  });
});

describe('a run rebuilt after a restart', () => {
  /** Each run starts on the plan, with the file naming `billing`; `file` is what is there after. */
  it.each([
    // It goes on: on the snapshot it started with, whatever the file says now.
    { billing: 'plan', file: 'as it was', after: 'plan', says: undefined },
    { billing: undefined, file: 'as it was', after: 'plan', says: undefined },
    { billing: 'plan', file: 'api-key', after: 'plan', says: undefined },
    { billing: 'plan', file: 'deleted', after: 'plan', says: undefined },
    // Codex uses the key: the run is refused, also when the file was edited to follow it.
    { billing: 'plan', file: 'as it was', after: 'api-key', says: MESSAGE.plan },
    { billing: 'plan', file: 'api-key', after: 'api-key', says: MESSAGE.plan },
    { billing: undefined, file: 'as it was', after: 'api-key', says: CHANGED_ACCOUNT_MESSAGE },
    // It started before runs recorded their agent, so nothing says who paid for it.
    {
      billing: undefined,
      file: 'as it was',
      after: 'plan',
      says: UNRECORDED_ACCOUNT_MESSAGE,
      unrecorded: true,
    },
    {
      billing: 'plan',
      file: 'as it was',
      after: 'api-key',
      says: UNRECORDED_ACCOUNT_MESSAGE,
      unrecorded: true,
    },
    // Its record names the agent's snapshot, but not the model it ran on.
    {
      billing: 'plan',
      file: 'as it was',
      after: 'plan',
      says: UNRECORDED_ACCOUNT_MESSAGE,
      modelUnrecorded: true,
    },
    // What it started with is gone from the store.
    {
      billing: 'plan',
      file: 'as it was',
      after: 'plan',
      says: UNREADABLE_RECORD_MESSAGE,
      snapshotLost: true,
    },
  ] as const)(
    'goes on only on the payer it started on: $billing in the file, then $file, and Codex on $after ($says)',
    async ({ billing: named, file, after, says, ...rest }) => {
      const directory = await mkdtemp(join(tmpdir(), 'bureau-codex-billing-'));
      cleanups.push(() => rm(directory, { recursive: true, force: true }));
      await mkdir(directory, { recursive: true });
      const database = createSqliteStorageFixture();
      cleanups.push(() => database.dispose());
      const codex = fakeCodex('plan');
      const asked = { run: [] as Payer[], resumed: [] as Payer[] };
      const original = createControlledRunner('codex');
      codex.use(() => ({ ...original.runner, resumeTurn: original.runner.runTurn }));
      const at = (seconds: number) =>
        open(codex, {
          directory,
          overrides: {
            storage: database.open(),
            runtime: createManualRuntimeServices({
              origin: new Date(
                Date.parse('2026-12-01T00:00:00.000Z') + seconds * 1_000,
              ).toISOString(),
            }),
            onDiagnostic: () => undefined,
          },
        });
      const first = await at(0);
      await put(first, named);
      const task = await first.bureau.tasks.start('helper', 'go', { principal: 'alice' });
      const turn = await original.turn(0);
      await turn.input.checkpoint!({ threadId: 'thread-1' });
      const requested = {
        requestId: 'native',
        protocol: 'test',
        action: 'command',
        prompt: 'Run it?',
        signal: turn.input.signal,
      } as const;
      void turn.input.approvals.requestDecision!(requested);
      await waitUntil(() => first.bureau.reviews.list().length === 1, {
        message: 'the approval is listed',
      });
      turn.input.detaching?.addEventListener('abort', () => turn.finish(), { once: true });
      await first.bureau.dispose();

      codex.payer = after;
      codex.use((billing) => ({
        name: 'codex',
        async *runTurn() {
          await Promise.resolve();
          asked.run.push(billing);
          yield { type: 'message', text: 'started again' };
        },
        async *resumeTurn() {
          await Promise.resolve();
          asked.resumed.push(billing);
          yield { type: 'message', text: 'went on' };
        },
      }));
      const path = join(directory, 'helper.md');
      if (file === 'api-key') await writeFile(path, text(file));
      if (file === 'deleted') await rm(path);
      const store = textValueStore(database.open());
      const referenceKey = `${AGENT_RUN_REFERENCE_KEY_PREFIX}${task.id}`;
      expect(await store.get(referenceKey)).toContain('"resolvedModel":"chatgpt/gpt-5"');
      if ('unrecorded' in rest) await store.delete(referenceKey);
      if ('modelUnrecorded' in rest) {
        const { resolvedModel: _, ...older } = JSON.parse((await store.get(referenceKey))!) as {
          resolvedModel: string;
        };
        await store.set(referenceKey, JSON.stringify(older));
      }
      if ('snapshotLost' in rest) {
        const { hash } = JSON.parse((await store.get(referenceKey))!) as { hash: string };
        const snapshotKey = `${AGENT_SNAPSHOT_KEY_PREFIX}helper:${hash}`;
        expect(await store.get(snapshotKey)).not.toBeNull();
        await store.delete(snapshotKey);
      }
      const second = await at(31);
      await second.bureau.recovery();
      let ended: Awaited<ReturnType<typeof second.bureau.tasks.get>>;
      await waitUntil(
        async () => {
          ended = await second.bureau.tasks.get(task.id);
          return ['completed', 'failed'].includes(ended?.status ?? '');
        },
        { message: 'the task of the stopped process ended' },
      );

      expect(asked).toEqual({ run: [], resumed: says === undefined ? ['plan'] : [] });
      expect(ended?.status).toBe(says === undefined ? 'completed' : 'failed');
      if (says !== undefined) expect(ended?.statusMessage).toBe(says);
      turn.finish();
    },
  );

  it('keeps what it started with for as long as it waits, and lets it go once it has ended', async () => {
    const codex = fakeCodex('plan');
    const original = createControlledRunner('codex');
    codex.use(() => original.runner);
    const storage = new MemoryStorage();
    const clock = createManualRuntimeServices({ origin: '2026-12-01T00:00:00.000Z' });
    const elsewhere = createManualRuntimeServices({ origin: '2026-12-01T00:20:00.000Z' });
    const over = (runtime: typeof clock) =>
      open(codex, {
        overrides: { storage, runtime, maintenance: 'manual', onDiagnostic: () => undefined },
      });
    const served = await over(clock);
    await put(served, 'plan');
    const task = await served.bureau.tasks.start('helper', 'go', {});
    const turn = await original.turn(0);
    const reference = async () => {
      const stored = await textValueStore(storage).get(
        `${AGENT_RUN_REFERENCE_KEY_PREFIX}${task.id}`,
      );
      return JSON.parse(stored ?? 'null') as { settledAt?: string } | null;
    };

    // Another Bureau on the same store, past the time a start that failed is given.
    const peer = await over(elsewhere);
    await peer.bureau.maintain();
    const waiting = await reference();
    expect(waiting).toMatchObject({ resolvedModel: 'chatgpt/gpt-5' });
    // One marked as ended is deleted once its retention has passed, with someone still waiting on it.
    expect(waiting).not.toHaveProperty('settledAt');

    await clock.advance(300_000);
    turn.finish();
    await task.result();
    await waitUntil(
      async () => {
        const settled = await reference();
        return settled?.settledAt !== undefined;
      },
      { message: 'the reference is settled with its run' },
    );

    // As a process that stopped before it marked the reference leaves it. Another Bureau marks it
    // with the time the run ended, which its retention counts from, not with the time it looked.
    const { settledAt: _, ...unmarked } = (await reference())!;
    await textValueStore(storage).set(
      `${AGENT_RUN_REFERENCE_KEY_PREFIX}${task.id}`,
      JSON.stringify(unmarked),
    );
    await peer.bureau.maintain();
    expect(await reference()).toMatchObject({ settledAt: '2026-12-01T00:05:00.000Z' });
  });

  it('reads a snapshot stored before `billing` was, as one that names no payer', async () => {
    const store = textValueStore(new MemoryStorage());
    const at = '2026-12-01T00:00:00.000Z';
    const older = {
      schemaVersion: 1,
      id: 'helper',
      hash: 'aa',
      firstRunAt: at,
      lastRunAt: at,
      definition: {
        name: 'Helper',
        description: null,
        tools: [],
        instructions: 'Work.',
        model: 'codex/gpt-5',
        codex: CODEX,
      },
    };
    await store.set(`${AGENT_SNAPSHOT_KEY_PREFIX}helper:aa`, JSON.stringify(older));

    const read = await createAgentSnapshotStore({ store, nowISO: () => at }).load('helper', 'aa');
    expect(read?.definition.codex).toEqual(CODEX);
  });

  it('starts nothing new either, once the host says its payer changed', async () => {
    const codex = fakeCodex('plan');
    const served = await open(codex);
    await put(served, 'plan');
    codex.payer = 'api-key';
    // What the host does after every change of provider: the files are judged again.
    served.bureau.models.replace(served.bureau.models.catalog().descriptors);
    await served.bureau.agents.refresh();

    expect(await rejectionOf(served.bureau.tasks.start('helper', 'go', {}))).toBeInstanceOf(Error);
    expect(codex.turns).toEqual({ plan: 0, 'api-key': 0 });
  });
});
