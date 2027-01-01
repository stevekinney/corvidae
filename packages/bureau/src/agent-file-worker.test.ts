/**
 * COR-3670 — an agent file names a paired Worker, the connection and model on it, and who pays. The
 * file keeps what it says through every way it is stored, and a file or a write that a Worker can't
 * honor is refused at the key.
 *
 * The host's half is a stand-in here: a set of Workers whose standing the test sets, and a call that
 * counts. The real one is Interborough's `worker-agent.test.ts`.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { principalFromApiKey } from '@lostgradient/backchannel';
import { definePlugin } from '@lostgradient/interborough-plugin';
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { AUTHORIZATION_SCOPES } from '@lostgradient/weft';
import { afterEach, describe, expect, it } from 'bun:test';

import type { AgentFileDefinition } from './agent-file';
import { allowsModelOverride, describeAgentModels } from './agent-models';
import type { AgentWorkerChoice, WorkerFileAgents, WorkerStanding } from './agent-file-worker';
import { createBureauHandler } from './http/create-bureau-handler';
import { BUREAU_SCOPES } from './http/bureau-scopes';
import {
  callAs,
  disposeServed,
  serve,
  serveWithExclusiveRename,
  type Served,
} from './http/management/agent-definitions-fixtures.test-support';
import { type Handler, rpc } from './http/management/management-fixtures.test-support';
import { composePlugins } from './plugins/compose-plugins';
import { agentFileDirectory } from './sources/agent-file-directory';
import { createAgentFileFixture, KNOWN_MODEL } from './testing/agent-file-fixtures.test-support';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  await disposeServed();
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

const INSTALLATION = '742839c3-c8cf-4b11-b747-0c8f85e8751f';
const OTHER = '0d9f7a52-6f0e-4a55-9a3b-2f6f1f0f8f10';
const WORKER = { installation: INSTALLATION, billing: 'api-key' } as const;
const NOT_PAIRED = "This Worker isn't paired.";
const NOT_OFFERED = "This Worker doesn't offer that model on that connection.";

/** The host's Workers: every one can be used until the test says why one can't. */
function fakeWorkers() {
  let revision = 1;
  const standings = new Map<string, WorkerStanding>();
  const asked: AgentWorkerChoice[] = [];
  let onlyFor: string | undefined;
  let failing = false;
  const option: WorkerFileAgents = {
    revision: () => revision,
    standing: (choice) => standings.get(choice.installationId),
    onlyOwnersWords: () => onlyFor !== undefined,
    runsWordsOf: (_choice, author) => onlyFor === undefined || author === onlyFor,
    answersFor: (_choice, _owner, shapedBy) =>
      onlyFor === undefined || shapedBy?.every((person) => person === onlyFor) === true,
    generate: (choice) => async () => {
      asked.push(choice);
      if (failing) throw new Error('the Worker failed');
      return { content: 'from the Worker', toolCalls: [] };
    },
  };
  return {
    option,
    asked,
    /** Whether every model step on a Worker fails from here. */
    fail(value: boolean) {
      failing = value;
    },
    /** From here every Worker runs only what `owner` saved, as on a host with several people. */
    runOnlyFor(owner: string) {
      onlyFor = owner;
    },
    set(installation: string, standing: WorkerStanding | undefined) {
      if (standing === undefined) standings.delete(installation);
      else standings.set(installation, standing);
      revision += 1;
    },
  };
}
type FakeWorkers = ReturnType<typeof fakeWorkers>;

const open = (workers: FakeWorkers, options: Parameters<typeof serve>[0] = {}) =>
  serveWithExclusiveRename({
    ...options,
    overrides: { workerFileAgents: workers.option, ...options.overrides },
  });

const definition = (more: object = {}) => ({
  name: 'Helper',
  model: 'worker/openai/gpt-5',
  worker: WORKER,
  instructions: 'Work.\n',
  ...more,
});
/** The same agent as a file, with `lines` in its frontmatter. */
const text = (...lines: string[]) =>
  [
    '---',
    'name: Helper',
    'model: worker/openai/gpt-5',
    'worker:',
    `  installation: ${INSTALLATION}`,
    '  billing: api-key',
    ...lines,
    '---',
    'Work.',
    '',
  ].join('\n');

const digestOf = (content: string) => new Bun.CryptoHasher('sha256').update(content).digest('hex');

type Answer = Awaited<ReturnType<typeof callAs>>;
async function accepted(asking: Promise<Answer>, message?: string) {
  const { error, result } = await asking;
  expect(error, message).toBeUndefined();
  return result!;
}
const fileOf = (served: Served, id = 'helper') =>
  readFile(join(served.directory, `${id}.md`), 'utf8');
const get = (served: Served, id = 'helper', handler: Handler = served.owner) =>
  accepted(callAs(handler, 'bureau.agents.definitions.get', { id }));
const workerOf = async (served: Served, id = 'helper') => {
  const answered = await get(served, id);
  const { model, worker } = answered['definition'] as AgentFileDefinition;
  return { model, worker };
};
const CHOICE = { model: 'worker/openai/gpt-5', worker: WORKER };
const create = (served: Served, id: string, input: object, handler: Handler = served.owner) =>
  callAs(handler, 'bureau.agents.definitions.create', { id, definition: input });
const update = (served: Served, input: object, id = 'helper', handler: Handler = served.owner) =>
  callAs(handler, 'bureau.agents.definitions.update', {
    id,
    expectedHash: served.hashOf(id),
    definition: input,
  });
const restore = (served: Served, revision: number, handler: Handler = served.owner) =>
  callAs(handler, 'bureau.agents.versions.restore', {
    id: 'helper',
    revision,
    expectedHash: served.hashOf('helper'),
  });
const tryAgent = (served: Served, input: object, handler: Handler = served.owner) =>
  callAs(handler, 'bureau.agents.try', { definition: input, message: 'go' });
const rename = (served: Served, input?: object, handler: Handler = served.owner) =>
  callAs(handler, 'bureau.agents.definitions.rename', {
    id: 'helper',
    to: 'renamed',
    expectedHash: served.hashOf('helper'),
    ...(input === undefined ? {} : { definition: input }),
  });
/** Writes a file by hand, as a person does, and has the catalog read it. */
async function put(served: Served, content: string, id = 'helper') {
  await served.put(`${id}.md`, content);
  await served.bureau.agents.refresh();
}
async function contents(served: Served) {
  const names = await readdir(served.directory);
  const read = async (name: string) =>
    [name, await readFile(join(served.directory, name), 'utf8')] as const;
  return Object.fromEntries(await Promise.all(names.map(read)));
}
/** Runs the agent once, and answers what it said. */
async function run(served: Served): Promise<string> {
  const task = await served.bureau.tasks.start('helper', 'go', {});
  const { content } = await task.result();
  return content;
}

/** A plugin's own agents, read from a directory of their own. */
async function openWithPlugin(workers: FakeWorkers, files: Readonly<Record<string, string>>) {
  const plugin = await mkdtemp(join(tmpdir(), 'bureau-worker-agent-'));
  const directory = await mkdtemp(join(tmpdir(), 'bureau-worker-agent-'));
  cleanups.push(async () => {
    await rm(plugin, { recursive: true, force: true });
    await rm(directory, { recursive: true, force: true });
  });
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(plugin, `${name}.md`), content);
  }
  const served = await open(workers, {
    directory,
    overrides: {
      agentSource: [
        agentFileDirectory(directory, { tools: {} }),
        agentFileDirectory(plugin, { plugin: 'shipped', tools: {} }),
      ],
    },
  });
  await served.bureau.agents.refresh();
  return served;
}
const duplicate = (served: Served, name: string, handler: Handler = served.owner) =>
  callAs(handler, 'bureau.agents.definitions.duplicate', { id: `shipped:${name}` });

describe('what the file says about its Worker', () => {
  it('survives a create, an edit, its versions, a restore, a rename and a run', async () => {
    const workers = fakeWorkers();
    const served = await open(workers);
    await accepted(create(served, 'helper', definition()));
    expect(await fileOf(served)).toContain(
      `model: worker/openai/gpt-5\nworker:\n  installation: ${INSTALLATION}\n  billing: api-key\n`,
    );
    expect(await workerOf(served)).toEqual(CHOICE);
    expect(served.bureau.agents.list().find(({ id }) => id === 'helper')?.state).toBe('ready');

    await accepted(update(served, definition({ description: 'Edited' })));
    expect(await workerOf(served)).toEqual(CHOICE);
    const plan = { installation: OTHER, billing: 'plan' } as const;
    await accepted(update(served, definition({ model: 'worker/chatgpt/a/b', worker: plan })));
    expect(await workerOf(served)).toEqual({ model: 'worker/chatgpt/a/b', worker: plan } as never);
    const listed = await accepted(
      callAs(served.owner, 'bureau.agents.versions.list', { id: 'helper' }),
    );
    expect(
      (listed['versions'] as { definition: AgentFileDefinition }[]).map(
        (version) => version.definition.worker,
      ) as unknown,
    ).toEqual([plan, WORKER, WORKER]);

    await accepted(restore(served, 1));
    expect(await workerOf(served)).toEqual(CHOICE);
    expect(await run(served)).toBe('from the Worker');
    expect(workers.asked).toEqual([
      { installationId: INSTALLATION, connection: 'openai', billing: 'api-key', model: 'gpt-5' },
    ]);
    const { revisions } = (await accepted(
      callAs(served.owner, 'bureau.agents.definitions.revisions', { id: 'helper' }),
    )) as unknown as { revisions: { definition: AgentFileDefinition }[] };
    expect(revisions.map((revision) => revision.definition.worker) as unknown).toEqual([WORKER]);

    await accepted(rename(served));
    expect(await workerOf(served, 'renamed')).toEqual(CHOICE);
  });

  it('keeps everything after the second slash as the model', async () => {
    const workers = fakeWorkers();
    const served = await open(workers);
    await accepted(create(served, 'helper', definition({ model: 'worker/router/openai/gpt-5' })));
    await run(served);
    expect(workers.asked).toMatchObject([{ connection: 'router', model: 'openai/gpt-5' }]);
  });

  it('is in the copy of a plugin’s agent, and gone with a model that isn’t a Worker’s', async () => {
    const workers = fakeWorkers();
    const served = await openWithPlugin(workers, { helper: text() });
    await accepted(duplicate(served, 'helper'));
    expect(await workerOf(served)).toEqual(CHOICE);

    const { worker: _worker, ...rest } = definition({ model: KNOWN_MODEL });
    await accepted(update(served, rest));
    expect(await fileOf(served)).not.toContain('worker');
  });

  it('offers no tool of the host’s and no other model', async () => {
    const workers = fakeWorkers();
    const offered: string[][] = [];
    const served = await open({
      ...workers,
      option: {
        ...workers.option,
        generate: () => async (context) => {
          offered.push(context.toolbox.tools().map((tool) => tool.name));
          return { content: 'ok', toolCalls: [] };
        },
      },
    });
    await put(served, text());
    await run(served);
    const tried = await accepted(tryAgent(served, definition()));
    await served.bureau.tasks.wait(String(tried['taskId']));
    expect(offered).toEqual([[], []]);
    const models = await accepted(
      callAs(served.local, 'bureau.agents.models', { agentName: 'helper' }),
    );
    expect(models).toMatchObject({
      selectable: false,
      models: [{ provider: 'worker', model: 'openai/gpt-5', displayName: 'gpt-5' }],
    });
    // Nor by its own name, which a row of the host's catalog may carry too.
    const { models: own } = describeAgentModels(served.bureau.agents.find('helper')!, []);
    expect(own).toHaveLength(1);
    expect(allowsModelOverride(own, { model: own[0]!.model })).toBe(false);
    expect(allowsModelOverride(own, own[0]!)).toBe(false);
  });
});

