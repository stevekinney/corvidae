/**
 * COR-3670 — an agent file names a paired Worker, the connection and model on it, and who pays. The
 * file keeps what it says through every way it is stored, and a file or a write that a Worker can't
 * honor is refused at the key.
 *
 * The host's half is a stand-in here: a set of Workers whose standing the test sets, and a call that
 * counts. The real one is Interborough's `worker-agent.test.ts`.
 */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { definePlugin } from '@lostgradient/interborough-plugin';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import type { AgentFileDefinition } from './agent-file';
import type { AgentWorkerChoice, WorkerFileAgents, WorkerStanding } from './agent-file-worker';
import { createBureauHandler } from './http/create-bureau-handler';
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
import { KNOWN_MODEL } from './testing/agent-file-fixtures.test-support';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  await disposeServed();
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

const INSTALLATION = '742839c3-c8cf-4b11-b747-0c8f85e8751f';
const OTHER = '0d9f7a52-6f0e-4a55-9a3b-2f6f1f0f8f10';
const WORKER = { installation: INSTALLATION, billing: 'api-key' };
const NOT_PAIRED = "This Worker isn't paired.";
const NOT_OFFERED = "This Worker doesn't offer that model on that connection.";

/** The host's Workers: every one can be used until the test says why one can't. */
function fakeWorkers() {
  let revision = 1;
  const standings = new Map<string, WorkerStanding>();
  const asked: AgentWorkerChoice[] = [];
  const option: WorkerFileAgents = {
    revision: () => revision,
    standing: (choice) => standings.get(choice.installationId),
    generate: (choice) => async () => {
      asked.push(choice);
      return { content: 'from the Worker', toolCalls: [] };
    },
  };
  return {
    option,
    asked,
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
  const { model, worker } = (await get(served, id))['definition'] as AgentFileDefinition;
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
const contents = async (served: Served) =>
  Object.fromEntries(
    await Promise.all(
      (await readdir(served.directory)).map(
        async (name) => [name, await readFile(join(served.directory, name), 'utf8')] as const,
      ),
    ),
  );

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
    const plan = { installation: OTHER, billing: 'plan' };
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
    const task = await served.bureau.tasks.start('helper', 'go', {});
    expect((await task.result()).content).toBe('from the Worker');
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
    await (await served.bureau.tasks.start('helper', 'go', {})).result();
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
    await (await served.bureau.tasks.start('helper', 'go', {})).result();
    const tried = await accepted(tryAgent(served, definition()));
    await waitUntil(
      async () => (await served.bureau.tasks.get(String(tried['taskId'])))?.status === 'completed',
      { message: 'the tried agent answered' },
    );
    expect(offered).toEqual([[], []]);
    const models = await accepted(
      callAs(served.local, 'bureau.agents.models', { agentName: 'helper' }),
    );
    expect(models).toMatchObject({
      kind: 'fixed',
      selectable: false,
      models: [{ provider: 'worker', model: 'openai/gpt-5', displayName: 'gpt-5' }],
    });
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
  Object.assign((request: Request) => served.keyed(request), {}) as Handler;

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
        problem: { code: 'needs-setup', message, issues: null },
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
    const asKey = (method: string, input: object) =>
      rpc(byKey, method, input, 'agents-writer-key') as Promise<Answer>;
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

  it('is not paired on a Bureau whose host has no Workers', async () => {
    const served = await serve();
    await put(served, text());
    expect(await get(served)).toMatchObject({
      problem: { code: 'needs-setup', message: NOT_PAIRED },
    });
  });
});
