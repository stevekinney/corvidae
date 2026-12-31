/**
 * Which folders a Codex agent may work in, over every operation that saves an agent and every way
 * a run of one starts: a person's agent works in any folder. One that anybody else saves or starts
 * works outside the folders the host names as its own, and the refusal names the folder.
 */
import { type AuthenticatedPrincipal } from '@lostgradient/backchannel';
import { generateEncryptionKey } from '@lostgradient/cryptography';
import type { ExternalTurnInput } from '@lostgradient/operative';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { StartTaskOptions } from './bureau-types/tasks';
import { workflowFileDirectory } from './sources/workflow-file-directory';
import { type FileBureauHarness, startFileBureau } from './testing/agent-file-bureau.test-support';
import { type Answer, memberOf, serveCallers } from './testing/expired-reviews.test-support';
import { CHECK, createCheckValidator } from './testing/goal-fixtures.test-support';
import { workflowFileText } from './testing/workflow-file-fixtures.test-support';
import { createVendorCatalog } from './testing/vendor-catalog.test-support';

const OWN = '/host/home/agents';
const ELSEWHERE = '/projects/notes';
const UNREADABLE = '/projects/unreadable';

const owned = { owner: 'owner:administrator', manages: true };
const CALLERS = {
  key: memberOf('administrator', { ...owned, method: 'api-key' }),
  app: { ...memberOf('administrator', owned), method: 'connector-token' },
  person: memberOf('administrator', owned),
} satisfies Record<string, AuthenticatedPrincipal>;
type Caller = keyof typeof CALLERS;

const harnesses: FileBureauHarness[] = [];
const directories: string[] = [];
afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.dispose();
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});

/** A directory of workflow files with one, `notes`, whose only step runs the agent `writer`. */
async function workflowDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'bureau-working-folders-'));
  directories.push(directory);
  const steps = [
    { kind: 'activity', handler: 'agent', input: { agent: 'writer', message: 'Go.' } },
  ];
  await writeFile(
    join(directory, 'notes.json'),
    workflowFileText('notes', { agent: 'writer', trigger: { kind: 'manual' }, steps }),
  );
  return directory;
}