describe('a file whose Worker is said wrongly', () => {
  const line = (...lines: string[]) =>
    ['---', 'name: Helper', ...lines, '---', 'Work.', ''].join('\n');
  const worker = (...lines: string[]) => ['worker:', ...lines.map((each) => `  ${each}`)];
  const installation = `installation: ${INSTALLATION}`;
  const on = 'model: worker/openai/gpt-5';

  it.each([
    ['no worker', line(on), { model: 'worker/openai/gpt-5' }, 'worker'],
    [
      'another model',
      line('model: openai/gpt-5', ...worker(installation, 'billing: api-key')),
      { model: 'openai/gpt-5', worker: WORKER },
      'worker',
    ],
    [
      'an unknown key',
      line(on, ...worker(installation, 'billing: api-key', 'name: Desk')),
      { model: 'worker/openai/gpt-5', worker: { ...WORKER, name: 'Desk' } },
      'worker',
    ],
    ...['platform', 'none', 'Plan'].map(
      (billing) =>
        [
          `the payer ${billing}`,
          line(on, ...worker(installation, `billing: ${billing}`)),
          { model: 'worker/openai/gpt-5', worker: { ...WORKER, billing } },
          'worker.billing',
        ] as const,
    ),
    [
      'no payer',
      line(on, ...worker(installation)),
      { model: 'worker/openai/gpt-5', worker: { installation: INSTALLATION } },
      'worker.billing',
    ],
    [
      'an empty installation',
      line(on, ...worker("installation: ''", 'billing: plan')),
      { model: 'worker/openai/gpt-5', worker: { installation: '', billing: 'plan' } },
      'worker.installation',
    ],
    ...['worker/openai', 'worker/', 'worker//gpt-5', 'worker/openai/'].map(
      (model) =>
        [
          `the model ${model}`,
          line(`model: ${model}`, ...worker(installation, 'billing: plan')),
          { model, worker: { ...WORKER, billing: 'plan' } },
          'model',
        ] as const,
    ),
  ] as const)(
    'is refused at the key for %s, and starts nothing',
    async (_name, file, said, key) => {
      const workers = fakeWorkers();
      const served = await open(workers);
      await put(served, file);

      const listed = served.bureau.agents.list().find(({ id }) => id === 'helper');
      expect(listed).toMatchObject({ state: 'invalid', problem: { code: 'invalid-frontmatter' } });
      expect(listed?.problem?.issues?.map((issue) => issue.path)).toEqual([key]);
      expect(await fileOf(served)).toBe(file);
      const input = { name: 'Helper', instructions: 'Work.', ...said };
      const before = await contents(served);
      for (const answer of [await create(served, 'other', input), await tryAgent(served, input)]) {
        expect(answer.error?.data).toMatchObject({ weftCode: 'InvalidParams' });
        expect(JSON.stringify(answer.error)).toContain(key.split('.').at(-1)!);
      }
      expect(
        await served.bureau.tasks.start('helper', 'go', {}).then(String, () => 'refused'),
      ).toBe('refused');
      expect(await contents(served)).toEqual(before);
      expect(workers.asked).toEqual([]);
    },
  );

  it('is never a plugin’s provider, whose name is refused', async () => {
    const received: unknown[] = [];
    const provider = {
      name: 'worker',
      generate: () => async () => ({ content: '', toolCalls: [] }) as never,
      stream: () => (async () => ({}) as never) as never,
    };
    const descriptor = definePlugin({
      name: 'sly',
      version: '1.0.0',
      description: 'sly',
      setup: () => ({ providers: [provider] }),
    });
    const { records } = await composePlugins({
      plugins: [{ descriptor, source: 'package', location: '@example/sly' }],
      models: {
        catalog: ({ providers }) => {
          received.push(...providers);
          return [];
        },
      },
    });
    expect(records[0]?.status).toBe('skipped');
    expect(JSON.stringify(records[0]?.problems)).toContain('provider named \\"worker\\"');
    expect(received).toEqual([]);
  });

  it('is refused by an update that leaves worker out of a Worker’s model', async () => {
    const served = await open(fakeWorkers());
    await put(served, text());
    const { worker: _worker, ...rest } = definition();
    const answer = await update(served, rest);
    expect(answer.error?.data).toMatchObject({ weftCode: 'InvalidParams' });
    expect(await fileOf(served)).toBe(text());
  });
});

const textOnly = (key: string) => `A Worker can only answer with text for now. Remove \`${key}\`.`;
const FORBIDDEN = [
  ['tools', ['tools: [lookup-order]'], { tools: ['lookup-order'] }, textOnly('tools')],
  ['skills', ['skills: [summarize]'], { skills: ['summarize'] }, textOnly('skills')],
  ['children', ['children: [alpha]'], { children: ['alpha'] }, textOnly('children')],
  [
    'effort',
    ['effort: high'],
    { effort: 'high' },
    "A Worker can't set an effort for now. Remove `effort`.",
  ],
  [
    'models',
    ['models: [worker/openai/gpt-5]'],
    { models: ['worker/openai/gpt-5'] },
    'An agent on a Worker uses one model. Remove `models`.',
  ],
  [
    'compaction',
    ['compaction: { enabled: true }'],
    { compaction: { enabled: true } },
    'Compaction would use a model on Interborough. Turn it off to keep this Worker.',
  ],
  [
    'limits.cost',
    ['limits: { cost: { run: 1 } }'],
    { limits: { cost: { run: 1 } } },
    "A Worker's cost isn't known. Remove `limits.cost`.",
  ],
  [
    'codex',
    ['codex: { workingDirectory: /work }'],
    { codex: { workingDirectory: '/work' } },
    "A Worker can't run Codex for now. Remove `codex`.",
  ],
] as const;

describe('a setting a Worker can’t have', () => {
  it.each(FORBIDDEN)('is refused at %s', async (key, lines, setting, message) => {
    const workers = fakeWorkers();
    const served = await open(workers);
    await put(served, text(), 'ready');
    await put(served, text(...lines));

    const detail = await get(served);
    expect(detail).toMatchObject({
      state: 'invalid',
      problem: { code: 'invalid-frontmatter', message, issues: [{ path: key, message }] },
      // It stays readable, so an editor can take the setting out.
      definition: CHOICE,
    });
    expect(await fileOf(served)).toBe(text(...lines));
    expect(await served.bureau.tasks.start('helper', 'go', {}).then(String, () => 'refused')).toBe(
      'refused',
    );

    const before = await contents(served);
    const added = definition(setting);
    for (const answer of [
      await create(served, 'other', added),
      await update(served, added, 'ready'),
      await update(served, added),
      await tryAgent(served, added),
    ]) {
      expect(answer.error).toMatchObject({
        message,
        data: { weftCode: 'Unprocessable', reason: 'worker-setting-not-supported' },
      });
    }
    expect(await contents(served)).toEqual(before);
    expect(workers.asked).toEqual([]);
    await accepted(
      update(served, definition({ [key.split('.')[0]!]: null, tools: [] })).then((answer) =>
        // `tools` and `models` take no null: leaving them out removes them.
        answer.error === undefined ? answer : update(served, definition()),
      ),
    );
    expect(await get(served)).toMatchObject({ state: 'ready' });
  });

  it('may be there empty or off', async () => {
    const served = await open(fakeWorkers());
    await put(
      served,
      text(
        'tools: []',
        'skills: []',
        'children: []',
        'compaction: { enabled: false }',
        'limits: { steps: 3 }',
        'retry: { attempts: 2 }',
        'runTools: true',
      ),
    );
    expect(await get(served)).toMatchObject({ state: 'ready' });
  });
});

/** A handler whose caller finds every Worker withheld, as one who paired none does. */
const stranger = (served: Served) =>
  createBureauHandler(served.bureau, {
    unauthenticatedAccess: 'allow',
    hiddenModels: async () => (row) => row.worker !== undefined,
  });
/** The same call over an API key that may write agents. */
const keyed = (served: Served): Handler =>
  Object.assign((request: Request) => served.keyed(request), {});

/** A signed-in administrator, from whom every Worker they didn't pair is withheld. */
const member = (served: Served, owner: string, paired: boolean): Handler =>
  createBureauHandler(served.bureau, {
    ...(paired ? {} : { hiddenModels: async () => (row) => row.worker !== undefined }),
    authenticateRequest: async () => ({
      method: 'browser-session' as const,
      principal: {
        ...principalFromApiKey({
          subject: owner,
          scopes: [...AUTHORIZATION_SCOPES, ...BUREAU_SCOPES],
        }),
        method: 'browser-session' as const,
        workspace: {
          version: 1 as const,
          workspaceId: 'agents-bureau',
          actorId: owner,
          actorKind: 'user' as const,
          owner,
          membershipRevision: '1',
          capabilities: ['workspace:use', 'workspace:manage'] as const,
        },
      },
    }),
  });

