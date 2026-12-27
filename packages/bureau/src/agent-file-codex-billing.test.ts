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
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import { agentFileDefinitionSchema, type AgentFileDefinition } from './agent-file';
import type { CodexFileAgentResolver } from './agent-file-catalog';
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
const ROW = createVendorCatalog().descriptors.find((row) => row.provider === 'openai')!;

/** The host's Codex: the payer it uses, the models it lists, and the turns each payer was sent. */
function fakeCodex(payer: Payer | undefined = 'plan', models: string[] = ['gpt-5', 'gpt-6']) {
  const state = {
    payer,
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
const get = async (served: Served, id = 'helper') =>
  (await callAs(served.owner, 'bureau.agents.definitions.get', { id })).result!;
const billingOf = async (served: Served, id = 'helper') =>
  ((await get(served, id))['definition'] as AgentFileDefinition).codex?.billing;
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
const refusedFor = (billing: Payer) => ({
  weftCode: 'Unprocessable',
  reason: 'needs-setup',
});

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
      expect(
        (await update(served, definition({ ...CODEX, approvals: 'commands-only' }))).error,
      ).toBeUndefined();
      expect(await billingOf(served)).toBe(billing);
      const { codex: _codex, ...without } = definition(CODEX, { description: 'Edited' });
      expect((await update(served, without)).error).toBeUndefined();
      expect(await billingOf(served)).toBe(billing);
      const { versions } = (
        await callAs(served.owner, 'bureau.agents.versions.list', { id: 'helper' })
      ).result as unknown as { versions: { definition: AgentFileDefinition }[] };
      expect(versions.map((version) => version.definition.codex?.billing)).toEqual([
        billing,
        billing,
        billing,
      ]);
      expect((await restore(served, 1)).error).toBeUndefined();
      expect(await billingOf(served)).toBe(billing);
    },
  );

  it('is in the snapshot a run keeps', async () => {
    const codex = fakeCodex('plan');
    const served = await open(codex);
    await put(served, 'plan');

    const task = await served.bureau.tasks.start('helper', 'go', {});
    await task.result();

    const { revisions } = (
      await callAs(served.owner, 'bureau.agents.definitions.revisions', { id: 'helper' })
    ).result as unknown as { revisions: { definition: AgentFileDefinition }[] };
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

    expect((await create(served, 'helper', definition())).error).toBeUndefined();
    expect(await billingOf(served)).toBe(payer);

    expect(
      (await create(served, 'named', definition({ ...CODEX, billing: payer }))).error,
    ).toBeUndefined();
    expect(await billingOf(served, 'named')).toBe(payer);
  });

  it('is none when the host does not say', async () => {
    const codex = fakeCodex('plan');
    codex.answers = false;
    const served = await open(codex);

    expect((await create(served, 'helper', definition())).error).toBeUndefined();
    expect(await fileOf(served)).not.toContain('billing');
  });

  it('is written by no scan, update, rename or restore', async () => {
    const codex = fakeCodex('plan');
    const served = await serveWithExclusiveRename({ overrides: { codexFileAgent: codex.resolve } });
    await put(served);
    expect(await fileOf(served)).toBe(text());

    expect(
      (await update(served, definition(CODEX, { description: 'Edited' }))).error,
    ).toBeUndefined();
    expect(await billingOf(served)).toBeUndefined();
    expect((await restore(served, 1)).error).toBeUndefined();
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
    expect((await update(served, change)).error).toBeUndefined();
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

    expect((await restore(served, 1)).error).toBeUndefined();
    expect(await fileOf(served)).not.toContain('billing');
    expect((await restore(served, 2)).error).toBeUndefined();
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

    expect((await restore(served, 1)).error).toBeUndefined();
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
    expect((await update(served, edit)).error).toBeUndefined();
    expect(await fileOf(served)).toContain('Work harder.');
    expect(await get(served)).toMatchObject(waits);
    expect((await restore(served, 1)).error).toBeUndefined();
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

    expect((await update(served, change)).error?.data).toMatchObject({
      weftCode: 'Unprocessable',
    });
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
    expect((await update(served, change)).error).toBeUndefined();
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
    const files = async () =>
      Promise.all(
        (await readdir(served.directory))
          .toSorted()
          .map((name) => fileOf(served, name.slice(0, -3))),
      );
    await put(served, 'api-key', 'keyed');
    await served.bureau.agents.refresh();
    const before = await files();

    const planned = definition({ ...CODEX, billing: 'plan' });
    const answers = {
      create: await create(served, 'new', planned),
      update: await update(served, planned, 'keyed'),
      'update from none': await update(served, planned, 'open'),
      'restore over none': await restore(served, 1, 'open'),
      try: await callAs(served.owner, 'bureau.agents.try', { definition: planned, message: 'go' }),
    };
    for (const [name, answer] of Object.entries(answers)) {
      expect(answer.error?.data, name).toMatchObject(refusedFor('plan'));
      expect(JSON.stringify(answer.error), name).toContain(MESSAGE.plan);
      expect(JSON.stringify(answer.error), name).not.toContain('unusedPayer');
    }
    expect(await files()).toEqual(before);
    expect(codex.turns).toEqual({ plan: 0, 'api-key': 0 });
  });

  it('is refused as a restore over another payer', async () => {
    const codex = fakeCodex('plan');
    const served = await open(codex);
    await put(served, 'plan');
    codex.payer = 'api-key';
    await put(served, 'api-key');
    const before = await fileOf(served);

    expect((await restore(served, 1)).error?.data).toMatchObject(refusedFor('plan'));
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
    expect(plain.error?.data).toMatchObject(refusedFor('plan'));
    for (const copyOf of ['missing', 'keyed', 'alpha', 'shipped:none']) {
      expect((await create(served, 'copy', planned, { copyOf })).error, copyOf).toEqual(
        plain.error,
      );
    }
    expect((await readdir(served.directory)).toSorted()).toEqual(['helper.md', 'keyed.md']);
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
        expect(missing.error?.data, method).toMatchObject(refusedFor('plan'));
        expect((await asked(method, input, 'helper')).error, method).toEqual(missing.error);
      }
    }
    expect(await readdir(served.directory)).toEqual(['helper.md']);
    expect((await create(served, 'copy', other, { copyOf: 'helper' })).error).toBeUndefined();
  });
});

describe('a run rebuilt after a restart', () => {
  it.each([
    { after: 'plan', edited: undefined, resumed: ['plan'] },
    { after: 'api-key', edited: undefined, resumed: [] },
    { after: 'api-key', edited: 'api-key', resumed: [] },
  ] as const)(
    'goes on only on the payer it started on: Codex then uses $after, the file says $edited',
    async ({ after, edited, resumed }) => {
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
      await put(first, 'plan');
      const task = await first.bureau.tasks.start('helper', 'go', { principal: 'alice' });
      const turn = await original.turn(0);
      await turn.input.checkpoint!({ threadId: 'thread-1' });
      const requested = {
        requestId: 'native',
        protocol: 'test',
        action: 'command',
        prompt: 'Run it?',
        signal: turn.input.signal,
      };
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
      if (edited !== undefined) await writeFile(join(directory, 'helper.md'), text(edited));
      const second = await at(31);
      await second.bureau.recovery();
      const status = async () => (await second.bureau.tasks.get(task.id))?.status;
      await waitUntil(async () => ['completed', 'failed'].includes((await status()) ?? ''), {
        message: 'the task of the stopped process ended',
      });

      expect(asked).toEqual({ run: [], resumed: [...resumed] });
      expect(await status()).toBe(resumed.length > 0 ? 'completed' : 'failed');
      turn.finish();
    },
  );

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