async function world() {
  const turns: ExternalTurnInput[] = [];
  const harness = await startFileBureau({
    overrides: {
      id: 'working-folders',
      hooks: {},
      validators: [createCheckValidator()],
      answerEncryption: { current: await generateEncryptionKey() },
      workflowSource: workflowFileDirectory(await workflowDirectory(), { watch: false }),
      savedAgentRenameRecovery: { exclusiveSourceAndScheduleOwner: true },
      onDiagnostic: () => undefined,
      overlapsOwnFolder: async (directory) => {
        if (directory === UNREADABLE) throw new Error('The folders cannot be read.');
        return directory === OWN;
      },
      codexFileAgent: (definition) => ({
        runner: {
          name: 'codex',
          directory: definition.codex!.workingDirectory,
          async *runTurn(input) {
            turns.push(input);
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
    },
  });
  harnesses.push(harness);
  const { bureau, directory } = harness;
  const { rpc, post } = serveCallers(bureau, CALLERS);
  const files = async () => {
    const names = await readdir(directory);
    const agents = names.filter((name) => name.endsWith('.md')).toSorted();
    return Promise.all(
      agents.map(async (name) => [name, await readFile(join(directory, name), 'utf8')]),
    );
  };
  return {
    bureau,
    turns,
    files,
    post,
    call: (who: Caller, method: string, params: object) => rpc(who, `bureau.${method}`, params),
    async saved(folder: string, id = 'writer') {
      const { hash } = await bureau.agents.create(id, definitionIn(folder));
      return hash;
    },
  };
}
type World = Awaited<ReturnType<typeof world>>;

const definitionIn = (folder: string, changes: object = {}) => ({
  name: 'Writer',
  model: 'codex/gpt-5',
  codex: { workingDirectory: folder },
  instructions: 'Write well.\n',
  ...changes,
});

function expectRefused({ error }: Answer, folder = OWN): void {
  expect(error?.message).toContain(`"${folder}"`);
  expect(error?.data).toMatchObject({ httpStatus: 422, reason: 'working-folder-not-allowed' });
}

/** Each operation that saves an agent, as the parameters it takes to leave one in `folder`. */
const SAVES: Record<
  string,
  { method: string; prepare: (made: World, folder: string) => Promise<object> }
> = {
  'creating an agent': {
    method: 'agents.definitions.create',
    prepare: async (_made, folder) => ({ id: 'new', definition: definitionIn(folder) }),
  },
  'moving an agent to another folder': {
    method: 'agents.definitions.update',
    prepare: async (made, folder) => ({
      id: 'writer',
      expectedHash: await made.saved('/projects/first'),
      definition: definitionIn(folder),
    }),
  },
  'changing the instructions alone': {
    method: 'agents.definitions.update',
    prepare: async (made, folder) => ({
      id: 'writer',
      expectedHash: await made.saved(folder),
      definition: definitionIn(folder, { instructions: 'Write better.\n' }),
    }),
  },
  'adding a reference document': {
    method: 'agents.definitions.addreference',
    prepare: async (made, folder) => ({
      id: 'writer',
      expectedHash: await made.saved(folder),
      name: 'style.md',
      content: 'Be brief.',
    }),
  },
  'renaming an agent': {
    method: 'agents.definitions.rename',
    prepare: async (made, folder) => ({
      id: 'writer',
      to: 'author',
      expectedHash: await made.saved(folder),
    }),
  },
  'renaming an agent with a definition': {
    method: 'agents.definitions.rename',
    prepare: async (made, folder) => ({
      id: 'writer',
      to: 'author',
      expectedHash: await made.saved('/projects/first'),
      definition: definitionIn(folder),
    }),
  },
  'restoring a version': {
    method: 'agents.versions.restore',
    prepare: async (made, folder) => {
      const expectedHash = await made.saved(folder);
      const { hash } = await made.bureau.agents.update('writer', definitionIn('/projects/later'), {
        expectedHash,
      });
      return { id: 'writer', revision: 1, expectedHash: hash };
    },
  },
};

describe('saving an agent that works in a folder of the host’s own', () => {
  for (const [way, { method, prepare }] of Object.entries(SAVES)) {
    it(`is refused to a key and an app when ${way}, and works for a person`, async () => {
      const made = await world();
      const params = await prepare(made, OWN);
      const before = await made.files();
      for (const who of ['key', 'app'] as const) {
        expectRefused(await made.call(who, method, params));
        expect(await made.files()).toEqual(before);
      }
      const { error } = await made.call('person', method, params);
      expect(error).toBeUndefined();
    });

    it(`works for a key in any other folder when ${way}`, async () => {
      const made = await world();
      const { error } = await made.call('key', method, await prepare(made, ELSEWHERE));
      expect(error).toBeUndefined();
    });
  }

  it('is refused to a key while the host cannot tell', async () => {
    const made = await world();
    const params = { id: 'new', definition: definitionIn(UNREADABLE) };
    const refused = await made.call('key', 'agents.definitions.create', params);
    expectRefused(refused, UNREADABLE);
    expect(refused.error?.message).toContain("while the host can't tell");
    expect(refused.error?.message).not.toContain('keeps its own files there');
    const saved = await made.call('person', 'agents.definitions.create', params);
    expect(saved.error).toBeUndefined();
  });

  it('is refused to a key that tries one, and leaves no chat', async () => {
    const made = await world();
    const params = { definition: definitionIn(OWN), message: 'Go.' };
    expectRefused(await made.call('key', 'agents.try', params));
    expect(made.turns).toHaveLength(0);
    expect(await made.bureau.contexts.list({ origin: 'try' })).toEqual([]);
    const tried = await made.call('person', 'agents.try', params);
    expect(tried.error).toBeUndefined();
  });

  it('lets a key move an agent out of one', async () => {
    const made = await world();
    const expectedHash = await made.saved(OWN);
    const { error } = await made.call('key', 'agents.definitions.update', {
      id: 'writer',
      expectedHash,
      definition: definitionIn(ELSEWHERE),
    });
    expect(error).toBeUndefined();
  });
});

describe('starting an agent that works in a folder of the host’s own', () => {
  const byKey = { startedBy: 'api-key', principal: owned.owner } as const;
  const REFUSED = { name: 'BureauError', code: 'BAD_REQUEST' };
  /** Each caller that is not a signed-in person, as the door it comes through names it. */
  const OTHERS: Record<string, StartTaskOptions> = {
    'a key': byKey,
    'an A2A caller': { startedBy: 'a2a', principal: owned.owner },
    'a connected app': { approvalChanges: 'stricter', principal: owned.owner },
  };

  it('works for a person, whose file stays as it is', async () => {
    const made = await world();
    await made.saved(OWN);
    const before = await made.files();
    const task = await made.bureau.tasks.start('writer', 'Go.', { principal: owned.owner });
    expect(await task.result()).toMatchObject({ content: 'Done.' });
    expect(await made.files()).toEqual(before);
  });

  for (const [caller, options] of Object.entries(OTHERS)) {
    it(`is refused to ${caller} before anything is stored, and names the folder`, async () => {
      const made = await world();
      await made.saved(OWN);
      const refusal = await rejectionOf(made.bureau.tasks.start('writer', 'Go.', options));
      expect(refusal).toMatchObject(REFUSED);
      expect(String(refusal)).toContain(`"${OWN}", because the host keeps its own files there.`);
      expect(made.turns).toHaveLength(0);
      expect(await made.bureau.contexts.list()).toEqual([]);
      const listed = await made.call('person', 'tasks.list', {});
      expect(listed.result).toMatchObject({ tasks: [] });
    });

    it(`works for ${caller} in any other folder`, async () => {
      const made = await world();
      await made.saved(ELSEWHERE);
      const task = await made.bureau.tasks.start('writer', 'Go.', options);
      expect(await task.result()).toMatchObject({ content: 'Done.' });
    });

    it(`is refused to ${caller} while the host cannot tell, and says so`, async () => {
      const made = await world();
      await made.saved(UNREADABLE);
      const refusal = await rejectionOf(made.bureau.tasks.start('writer', 'Go.', options));
      expect(refusal).toMatchObject(REFUSED);
      expect(String(refusal)).toContain(`"${UNREADABLE}" while the host can't tell`);
      expect(String(refusal)).not.toContain('keeps its own files there');
      expect(made.turns).toHaveLength(0);
    });
  }

  it('is refused to a key and an app that call over AG-UI, and works for a person who does', async () => {
    const made = await world();
    await made.saved(OWN);
    for (const [who, turns] of [
      ['key', 0],
      ['app', 0],
      ['person', 1],
    ] as const) {
      const response = await made.post(
        who,
        '/ag-ui/agents/writer/run',
        {
          threadId: `thread-${who}`,
          runId: `run-${who}`,
          messages: [{ id: `user-${who}`, role: 'user', content: 'Go.' }],
          tools: [],
          context: [],
          state: {},
          forwardedProps: {},
        },
        { accept: 'text/event-stream' },
      );
      const text = await response.text();
      expect(text.includes(`\\"${OWN}\\"`)).toBe(who !== 'person');
      expect(made.turns).toHaveLength(turns);
    }
  });

  it('is refused to an owner only a key can be', async () => {
    const made = await world();
    await made.saved(OWN);
    const start = made.bureau.tasks.start('writer', 'Go.', { principal: 'api-key:service' });
    expect(await rejectionOf(start)).toMatchObject(REFUSED);
  });

  it('is refused to anybody else in a chat a person began, whose next turn still runs', async () => {
    const made = await world();
    await made.saved(OWN);
    const contextId = 'shared';
    const person = { principal: owned.owner, contextId };
    const first = await made.bureau.tasks.start('writer', 'Go.', person);
    await first.result();
    await made.bureau.internals.whenTaskRecorded(first.id);
    for (const options of Object.values(OTHERS)) {
      const start = made.bureau.tasks.start('writer', 'Go.', { ...options, contextId });
      expect(await rejectionOf(start)).toMatchObject(REFUSED);
    }
    // The turn before it lets the chat go once its end is stored.
    await waitUntil(
      async () => {
        const session = await made.bureau.contexts.get(contextId);
        return session?.metadata['lastRunStatus'] === 'completed';
      },
      { message: 'the first turn to be over' },
    );
    const second = await made.bureau.tasks.start('writer', 'Go on.', person);
    await second.result();
    expect(made.turns.map(({ message }) => message)).toEqual(['Go.', 'Go on.']);
  });

  // No other way in needs the check: a schedule and a workflow start no agent of this kind.
  it('is no work of a schedule, whoever made it and wherever the agent works', async () => {
    const made = await world();
    await made.saved(ELSEWHERE);
    const created = await made.call('person', 'schedules.create', {
      agentName: 'writer',
      input: 'Go.',
      spec: '1h',
    });
    const run = await made.call('person', 'schedules.runnow', { scheduleId: created.result.id });
    await waitUntil(
      async () => {
        const read = await made.call('person', 'tasks.get', { taskId: run.result.taskId });
        return read.result?.status === 'failed';
      },
      { message: 'the run of the schedule to fail' },
    );
    expect(made.turns).toHaveLength(0);
  });

  it('is no work of a goal, wherever the agent works', async () => {
    const made = await world();
    await made.saved(ELSEWHERE);
    const { error } = await made.call('person', 'goals.create', {
      agentName: 'writer',
      prompt: 'Go.',
      identity: { name: 'goal', version: '1' },
      validator: CHECK,
      bounds: { maximumAttempts: 1, maximumTotalSteps: 10 },
    });
    expect(error?.message).toContain('cannot run a goal attempt');
    expect(made.turns).toHaveLength(0);
  });

  for (const [starter, begin] of [
    [
      'a workflow a person starts',
      (made: World) => made.call('person', 'workflows.start', { id: 'notes' }),
    ],
    [
      'a workflow a hook starts',
      async ({ bureau }: World) => {
        const action = { type: 'start-workflow', workflowId: 'notes' } as const;
        await bureau.hooks!.create({ action, events: ['run.settled'] });
        const run = await bureau.tasks.start('alpha', 'Go.', { principal: owned.owner });
        await run.result();
      },
    ],
  ] as const) {
    it(`is no work of ${starter}, wherever the agent works`, async () => {
      const made = await world();
      await made.saved(ELSEWHERE);
      await begin(made);
      await waitUntil(
        async () => {
          const { runs } = await made.bureau.workflows!.listRuns({
            workflow: 'notes',
            limit: 5,
            offset: 0,
          });
          return runs[0]?.status === 'failed';
        },
        { message: 'the workflow to fail' },
      );
      expect(made.turns).toHaveLength(0);
    });
  }
});