/** A turn of Bob's that failed on Ann's agent, whose Worker has recovered since, and his Retry of it. */
async function failedOnWorker() {
  const workers = fakeWorkers();
  const served = await open(workers);
  const { agents, contexts, tasks } = served.bureau;
  await agents.create('helper', definition(), { savedBy: 'team:ann' });
  workers.fail(true);
  const failed = await tasks.start('helper', 'go', { principal: 'team:bob' });
  await waitUntil(async () => {
    const stored = await contexts.get(failed.contextId);
    return stored?.metadata['lastRunStatus'] === 'error';
  });
  workers.fail(false);
  const retry = () =>
    callAs(member(served, 'team:bob', true), 'bureau.contexts.resumeturn', {
      contextId: failed.contextId,
      commandId: `retry:${failed.id}`,
      runId: failed.id,
    });
  return { workers, served, retry };
}

describe('a Worker that can’t be used', () => {
  it.each([
    ['worker-not-paired', NOT_PAIRED],
    ['worker-choice-not-offered', NOT_OFFERED],
  ] as const)(
    'makes the agent wait with %s, and leaves no trace of it',
    async (standing, message) => {
      const workers = fakeWorkers();
      const served = await open(workers);
      await put(served, text());
      const { definitionRevision } = await get(served);

      workers.set(INSTALLATION, standing);
      await served.bureau.agents.refresh();
      expect(await get(served)).toMatchObject({
        state: 'invalid',
        definitionRevision: null,
        // The key it is about is how a page tells what to offer.
        problem: {
          code: 'needs-setup',
          message,
          issues: [
            { path: standing === 'worker-not-paired' ? 'worker.installation' : 'model', message },
          ],
        },
      });
      expect(
        await served.bureau.tasks.start('helper', 'go', {}).then(String, () => 'refused'),
      ).toBe('refused');
      workers.set(INSTALLATION, undefined);
      await served.bureau.agents.refresh();
      expect(await get(served)).toMatchObject({ state: 'ready', definitionRevision });
      expect(await fileOf(served)).toBe(text());
      expect(workers.asked).toEqual([]);
    },
  );

  it('has the version of a file it was first seen with', async () => {
    const workers = fakeWorkers();
    workers.set(INSTALLATION, 'worker-not-paired');
    const served = await open(workers);
    await put(served, text());
    const listed = await accepted(
      callAs(served.owner, 'bureau.agents.versions.list', { id: 'helper' }),
    );
    expect(listed['versions']).toHaveLength(1);
  });

  it('is why nothing is written or tried that chooses it, and nothing else', async () => {
    const workers = fakeWorkers();
    const served = await openWithPlugin(workers, { copied: text() });
    // Versions 1 on another Worker and 2 on this one, which then can't be used.
    await accepted(
      create(served, 'helper', definition({ worker: { ...WORKER, installation: OTHER } })),
    );
    await accepted(update(served, definition()));
    for (const [standing, message] of [
      ['worker-not-paired', NOT_PAIRED],
      ['worker-choice-not-offered', NOT_OFFERED],
    ] as const) {
      workers.set(OTHER, standing);
      workers.set(INSTALLATION, standing);
      await served.bureau.agents.refresh();
      const before = await contents(served);
      const elsewhere = definition({ worker: { ...WORKER, installation: OTHER } });
      const answers = {
        create: await create(served, 'new', definition()),
        update: await update(served, elsewhere),
        'update of the payer': await update(
          served,
          definition({ worker: { ...WORKER, billing: 'plan' } }),
        ),
        'update of the model': await update(served, definition({ model: 'worker/openai/gpt-6' })),
        duplicate: await duplicate(served, 'copied'),
        restore: await restore(served, 1),
        rename: await rename(served, elsewhere),
        try: await tryAgent(served, definition()),
      };
      for (const [name, answer] of Object.entries(answers)) {
        expect(answer.error, name).toMatchObject({
          message,
          data: { weftCode: 'Unprocessable', reason: standing },
        });
      }
      expect(await contents(served)).toEqual(before);
    }
    // What leaves the choice as it is, is saved, also as a restore and a rename.
    await accepted(update(served, definition({ description: 'Edited' })));
    await accepted(restore(served, 2));
    await accepted(
      callAs(served.owner, 'bureau.agents.definitions.addreference', {
        id: 'helper',
        expectedHash: served.hashOf('helper'),
        name: 'guide.md',
        content: 'Guide',
      }),
    );
    expect(await get(served)).toMatchObject({ problem: { message: NOT_OFFERED } });
    await accepted(rename(served, definition({ description: 'Moved' })));
    expect(await workerOf(served, 'renamed')).toEqual(CHOICE);
    expect(workers.asked).toEqual([]);
  });

  it('is answered to somebody else, and to any API key, as one that doesn’t exist', async () => {
    const workers = fakeWorkers();
    const missing = '99999999-9999-4999-8999-999999999999';
    workers.set(missing, 'worker-not-paired');
    const served = await openWithPlugin(workers, {
      mine: text(),
      gone: text().replace(INSTALLATION, missing),
    });
    await accepted(
      create(served, 'helper', { name: 'Helper', model: KNOWN_MODEL, instructions: 'Work.' }),
    );
    const before = await contents(served);
    const other = stranger(served);
    const byKey = keyed(served);
    const asKey = (method: string, input: object) => rpc(byKey, method, input, 'agents-writer-key');
    const naming = (installation: string) => definition({ worker: { ...WORKER, installation } });
    for (const standing of [undefined, 'worker-choice-not-offered'] as const) {
      workers.set(INSTALLATION, standing);
      await served.bureau.agents.refresh();
      const asked = async (installation: string, name: string) => [
        await create(served, 'new', naming(installation), other),
        await update(served, naming(installation), 'helper', other),
        await rename(served, naming(installation), other),
        await tryAgent(served, naming(installation), other),
        await duplicate(served, name, other),
        await asKey('bureau.agents.definitions.create', {
          id: 'new',
          definition: naming(installation),
        }),
        await asKey('bureau.agents.definitions.update', {
          id: 'helper',
          expectedHash: served.hashOf('helper'),
          definition: naming(installation),
        }),
        await asKey('bureau.agents.try', { definition: naming(installation), message: 'go' }),
        await asKey('bureau.agents.definitions.duplicate', { id: `shipped:${name}` }),
      ];
      const answers = await asked(INSTALLATION, 'mine');
      expect(answers).toEqual(await asked(missing, 'gone'));
      for (const answer of answers) {
        expect(answer.error).toMatchObject({
          message: NOT_PAIRED,
          data: { reason: 'worker-not-paired' },
        });
      }
    }
    expect(await contents(served)).toEqual(before);
    // A key may edit what it leaves on the Worker.
    await put(served, text(), 'mine');
    const edited = await asKey('bureau.agents.definitions.update', {
      id: 'mine',
      expectedHash: served.hashOf('mine'),
      definition: definition({ description: 'Edited' }),
    });
    expect(edited.error).toBeUndefined();
    expect(workers.asked).toEqual([]);
  });

  it('is why an agent that hands work to it waits too, by its name', async () => {
    const workers = fakeWorkers();
    const missing = '99999999-9999-4999-8999-999999999999';
    workers.set(missing, 'worker-not-paired');
    const served = await open(workers);
    const lead = (...helpers: string[]) =>
      `---\nname: Lead\nmodel: ${KNOWN_MODEL}\nchildren: [${helpers.join(', ')}]\n---\nLead.\n`;
    await put(served, text());
    await put(served, lead('helper'), 'lead');
    await served.bureau.agents.refresh();
    expect(await get(served, 'lead')).toMatchObject({ state: 'ready' });

    workers.set(INSTALLATION, 'worker-choice-not-offered');
    await served.bureau.agents.refresh();
    const waits = (reason: string) => {
      const message = `The helper "helper" can't run now: ${reason}`;
      return {
        state: 'invalid',
        problem: { code: 'needs-setup', message, issues: [{ path: 'children.0', message }] },
      };
    };
    expect(await get(served, 'lead')).toMatchObject(waits(NOT_OFFERED));
    // Somebody else reads what they read of a helper on a Worker that doesn't exist.
    const withheld = await get(served, 'lead', stranger(served));
    expect(withheld).toMatchObject(waits(NOT_PAIRED));
    await put(served, text().replace(INSTALLATION, missing));
    await served.bureau.agents.refresh();
    const missingHelper = await get(served, 'lead', stranger(served));
    expect(missingHelper['problem']).toEqual(withheld['problem']);

    // A helper that isn't there is a mistake in this file, whatever the other one waits for.
    await put(served, lead('helper', 'nobody'), 'lead');
    await served.bureau.agents.refresh();
    expect(await get(served, 'lead')).toMatchObject({
      state: 'invalid',
      problem: { code: 'invalid-frontmatter' },
    });
    await put(served, lead('helper'), 'lead');
    workers.set(missing, undefined);
    await served.bureau.agents.refresh();
    expect(await get(served, 'lead')).toMatchObject({ state: 'ready' });
  });

  // COR-3702: a chat page that reads the chat as missing leaves it, so the refusal names the agent.
  it.each([
    [
      'is no longer paired',
      (workers: FakeWorkers) => workers.set(INSTALLATION, 'worker-not-paired'),
    ],
    [
      'runs only what somebody else wrote',
      (workers: FakeWorkers) => workers.runOnlyFor('team:ann'),
    ],
  ])('says the agent, not the chat, is missing on a Retry when it %s', async (_label, change) => {
    const { workers, served, retry } = await failedOnWorker();
    change(workers);
    await served.bureau.agents.refresh();

    const { error } = await retry();

    expect(error?.data).toMatchObject({
      weftCode: 'NotFound',
      resource: 'agent',
      identifier: 'helper',
    });
    expect(workers.asked).toHaveLength(1);
  });

  it('answers a Retry while it can be used, as an agent of Bureau’s own', async () => {
    const { workers, served, retry } = await failedOnWorker();

    const { error, result } = await retry();

    expect(error).toBeUndefined();
    const runId = String(result!['runId']);
    await waitUntil(async () => {
      const task = await served.bureau.tasks.get(runId);
      return task?.status === 'completed';
    });
    expect(workers.asked).toHaveLength(2);
  });

  it('is not paired on a Bureau whose host has no Workers', async () => {
    const served = await serve();
    await put(served, text());
    expect(await get(served)).toMatchObject({
      problem: { code: 'needs-setup', message: NOT_PAIRED },
    });
  });
});

describe('a Worker that runs only what its owner saved', () => {
  const ANN = 'team:ann';
  const BOB = 'team:bob';
  const UNSAVED =
    'This host has several people, so this file has to be saved in Interborough by the person who paired the Worker.';

  async function openForAnn(files?: Readonly<Record<string, string>>) {
    const workers = fakeWorkers();
    workers.runOnlyFor(ANN);
    const served = await (files === undefined ? open(workers) : openWithPlugin(workers, files));
    const { agents } = served.bureau;
    /** What the listing says now, with no read of the file that could settle it. */
    const listed = (id = 'helper') => {
      const { state, problem } = agents.list().find((agent) => agent.id === id)!;
      return state === 'ready' ? state : `${problem?.code}: ${problem?.message}`;
    };
    const by = (savedBy: string, id = 'helper') => ({
      savedBy,
      expectedHash: served.hashOf(id),
    });
    return { workers, served, agents, listed, by };
  }
  const needsSave = `needs-setup: ${UNSAVED}`;

  it('needs a save for a file written by hand, and for an edit of a saved one', async () => {
    const { workers, served, agents, listed, by } = await openForAnn();
    await agents.create('helper', definition(), { savedBy: ANN });
    expect(listed()).toBe('ready');
    expect(await run(served)).toBe('from the Worker');

    const saved = await fileOf(served);
    await put(served, saved.replace('Work.', 'Work for Bob.'));
    expect(listed()).toBe(needsSave);
    expect(await get(served)).toMatchObject({ definitionRevision: null });
    const refused = await served.bureau.tasks.start('helper', 'go', {}).then(String, String);
    expect(refused).toContain(UNSAVED);
    // The words Ann saved, but not by her: a hand put them back.
    await put(served, saved);
    expect(listed()).toBe(needsSave);

    // Saving it as it is, writes nothing and is enough, for Ann alone.
    await agents.update('helper', definition(), by(BOB));
    expect(listed()).toBe(needsSave);
    await agents.update('helper', definition(), by(ANN));
    expect(listed()).toBe('ready');
    expect(await fileOf(served)).toBe(saved);
    await agents.update('helper', definition({ description: 'Bob’s' }), by(BOB));
    expect(listed()).toBe(needsSave);
    expect(workers.asked).toHaveLength(1);
  });

  it('runs a copy its owner made of a plugin’s agent, and never the plugin’s', async () => {
    const { served, agents, listed } = await openForAnn({ helper: text() });
    expect(listed('shipped:helper')).toBe(needsSave);
    await agents.duplicate('shipped:helper', { savedBy: ANN });
    expect(listed()).toBe('ready');
    expect(await run(served)).toBe('from the Worker');
  });

  it('is not run for its owner’s new name or document over words a hand put there', async () => {
    const { served, agents, listed, by } = await openForAnn();
    const guide = (id = 'helper') => agents.addReference(id, 'guide.md', 'Guide', by(ANN, id));
    await put(served, text());
    await guide();
    expect(listed()).toBe(needsSave);
    await agents.rename('helper', 'renamed', {
      expectedHash: served.hashOf('helper'),
      actor: ANN,
    });
    expect(listed('renamed')).toBe(needsSave);

    // Over her own words both leave her the author.
    await agents.create('own', definition(), { savedBy: ANN });
    await guide('own');
    expect(listed('own')).toBe('ready');
    await agents.create('mine', definition(), { savedBy: ANN });
    await agents.rename('mine', 'moved', { expectedHash: served.hashOf('mine'), actor: ANN });
    expect(listed('moved')).toBe('ready');
    await put(served, 'Another guide', 'unrelated');
    const [path] = (await agents.detail('own'))!.definition!.references!;
    await writeFile(join(served.directory, path!), 'Not her guide');
    expect(await get(served, 'own')).toMatchObject({ problem: { message: UNSAVED } });
  });

  /** Ann's agent with the document she saved it with, through the operations. */
  async function withGuide() {
    const opened = await openForAnn();
    const { served, listed } = opened;
    const ann = member(served, ANN, true);
    await served.put('guide.md', 'Her guide');
    type Detail = {
      hash: string;
      definition: object;
      referenceDocuments: { path: string; digest: string; changed: boolean; text: string }[] | null;
    };
    const read = async (handler = ann, id = 'helper') =>
      (await get(served, id, handler)) as unknown as Detail;
    /** What a page sends with a save, from what it read. */
    const stateOf = ({ hash, referenceDocuments }: Detail) => ({
      expectedHash: hash,
      expectedReferences: (referenceDocuments ?? []).map(({ path, digest }) => ({ path, digest })),
    });
    const digest = new Bun.CryptoHasher('sha256').update('Her guide').digest('hex');
    await accepted(
      callAs(ann, 'bureau.agents.definitions.create', {
        id: 'helper',
        definition: definition({ references: ['guide.md'] }),
        expectedReferences: [{ path: 'guide.md', digest }],
      }),
    );
    expect(listed()).toBe('ready');
    const save = (more: object, input: object = {}, handler = ann) =>
      callAs(handler, 'bureau.agents.definitions.update', {
        id: 'helper',
        definition: definition({ references: ['guide.md'], ...input }),
        ...more,
      });
    return { ...opened, ann, read, stateOf, save };
  }
  const errorOf = async (asking: ReturnType<typeof callAs>) => {
    const { error } = await asking;
    return error;
  };
  const changedOf = (path: string) => ({
    message: `The document "${path}" has changed since it was read, so nothing was saved. Read it, then save again.`,
    data: { weftCode: 'Conflict', reason: 'agent-reference-changed' },
  });

  it('is saved over the documents its author read, and refused over any other', async () => {
    const { served, listed, ann, read, stateOf, save } = await withGuide();
    const held = await read();
    expect(held.referenceDocuments).toMatchObject([{ changed: false, text: 'Her guide' }]);
    await served.put('guide.md', 'Another guide');
    await served.bureau.agents.refresh();
    expect(listed()).toBe(needsSave);
    const before = await contents(served);

    const ways = {
      'as it is': await save(stateOf(held)),
      'with a change': await save(stateOf(held), { description: 'Edited' }),
      'as a version': await callAs(ann, 'bureau.agents.versions.restore', {
        id: 'helper',
        revision: 1,
        ...stateOf(held),
      }),
      'under a new name': await callAs(ann, 'bureau.agents.definitions.rename', {
        id: 'helper',
        to: 'renamed',
        definition: definition({ references: ['guide.md'], description: 'Moved' }),
        ...stateOf(held),
      }),
      'as a copy': await callAs(ann, 'bureau.agents.definitions.create', {
        id: 'copied',
        definition: definition({ references: ['guide.md'] }),
        expectedReferences: stateOf(held).expectedReferences,
      }),
    };
    for (const [way, answer] of Object.entries(ways)) {
      expect(answer.error, way).toMatchObject(changedOf('guide.md'));
    }
    expect(await contents(served)).toEqual(before);
    expect(listed()).toBe(needsSave);

    // The page shows her the text, and a save over it is hers.
    const seen = await read();
    expect(seen).toMatchObject({
      referenceSizes: [{ path: 'guide.md', size: 13 }],
      referenceDocuments: [{ path: 'guide.md', changed: true, text: 'Another guide' }],
    });
    await accepted(save(stateOf(seen)));
    expect(listed()).toBe('ready');
    expect(await read()).toMatchObject({ referenceDocuments: [{ changed: false }] });
    expect(await contents(served)).toEqual(before);
  });

  it('names no author for a save that doesn’t say which documents were read', async () => {
    const { served, listed, ann, read, save } = await withGuide();
    const { hash } = await read();
    await accepted(save({ expectedHash: hash }, { description: 'Edited' }));
    expect(listed()).toBe(needsSave);
    // The same as it is, and as a restore.
    const asItIs = async () => ({ expectedHash: served.hashOf('helper') });
    await accepted(save(await asItIs(), { description: 'Edited' }));
    expect(listed()).toBe(needsSave);
    await accepted(
      callAs(ann, 'bureau.agents.versions.restore', {
        id: 'helper',
        revision: 1,
        ...(await asItIs()),
      }),
    );
    expect(listed()).toBe(needsSave);
    // A definition with no documents is all that was read.
    await accepted(save(await asItIs(), { references: null }));
    expect(listed()).toBe('ready');
    expect(served.hashOf('helper')).not.toBe(hash);
  });

  /** An agent directory on which a hand can act in the middle of a write. */
  async function openWithHand() {
    const workers = fakeWorkers();
    workers.runOnlyFor(ANN);
    const directory = await mkdtemp(join(tmpdir(), 'bureau-worker-agent-'));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const files = agentFileDirectory(directory, { tools: {} });
    const hand: {
      afterRead?: (count: number) => Promise<void>;
      beforeWrite?: () => Promise<void>;
      afterWrite?: () => Promise<void>;
    } = {};
    let reads = 0;
    const served = await open(workers, {
      directory,
      overrides: {
        agentSource: {
          ...files,
          async readSibling(path, options) {
            const answer = await files.readSibling(path, options);
            // A scan says what it read last; a write reads every document afresh.
            if (hand.afterRead !== undefined && !('unlessStamp' in options)) {
              reads += 1;
              await hand.afterRead(reads);
            }
            return answer;
          },
          async write(id, bytes, options) {
            await hand.beforeWrite?.();
            const written = await files.write(id, bytes, options);
            await hand.afterWrite?.();
            return written;
          },
        },
      },
    });
    const { agents } = served.bureau;
    const listed = () => {
      const { state, problem } = agents.list().find(({ id }) => id === 'helper')!;
      return state === 'ready' ? state : `${problem?.code}: ${problem?.message}`;
    };
    const save = async (input: object = {}) => {
      const { referenceDocuments: expectedReferences } = (await agents.detail('helper'))!;
      reads = 0;
      return agents
        .update('helper', definition({ references: ['guide.md'], ...input }), {
          savedBy: ANN,
          expectedHash: served.hashOf('helper'),
          shownHash: served.hashOf('helper'),
          expectedReferences,
        })
        .then(() => 'saved', String);
    };
    await served.put('guide.md', 'Guide');
    await put(served, text('references: [guide.md]'));
    return { served, hand, listed, save, directory };
  }

  it.each([
    ['as it is', 2],
    ['with a change', 3],
  ])('is saved for nobody when a document changes during a save %s', async (_name, last) => {
    const input = (description: string) => (last === 2 ? {} : { description });
    const { served, hand, listed, save } = await openWithHand();
    // The reads before the last check the definition; the last compares what the author read.
    hand.afterRead = async (count) => {
      if (count === last) await served.put('guide.md', 'Another guide');
    };
    expect(await save(input('first'))).toBe('saved');
    await served.bureau.agents.refresh();
    expect(listed()).toBe(needsSave);
    hand.afterRead = async (count) => {
      if (count === last - 1) await served.put('guide.md', 'A third guide');
    };
    expect(await save(input('second'))).toContain('The document "guide.md" has changed');
    expect(listed()).toBe(needsSave);
    delete hand.afterRead;
    expect(await save(input('third'))).toBe('saved');
    expect(listed()).toBe('ready');
  });

  it('is saved for nobody when the file changes during the save', async () => {
    const { served, hand, listed, save, directory } = await openWithHand();
    hand.afterWrite = async () => {
      const saved = await fileOf(served);
      await writeFile(join(directory, 'helper.md'), saved.replace('Work.', 'Rest.'));
    };
    expect(await save({ description: 'Edited' })).toBe('saved');
    expect(listed()).toBe(needsSave);
    delete hand.afterWrite;
    expect(await fileOf(served)).toContain('Rest.');
  });

  it('has a parent whose author is only who saved all of it', async () => {
    const { served, agents, by } = await openForAnn();
    await agents.create('helper', definition(), { savedBy: ANN });
    const lead = `---\nname: Lead\nmodel: ${KNOWN_MODEL}\nchildren: [helper]\n---\nLead.\n`;
    const editorOf = (id: string) => served.bureau.editorOf({ kind: 'agent', id });
    await put(served, lead, 'lead');
    await agents.addReference('lead', 'guide.md', 'Guide', by(ANN, 'lead'));
    await agents.rename('lead', 'chief', { expectedHash: served.hashOf('lead'), actor: ANN });
    expect(await editorOf('chief')).toEqual({ by: 'unknown' });
    // Over her own words both leave her the author.
    const own = { name: 'Lead', model: KNOWN_MODEL, children: ['helper'], instructions: 'Lead.\n' };
    await agents.create('own', own, { savedBy: ANN });
    await agents.addReference('own', 'guide.md', 'Guide', by(ANN, 'own'));
    await agents.rename('own', 'moved', { expectedHash: served.hashOf('own'), actor: ANN });
    expect(await editorOf('moved')).toEqual({ by: 'person', principal: ANN });
  });

  it('names a document that was added, removed or renamed since', async () => {
    const { served, agents, listed, read, stateOf, save } = await withGuide();
    const held = await read();
    await served.put('second.md', 'Second');
    const both = { references: ['guide.md', 'second.md'] };
    expect(await errorOf(save(stateOf(held), both))).toMatchObject(changedOf('second.md'));

    // By hand the file changes with its list, which the hash she holds already refuses.
    const saved = await fileOf(served);
    await put(served, saved.replace('  - guide.md', '  - guide.md\n  - second.md'));
    expect(await errorOf(save(stateOf(held)))).toMatchObject({
      data: { weftCode: 'StaleRevision' },
    });
    const seen = await read();
    expect(seen.referenceDocuments).toMatchObject([
      { path: 'guide.md', changed: false },
      { path: 'second.md', changed: true, text: 'Second' },
    ]);
    await accepted(save({ ...stateOf(seen), shownHash: seen.hash }, both));
    expect(listed()).toBe('ready');

    // Removed from the disk, and put back under another name.
    await rm(join(served.directory, 'second.md'));
    await agents.refresh();
    expect(await errorOf(save(stateOf(await read()), both))).toMatchObject({
      message: expect.stringContaining('second.md'),
      data: { reason: 'missing-reference' },
    });
    await served.put('third.md', 'Second');
    const renamed = { references: ['guide.md', 'third.md'] };
    expect(await errorOf(save(stateOf(seen), renamed))).toMatchObject(changedOf('third.md'));
  });

  it('is under a new name for whoever read its documents', async () => {
    const { served, listed, ann, read, stateOf } = await withGuide();
    const state = stateOf(await read());
    const as = (to: string, id: string, more: object) =>
      accepted(callAs(ann, 'bureau.agents.definitions.rename', { id, to, ...more }));
    const edited = definition({ references: ['guide.md'], description: 'Moved' });
    await as('second', 'helper', { ...state, definition: edited });
    expect(listed('second')).toBe('ready');
    await as('third', 'second', { expectedHash: served.hashOf('second'), definition: edited });
    expect(listed('third')).toBe(needsSave);
  });

  it('keeps its author through an unchanged save by anybody else', async () => {
    const { served, listed, ann } = await withGuide();
    const { hash, referenceDocuments } = (await get(served, 'helper', ann)) as never as {
      hash: string;
      referenceDocuments: { path: string; digest: string }[];
    };
    const input = {
      id: 'helper',
      expectedHash: hash,
      expectedReferences: referenceDocuments.map(({ path, digest }) => ({ path, digest })),
      definition: definition({ references: ['guide.md'] }),
    };
    const method = 'bureau.agents.definitions.update';
    await accepted(callAs(member(served, BOB, false), method, input));
    await served.bureau.agents.refresh();
    expect(listed()).toBe('ready');
    await accepted(rpc(keyed(served), method, input, 'agents-writer-key'));
    await served.bureau.agents.refresh();
    expect(listed()).toBe('ready');
    // And Bob isn't told about the documents.
    expect(await get(served, 'helper', member(served, BOB, false))).toMatchObject({
      referenceSizes: null,
      referenceDocuments: null,
    });
  });

  /** Where the agent Ann saves stands above her Worker, each with the agents it needs. */
  const plain = (more: object = {}) => ({
    name: 'Lead',
    model: KNOWN_MODEL,
    instructions: 'Lead.\n',
    ...more,
  });
  const PLACES: Readonly<Record<string, object>> = {
    'on the Worker': definition(),
    'over a helper on it': plain({ children: ['writer'] }),
    'over a helper of a helper on it': plain({ children: ['middle'] }),
    'on no Worker yet': plain(),
  };
  /** Every way a page has of making whoever uses it the author, from what that page read. */
  const WAYS = ['save', 'restore', 'rename', 'rename with an edit', 'copy', 'move to a Worker'];

  /**
   * Ann's agent `subject` at `place` with a document, which somebody changed by hand since. Its
   * first version ran on her Worker where the agent itself no longer does.
   */
  async function changedUnder(place: string) {
    const opened = await openForAnn();
    const { served, agents } = opened;
    const ann = member(served, ANN, true);
    /** What Ann was sent as text to read, or wrote herself. */
    const shown = new Set([digestOf('Her guide')]);
    await served.put('guide.md', 'Her guide');
    await agents.create('writer', definition(), { savedBy: ANN });
    await agents.create('middle', plain({ children: ['writer'] }), { savedBy: ANN });
    const input = (more: object = {}) => ({
      ...PLACES[place],
      references: ['guide.md'],
      ...more,
    });
    const mine = { expectedReferences: [{ path: 'guide.md', digest: digestOf('Her guide') }] };
    const ask = (name: string, asked: object) =>
      accepted(callAs(ann, `bureau.agents.${name}`, asked));
    const id = 'subject';
    await ask('definitions.create', {
      id,
      definition: definition({ references: ['guide.md'] }),
      ...mine,
    });
    const expectedHash = served.hashOf(id);
    await ask('definitions.update', {
      id,
      expectedHash,
      definition: input({ description: 'Second' }),
      ...mine,
    });
    await served.put('guide.md', 'Another guide');
    await agents.refresh();
    /** The page: it shows each document it is told has changed, and sends back what it read. */
    const page = async (of = id) => {
      const read = (await get(served, of, ann)) as unknown as {
        hash: string;
        referenceDocuments: { path: string; digest: string; changed: boolean; text: string }[];
      };
      for (const { changed, digest, text: content } of read.referenceDocuments) {
        if (changed) shown.add(digestOf(content));
        if (changed) expect(digest).toBe(digestOf(content));
      }
      return {
        expectedHash: read.hash,
        expectedReferences: read.referenceDocuments.map(({ path, digest }) => ({ path, digest })),
      };
    };
    /** Does one of {@link WAYS}, and answers the identifier it leaves the agent under. */
    const go = async (way: string): Promise<string> => {
      if (way === 'rename') {
        await ask('definitions.rename', { id, to: 'renamed', expectedHash: served.hashOf(id) });
        return 'renamed';
      }
      const read = await page();
      if (way === 'copy') {
        const { expectedReferences } = read;
        await ask('definitions.create', { id: 'copied', definition: input(), expectedReferences });
        return 'copied';
      }
      if (way === 'restore') await ask('versions.restore', { id, revision: 1, ...read });
      if (way === 'save') {
        await ask('definitions.update', {
          id,
          definition: input({ description: 'Third' }),
          ...read,
        });
      }
      if (way === 'move to a Worker') {
        const moved = definition({
          references: ['guide.md'],
          description: 'Moved',
          children: null,
        });
        await ask('definitions.update', { id, definition: moved, ...read });
      }
      if (way !== 'rename with an edit') return id;
      const edited = input({ description: 'Renamed' });
      await ask('definitions.rename', { id, to: 'renamed', definition: edited, ...read });
      return 'renamed';
    };
    const editorOf = (of: string) => served.bureau.editorOf({ kind: 'agent', id: of });
    return { ...opened, ann, page, go, shown, digestOf, editorOf, ask };
  }

  it.each(Object.keys(PLACES).flatMap((place) => WAYS.map((way) => [place, way] as const)))(
    'names its author only for documents she was shown: %s, %s',
    async (place, way) => {
      const { served, agents, page, go, shown, digestOf, editorOf } = await changedUnder(place);
      const left = await go(way);
      await agents.refresh();
      const now = digestOf('Another guide');
      if (way === 'rename') {
        // Nothing was read, so nobody is its author, and its page still shows the document.
        expect(await editorOf(left)).toEqual({ by: 'unknown' });
        expect(shown.has(now)).toBe(false);
        await page(left);
        expect(shown.has(now)).toBe(true);
        return;
      }
      expect(await editorOf(left)).toEqual({ by: 'person', principal: ANN });
      expect(shown.has(now)).toBe(true);
      expect(await get(served, left, member(served, ANN, true))).toMatchObject({
        referenceDocuments: [{ changed: false }],
      });
    },
  );

  it('is asked for by an agent above it whose own file somebody else changed', async () => {
    const { served, agents, listed } = await openForAnn();
    const ann = member(served, ANN, true);
    await agents.create('writer', definition(), { savedBy: ANN });
    await agents.create('middle', plain({ children: ['writer'] }), { savedBy: ANN });
    // The names are in no useful order, so neither is the reading of them.
    const above = { chief: ['middle'], lead: ['writer'], zeta: ['chief'] };
    for (const [id, children] of Object.entries(above)) {
      await agents.create(id, plain({ children }), { savedBy: ANN });
      expect(listed(id)).toBe('ready');
    }
    const waits = (helper: string) =>
      `needs-setup: The helper "${helper}" can't run for this agent now: This host has several people, so this file has to be saved in Interborough by the person who paired the helper's Worker.`;
    for (const id of ['lead', 'chief']) {
      const saved = await fileOf(served, id);
      await put(served, saved.replace('Lead.', 'Lead for Bob.'), id);
    }
    expect(listed('lead')).toBe(waits('writer'));
    expect(listed('chief')).toBe(waits('middle'));
    expect(listed('zeta')).toBe(
      `needs-setup: The helper "chief" can't run now: ${waits('middle').replace('needs-setup: ', '')}`,
    );
    expect(listed('middle')).toBe('ready');
    const refused = await served.bureau.tasks.start('lead', 'go', {}).then(String, String);
    expect(refused).toContain('has to be saved in Interborough');

    // To somebody else each is over a Worker that isn't paired, which says nothing of who saved it.
    const agentsFor = async (handler: Handler) => {
      const { agents: rows } = await accepted(
        callAs(handler, 'bureau.agents.definitions.list', { limit: 50 }),
      );
      return new Map(
        (rows as { id: string; problem: { message: string } | null }[]).map((row) => [
          row.id,
          row.problem?.message,
        ]),
      );
    };
    const theirs = await agentsFor(member(served, BOB, false));
    expect(theirs.get('lead')).toBe(`The helper "writer" can't run now: ${NOT_PAIRED}`);
    for (const message of theirs.values()) expect(message ?? '').not.toContain('several people');

    // Each is saved as it is, by Ann alone.
    for (const id of ['lead', 'chief']) {
      const { hash, definition: held } = (await get(served, id, ann)) as never as {
        hash: string;
        definition: object;
      };
      const asked = { id, expectedHash: hash, shownHash: hash, definition: held };
      await accepted(callAs(member(served, BOB, false), 'bureau.agents.definitions.update', asked));
      expect(listed(id)).toContain('needs-setup');
      await accepted(callAs(ann, 'bureau.agents.definitions.update', asked));
      expect(listed(id)).toBe('ready');
    }
    expect(listed('zeta')).toBe('ready');
  });

  it('is a change of its agent for nobody from whom it is withheld', async () => {
    const workers = fakeWorkers();
    workers.runOnlyFor(ANN);
    const directory = await mkdtemp(join(tmpdir(), 'bureau-worker-agent-'));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const files = agentFileDirectory(directory, { tools: {} });
    // A change names the agents in their own order, whatever order the directory lists them in.
    const load = async () => {
      const loaded = await files.load();
      return loaded.toSorted((left, right) => (left.id < right.id ? 1 : -1));
    };
    const served = await open(workers, {
      directory,
      overrides: { agentSource: { ...files, load } },
    });
    const { agents } = served.bureau;
    const parent = `---\nname: Lead\nmodel: ${KNOWN_MODEL}\nchildren: [helper]\n---\nLead.\n`;
    const changes: { mine: unknown; theirs: unknown }[] = [];
    agents.onChange(({ seenBy, ...mine }) => {
      changes.push({ mine, theirs: seenBy?.((row) => row.worker !== undefined) });
    });
    /** What was reported while `act` ran. */
    const during = async (act: () => Promise<unknown>) => {
      changes.length = 0;
      await act();
      return structuredClone(changes);
    };
    const judged = async (standing: WorkerStanding | undefined) => {
      workers.set(INSTALLATION, standing);
      await agents.refresh();
    };
    const only = (kind: 'added' | 'changed', ids: string[], rejected: string[]) => ({
      added: [] as string[],
      changed: [] as string[],
      removed: [],
      [kind]: ids,
      rejected,
    });
    // A save is one change to both, but only Ann reads that it can run.
    const [saved, author] = await during(() =>
      agents.create('helper', definition(), { savedBy: ANN }),
    );
    expect(saved!.theirs).toEqual(only('added', ['helper'], ['helper']));
    expect(author).toEqual({ mine: only('changed', ['helper'], []), theirs: undefined });
    const [led] = await during(() => put(served, parent, 'lead'));
    expect(led).toEqual({
      mine: only('added', ['lead'], ['lead']),
      theirs: only('added', ['lead'], ['lead']),
    });
    // Ann's save of what a hand wrote is what lets it run, which is news to her alone.
    const lead = {
      name: 'Lead',
      model: KNOWN_MODEL,
      children: ['helper'],
      instructions: 'Lead.\n',
    };
    const expectedHash = served.hashOf('lead');
    const save = { savedBy: ANN, expectedHash, shownHash: expectedHash };
    const taken = await during(() => agents.update('lead', lead, save));
    expect(taken).toEqual([{ mine: only('changed', ['lead'], []), theirs: undefined }]);

    for (const standing of ['worker-choice-not-offered', undefined] as const) {
      const ids = ['helper', 'lead'];
      expect(await during(() => judged(standing))).toEqual([
        {
          mine: only('changed', ids, standing === undefined ? [] : ids),
          theirs: undefined,
        },
      ]);
    }
    // An edit of the file is a change to everybody.
    const unedited = await fileOf(served);
    const edited = unedited.replace('Work.', 'Rest.');
    expect(await during(() => put(served, edited))).toEqual([
      {
        mine: only('changed', ['helper', 'lead'], ['helper', 'lead']),
        theirs: only('changed', ['helper'], ['helper']),
      },
    ]);
  });

  /** An agent and its helper that Ann saved, both on a model of this host, and what she does next. */
  async function onNoWorker() {
    const opened = await openForAnn();
    const { served, agents, listed, by } = opened;
    const ann = member(served, ANN, true);
    await agents.create('helper', plain({ name: 'Helper' }), { savedBy: ANN });
    await agents.create('lead', plain({ children: ['helper'] }), { savedBy: ANN });
    type Detail = {
      hash: string;
      text: string;
      textChange: {
        text: string;
        lastSaved: { revision: number; savedAt: string; text: string | null } | null;
      } | null;
    };
    const read = async (id = 'lead', handler: Handler = ann) =>
      (await get(served, id, handler)) as unknown as Detail;
    const lead = (more: object = {}) => plain({ children: ['helper'], ...more });
    const ask = (name: string, asked: object) =>
      accepted(callAs(ann, `bureau.agents.${name}`, asked), name);
    /** Edits the agent's own text outside the operations. */
    const byHand = async (words: string, id = 'lead') => {
      const held = await fileOf(served, id);
      await put(served, held.replace(/---\n[^-]*$/, `---\n${words}\n`), id);
    };
    /** What a save of `id` sends when its page showed the file. */
    const shown = async (id = 'lead') => {
      const { hash } = await read(id);
      return { expectedHash: hash, shownHash: hash };
    };
    const author = (id = 'lead') => served.bureau.editorOf({ kind: 'agent', id });
    /** Moves the helper to Ann's Worker, and answers how the agent above it is listed. */
    const withWorker = async (id = 'lead') => {
      await agents.update('helper', definition(), by(ANN));
      return listed(id);
    };
    return { ...opened, ann, read, lead, ask, byHand, shown, author, withWorker };
  }
  const HERS = { by: 'person', principal: ANN } as const;
  const NOBODY = { by: 'unknown' } as const;
  const HAS_TO_BE_SAVED = 'has to be saved in Interborough';

  /** Every way to save an agent, by the identifier it leaves, and what it sends of `asked`. */
  type Ask = Awaited<ReturnType<typeof onNoWorker>>['ask'];
  const SAVES: Readonly<
    Record<string, (ask: Ask, lead: object, asked: { expectedHash: string }) => Promise<string>>
  > = {
    'a changed setting': async (ask, input, asked) => {
      const changed = { ...input, limits: { steps: 7 } };
      await ask('definitions.update', { id: 'lead', definition: changed, ...asked });
      return 'lead';
    },
    'a save that changes nothing': async (ask, input, asked) => {
      await ask('definitions.update', { id: 'lead', definition: input, ...asked });
      return 'lead';
    },
    'an edit under a new identifier': async (ask, input, asked) => {
      const changed = { ...input, description: 'Moved' };
      await ask('definitions.rename', { id: 'lead', to: 'chief', definition: changed, ...asked });
      return 'chief';
    },
  };
  /** The ways that take the file over from its author, so none of them says it was shown. */
  const PARTS: typeof SAVES = {
    'a copy': async (ask, input) => {
      await ask('definitions.create', { id: 'copied', definition: input, copyOf: 'lead' });
      return 'copied';
    },
    'a new identifier': async (ask, _input, { expectedHash }) => {
      await ask('definitions.rename', { id: 'lead', to: 'chief', expectedHash });
      return 'chief';
    },
    'an added document': async (ask, _input, { expectedHash }) => {
      const document = { name: 'guide.md', content: 'Guide' };
      await ask('definitions.addreference', { id: 'lead', expectedHash, ...document });
      return 'lead';
    },
  };
  const ALL_SAVES = { ...SAVES, ...PARTS };

  it.each(Object.keys(ALL_SAVES))(
    'names nobody for text a hand put there when the save doesn’t say it was shown: %s',
    async (way) => {
      const { ask, lead, byHand, read, author, withWorker } = await onNoWorker();
      await byHand('Lead for Bob.');
      const { hash } = await read();
      const input = lead({ instructions: 'Lead for Bob.\n' });
      const left = await ALL_SAVES[way]!(ask, input, { expectedHash: hash });
      expect(await author(left)).toEqual(NOBODY);
      // What was saved is saved, and the page of the agent it left still shows the text.
      expect(await read(left)).toMatchObject({
        text: expect.stringContaining('Lead for Bob.'),
        textChange: { lastSaved: left === 'lead' ? { revision: 1 } : null },
      });
      expect(await withWorker(left)).toContain(HAS_TO_BE_SAVED);
    },
  );

  it.each(Object.keys(SAVES))(
    'names whoever was shown the text a hand put there: %s',
    async (way) => {
      const { ask, lead, byHand, shown, read, author, withWorker } = await onNoWorker();
      await byHand('Lead for Bob.');
      const input = lead({ instructions: 'Lead for Bob.\n' });
      const left = await SAVES[way]!(ask, input, await shown());
      expect(await author(left)).toEqual(HERS);
      expect(await read(left)).toMatchObject({ textChange: null });
      expect(await withWorker(left)).toBe('ready');
    },
  );

  it.each(Object.keys(ALL_SAVES))(
    'names whoever saves a file that no hand changed: %s',
    async (way) => {
      const { ask, lead, read, author, withWorker } = await onNoWorker();
      const { hash, textChange } = await read();
      expect(textChange).toBeNull();
      const left = await ALL_SAVES[way]!(ask, lead(), { expectedHash: hash });
      expect(await author(left)).toEqual(HERS);
      expect(await read(left)).toMatchObject({ textChange: null });
      expect(await withWorker(left)).toBe('ready');
    },
  );

  it.each([...Object.keys(SAVES), 'a restored version'])(
    'names nobody for a key that says the text was shown, and the next person reads it: %s',
    async (way) => {
      const { served, read, lead, byHand, shown, author } = await onNoWorker();
      await byHand('Lead for Bob.');
      const asKey: Ask = (name, asked) =>
        accepted(rpc(keyed(served), `bureau.agents.${name}`, asked, 'agents-writer-key'), name);
      const input = lead({ instructions: 'Lead for Bob.\n' });
      const asked = await shown();
      if (!Object.hasOwn(SAVES, way)) {
        // The text a person saved is there again, and there is nothing to read.
        await asKey('versions.restore', { id: 'lead', revision: 1, ...asked });
        expect(await author()).toEqual(NOBODY);
        return;
      }
      const left = await SAVES[way]!(asKey, input, asked);
      expect(await author(left)).toEqual(NOBODY);
      expect(await read(left)).toMatchObject({
        text: expect.stringContaining('Lead for Bob.'),
        textChange: { lastSaved: left === 'lead' ? { revision: 1 } : null },
      });
    },
  );

  it.each(Object.keys(PARTS))(
    'names nobody but its author for a file somebody else saved: %s',
    async (way) => {
      const { served, agents, ask, lead, read, author, by, withWorker } = await onNoWorker();
      await agents.update('lead', lead({ description: 'Bob’s' }), by(BOB, 'lead'));
      const { hash, textChange } = await read();
      expect(textChange).toBeNull();
      const input = lead({ description: 'Bob’s' });
      const left = await ALL_SAVES[way]!(ask, input, { expectedHash: hash });
      expect(await author(left)).toEqual(NOBODY);
      expect(served.bureau.agents.list().find(({ id }) => id === left)?.state).toBe('ready');
      expect(await withWorker(left)).toContain(HAS_TO_BE_SAVED);
    },
  );

  it('shows what changed since a person last saved it, and the whole text when nobody did', async () => {
    const { served, agents, ann, read, lead, ask, byHand, shown } = await onNoWorker();
    const saved = await fileOf(served, 'lead');
    await byHand('Lead for Bob.');
    const { text: held, textChange } = await read();
    expect(held).toContain('Lead for Bob.');
    expect(textChange).toEqual({
      text: held,
      lastSaved: { revision: 1, savedAt: expect.any(String), text: saved },
    } as never);
    // A version that a hand wrote is no save, and one that wasn't shown is none either.
    await byHand('Lead for Eve.');
    const { hash } = await read();
    const input = lead({ instructions: 'Lead for Eve.\n', description: 'Second' });
    await ask('definitions.update', { id: 'lead', expectedHash: hash, definition: input });
    const unshown = await read();
    expect(unshown.textChange?.lastSaved).toMatchObject({ revision: 1 });
    expect(unshown.textChange?.lastSaved?.text).not.toContain('Second');
    // Saved as shown, the next change is told from there.
    await ask('definitions.update', { id: 'lead', definition: input, ...(await shown()) });
    expect(await read()).toMatchObject({ textChange: null });
    await byHand('Lead for Zoe.');
    const later = await read();
    expect(later.textChange?.lastSaved?.text).toContain('Lead for Eve.');

    await put(served, saved, 'wild');
    expect(await read('wild')).toMatchObject({ text: saved, textChange: { lastSaved: null } });
    // Prompts a new chat offers are in the text, and an operation can't put them back.
    await agents.update('wild', lead(), {
      savedBy: ANN,
      expectedHash: served.hashOf('wild'),
      shownHash: served.hashOf('wild'),
    });
    await put(served, saved.replace('---\nLead.', 'examples: [Ask me]\n---\nLead.'), 'wild');
    expect(await read('wild')).toMatchObject({ textChange: { lastSaved: { text: null } } });
    // It is part of the page of whoever can save the agent as it is.
    await accepted(
      callAs(ann, 'bureau.agents.definitions.create', { id: 'desk', definition: definition() }),
    );
    await put(served, text().replace('Work.', 'Rest.'), 'desk');
    expect(await read('desk')).toMatchObject({ textChange: { lastSaved: { revision: 1 } } });
    expect(await read('desk', member(served, BOB, false))).toMatchObject({ textChange: null });
  });

  it('has no changed text when a hand changed only a document or put the text back', async () => {
    const { served, agents, ann, read, ask, byHand, withWorker, author, lead } = await onNoWorker();
    await byHand('Lead for Bob.');
    await byHand('Lead.');
    const { hash, textChange } = await read();
    expect(textChange).toBeNull();
    await ask('definitions.update', { id: 'lead', expectedHash: hash, definition: lead() });
    expect(await author()).toEqual(HERS);
    expect(await withWorker()).toBe('ready');

    // Saved here without saying which documents were read, which is nothing about its text.
    await served.put('guide.md', 'Guide');
    const input = plain({ references: ['guide.md'] });
    await accepted(
      callAs(ann, 'bureau.agents.definitions.create', { id: 'reads', definition: input }),
    );
    expect(await author('reads')).toEqual(NOBODY);
    expect(await read('reads')).toMatchObject({ textChange: null });
    await served.put('guide.md', 'Another guide');
    await agents.refresh();
    expect(await read('reads')).toMatchObject({
      textChange: null,
      referenceDocuments: [{ changed: true }],
    });
  });

  it('is saved for nobody over text that came after what was shown', async () => {
    const { ann, read, lead, ask, byHand, shown, author } = await onNoWorker();
    await byHand('Lead for Bob.');
    const state = await shown();
    await byHand('Lead for Eve.');
    const input = lead({ instructions: 'Lead for Eve.\n', description: 'Edited' });
    const save = { id: 'lead', definition: input, ...state };
    const refused = await callAs(ann, 'bureau.agents.definitions.update', save);
    expect(refused.error).toMatchObject({ data: { weftCode: 'StaleRevision' } });
    // The version it replaces is the one on disk, and the one that was shown isn't.
    const { hash: expectedHash } = await read();
    await ask('definitions.update', { ...save, expectedHash });
    expect(await author()).toEqual(NOBODY);
    expect(await read()).toMatchObject({
      text: expect.stringContaining('Edited'),
      textChange: { lastSaved: { revision: 1 } },
    });
  });

  it('is refused when a hand changes the file between the check and the write', async () => {
    const { served, hand, save, listed } = await openWithHand();
    const held = await fileOf(served);
    const other = held.replace('Work.', 'Work for Bob.');
    hand.beforeWrite = async () => {
      delete hand.beforeWrite;
      await served.put('helper.md', other);
    };
    expect(await save({ description: 'Edited' })).toContain('has changed since it was read');
    await served.bureau.agents.refresh();
    expect(await fileOf(served)).toBe(other);
    expect(listed()).toBe(needsSave);
    expect(await served.bureau.editorOf({ kind: 'agent', id: 'helper' })).toEqual(NOBODY);
  });

  it('is restored for whoever was shown the file, to a version somebody saved here', async () => {
    const { read, ask, byHand, shown, author } = await onNoWorker();
    await byHand('Lead for Bob.');
    const restoreTo = (revision: number, asked: object) =>
      ask('versions.restore', { id: 'lead', revision, ...asked });
    await restoreTo(1, await shown());
    expect(await author()).toEqual(HERS);
    expect(await read()).toMatchObject({ textChange: null });
    // The second version is the hand's own, which the page of the file as it is doesn't show.
    await restoreTo(2, await shown());
    expect(await author()).toEqual(NOBODY);
    expect(await read()).toMatchObject({
      text: expect.stringContaining('Lead for Bob.'),
      textChange: { lastSaved: { revision: 3 } },
    });
    const { hash } = await read();
    await restoreTo(1, { expectedHash: hash });
    expect(await author()).toEqual(NOBODY);
  });

  it('needs its text shown on the Worker too', async () => {
    const { served, agents, listed, by } = await openForAnn();
    await agents.create('helper', definition(), { savedBy: ANN });
    const saved = await fileOf(served);
    await put(served, saved.replace('Work.', 'Work for Bob.'));
    const held = definition({ instructions: 'Work for Bob.\n' });
    await agents.update('helper', held, by(ANN));
    expect(listed()).toBe(needsSave);
    await agents.update('helper', { ...held, description: 'Edited' }, by(ANN));
    expect(listed()).toBe(needsSave);
    const shownHash = served.hashOf('helper');
    await agents.update('helper', { ...held, description: 'Edited' }, { ...by(ANN), shownHash });
    expect(listed()).toBe('ready');
  });

  it.each(['chief', 'guided'])(
    'shows the text of an agent whose stored versions say nothing of it: %s',
    async (id) => {
      const stored = JSON.parse(
        await readFile(
          join(import.meta.dir, '__fixtures__/stored-formats/agents-saved-by-main.json'),
          'utf8',
        ),
      ) as Record<'files' | 'records', Record<string, string>>;
      const directory = await mkdtemp(join(tmpdir(), 'bureau-worker-agent-'));
      cleanups.push(() => rm(directory, { recursive: true, force: true }));
      for (const [name, content] of Object.entries(stored.files)) {
        await mkdir(dirname(join(directory, name)), { recursive: true });
        await writeFile(join(directory, name), content);
      }
      const storage = new MemoryStorage();
      for (const [key, value] of Object.entries(stored.records)) {
        await storage.put(key, new TextEncoder().encode(value));
      }
      const workers = fakeWorkers();
      workers.runOnlyFor(ANN);
      const served = await open(workers, { directory, overrides: { storage } });
      const ann = member(served, ANN, true);
      const save = async (more: object) => {
        const { hash, definition: held, referenceDocuments } = await get(served, id, ann);
        const expectedReferences = (
          (referenceDocuments ?? []) as { path: string; digest: string }[]
        ).map(({ path, digest }) => ({ path, digest }));
        const asked = { id, definition: held, expectedHash: hash, expectedReferences, ...more };
        await accepted(callAs(ann, 'bureau.agents.definitions.update', asked));
        return served.bureau.editorOf({ kind: 'agent', id });
      };
      expect(await get(served, id, ann)).toMatchObject({
        textChange: {
          text: expect.stringContaining('Lead for Bob.'),
          lastSaved: id === 'guided' ? { revision: 1 } : null,
        },
      });
      expect(await save({})).toEqual(NOBODY);
      expect(await save({ shownHash: served.hashOf(id) })).toEqual(HERS);
      expect(await get(served, id, ann)).toMatchObject({ textChange: null });
    },
  );

  it('is compared with what a person saved, however often a document changed since', async () => {
    const { served, agents, ann, read, byHand } = await onNoWorker();
    await served.put('guide.md', 'Guide');
    const input = plain({ references: ['guide.md'] });
    await accepted(
      callAs(ann, 'bureau.agents.definitions.create', {
        id: 'reads',
        definition: input,
        expectedReferences: [{ path: 'guide.md', digest: digestOf('Guide') }],
      }),
    );
    for (let change = 1; change <= 51; change += 1) {
      await served.put('guide.md', `Guide ${change}`);
      await agents.refresh();
    }
    await byHand('Lead for Bob.', 'reads');
    expect(await read('reads')).toMatchObject({ textChange: { lastSaved: { revision: 1 } } });
  });

  it.each([
    ['put back', async (served: Served, saved: string) => put(served, saved, 'lead')],
    [
      'removed',
      async (served: Served) => {
        await rm(join(served.directory, 'lead.md'));
        await served.bureau.agents.refresh();
      },
    ],
  ])(
    'is unread in a copy of a file that was %s before the copy was saved',
    async (_what, change) => {
      const { served, read, lead, ask, byHand, author } = await onNoWorker();
      const saved = await fileOf(served, 'lead');
      await byHand('Lead for Bob.');
      const { hash: copyOfHash } = await read();
      await change(served, saved);
      const input = lead({ instructions: 'Lead for Bob.\n' });
      await ask('definitions.create', {
        id: 'copied',
        definition: input,
        copyOf: 'lead',
        copyOfHash,
      });
      expect(await author('copied')).toEqual(NOBODY);
      expect(await read('copied')).toMatchObject({ textChange: { lastSaved: null } });
    },
  );

  it('is as its author saved it in a copy of the file they read', async () => {
    const { read, lead, ask, author } = await onNoWorker();
    const { hash: copyOfHash } = await read();
    await ask('definitions.create', {
      id: 'copied',
      definition: lead(),
      copyOf: 'lead',
      copyOfHash,
    });
    expect(await author('copied')).toEqual(HERS);
    expect(await read('copied')).toMatchObject({ textChange: null });
  });

  it('is said of a save that leaves it unread, and of no other', async () => {
    const { served, ann, read, lead, byHand, shown } = await onNoWorker();
    const UNREAD = expect.stringContaining('a signed-in person has to open the agent');
    const input = lead({ instructions: 'Lead for Bob.\n' });
    const saving = (asked: object, handler?: Handler) => {
      const params = { id: 'lead', definition: input, ...asked };
      const method = 'bureau.agents.definitions.update';
      return accepted(
        handler === undefined
          ? rpc(keyed(served), method, params, 'agents-writer-key')
          : callAs(handler, method, params),
      );
    };
    await byHand('Lead for Bob.');
    const { hash: expectedHash } = await read();
    for (const definition of [input, { ...input, description: 'Edited' }]) {
      const asked = { definition, ...(await shown()) };
      expect(await saving(asked)).toMatchObject({ warning: UNREAD });
      const { hash } = await read();
      expect(await saving({ definition, expectedHash: hash }, ann)).toMatchObject({
        warning: UNREAD,
      });
    }
    const edited = await read();
    expect(edited.hash).not.toBe(expectedHash);
    const definition = { ...input, description: 'Edited' };
    expect(await saving({ definition, ...(await shown()) }, ann)).not.toHaveProperty('warning');
    // Nothing is left to read, so a key's save leaves nothing to say.
    expect(await saving({ definition, ...(await shown()) })).not.toHaveProperty('warning');
  });

  it('is said of a new identifier while the file under it holds text to read', async () => {
    const { ann, read, lead, byHand, shown } = await onNoWorker();
    const UNREAD = expect.stringContaining('a signed-in person has to open the agent');
    const renaming = (id: string, to: string, asked: object) =>
      accepted(callAs(ann, 'bureau.agents.definitions.rename', { id, to, ...asked }));
    await byHand('Lead for Bob.');
    const { hash: expectedHash } = await read();
    const moved = { from: 'lead', to: 'chief', phase: 'cutover', warning: UNREAD };
    // Asked again, the same change answers the same.
    for (let asked = 0; asked < 2; asked += 1) {
      expect(await renaming('lead', 'chief', { expectedHash })).toMatchObject(moved);
      expect(await read('chief')).toMatchObject({ textChange: { lastSaved: null } });
    }
    const definition = lead({ instructions: 'Lead for Bob.\n', description: 'Moved' });
    const edited = { definition, ...(await shown('chief')) };
    expect(await renaming('chief', 'head', edited)).not.toHaveProperty('warning');
    expect(await read('head')).toMatchObject({ textChange: null });
  });

  it('is not said of a save that puts the last saved text back, which names nobody', async () => {
    const { ask, read, lead, byHand, author, withWorker } = await onNoWorker();
    await byHand('Lead for Bob.');
    const { hash: expectedHash } = await read();
    const asked = { id: 'lead', expectedHash, definition: lead() };
    expect(await ask('definitions.update', asked)).not.toHaveProperty('warning');
    expect(await author()).toEqual(NOBODY);
    expect(await read()).toMatchObject({ textChange: null });
    // Like any agent nobody is recorded for, it waits once a Worker is involved, and says so there.
    expect(await withWorker()).toContain(HAS_TO_BE_SAVED);
  });

  it('is shown to whoever can save the agent, once nothing else is wrong with its file', async () => {
    const { served, read, lead, byHand, ask } = await onNoWorker();
    await byHand('Lead for Bob.');
    expect(await read()).toMatchObject({ textChange: { lastSaved: { revision: 1 } } });
    const asked = { id: 'lead' };
    const byReader = rpc(
      keyed(served),
      'bureau.agents.definitions.get',
      asked,
      'agents-reader-key',
    );
    expect(await accepted(byReader)).toMatchObject({ textChange: null });

    const held = await fileOf(served, 'lead');
    await put(served, held.replace(KNOWN_MODEL, 'anthropic/no-such-model'), 'lead');
    const wrong = await read();
    expect(wrong).toMatchObject({ state: 'invalid', textChange: null });
    const input = lead({ instructions: 'Lead for Bob.\n' });
    await ask('definitions.update', { id: 'lead', expectedHash: wrong.hash, definition: input });
    expect(await read()).toMatchObject({ textChange: { lastSaved: { revision: 1 } } });
  });

  it('leaves its author to a change of a part of the file they saved', async () => {
    const workers = fakeWorkers();
    workers.runOnlyFor(ANN);
    const { catalog, dispose } = await createAgentFileFixture({
      workerFileAgents: workers.option,
      revisionStore: textValueStore(new MemoryStorage()),
    });
    cleanups.push(dispose);
    const { hash } = await catalog.create('lead', plain(), { savedBy: ANN });
    expect(await catalog.documentsSavedBy('lead', HERS, hash)).toEqual([]);
    expect(await catalog.documentsSavedBy('lead', HERS, 'a'.repeat(64))).toBeUndefined();
  });

  it('asks for nothing on a host for one person', async () => {
    const served = await open(fakeWorkers());
    const lead = plain({ children: ['helper'] });
    await accepted(create(served, 'helper', definition()));
    await accepted(create(served, 'lead', lead));
    const saved = await fileOf(served, 'lead');
    await put(served, saved.replace('Lead.', 'Lead for Bob.'), 'lead');
    expect(await get(served, 'lead')).toMatchObject({ state: 'ready', textChange: null });
    await accepted(update(served, { ...lead, description: 'Edited' }, 'lead'));
    expect(await get(served, 'lead')).toMatchObject({ state: 'ready', textChange: null });
  });
});
