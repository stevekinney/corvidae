/**
 * Which folders a Codex agent may work in, over every operation that saves an agent and every way
 * a run of one starts: a person's agent works in any folder. One that anybody else saves or starts
 * works outside the folders the host names as its own, and the refusal names the folder.
 */
import { type AuthenticatedPrincipal } from '@lostgradient/backchannel';
import type { ExternalTurnInput } from '@lostgradient/operative';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { type FileBureauHarness, startFileBureau } from './testing/agent-file-bureau.test-support';
import { type Answer, memberOf, serveCallers } from './testing/expired-reviews.test-support';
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
afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.dispose();
});

async function world() {
  const turns: ExternalTurnInput[] = [];
  const harness = await startFileBureau({
    overrides: {
      id: 'working-folders',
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
    expectRefused(await made.call('key', 'agents.definitions.create', params), UNREADABLE);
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

  it('works for a person, whose file stays as it is', async () => {
    const made = await world();
    await made.saved(OWN);
    const before = await made.files();
    const task = await made.bureau.tasks.start('writer', 'Go.', { principal: owned.owner });
    expect(await task.result()).toMatchObject({ content: 'Done.' });
    expect(await made.files()).toEqual(before);
  });

  it('is refused to a key before anything is stored, and names the folder', async () => {
    const made = await world();
    await made.saved(OWN);
    const refusal = await rejectionOf(made.bureau.tasks.start('writer', 'Go.', byKey));
    expect(refusal).toMatchObject(REFUSED);
    expect(String(refusal)).toContain(`"${OWN}"`);
    expect(made.turns).toHaveLength(0);
    expect(await made.bureau.contexts.list()).toEqual([]);
    const listed = await made.call('person', 'tasks.list', {});
    expect(listed.result).toMatchObject({ tasks: [] });
  });

  it('is refused to a key that calls over AG-UI, and works for a person who does', async () => {
    const made = await world();
    await made.saved(OWN);
    for (const [who, turns] of [
      ['key', 0],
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
      expect(text.includes(`\\"${OWN}\\"`)).toBe(who === 'key');
      expect(made.turns).toHaveLength(turns);
    }
  });

  it('is refused to an owner only a key can be', async () => {
    const made = await world();
    await made.saved(OWN);
    const start = made.bureau.tasks.start('writer', 'Go.', { principal: 'api-key:service' });
    expect(await rejectionOf(start)).toMatchObject(REFUSED);
  });

  it('is refused to a key in a chat a person began, whose next turn still runs', async () => {
    const made = await world();
    await made.saved(OWN);
    const contextId = 'shared';
    const person = { principal: owned.owner, contextId };
    const first = await made.bureau.tasks.start('writer', 'Go.', person);
    await first.result();
    await made.bureau.internals.whenTaskRecorded(first.id);
    const start = made.bureau.tasks.start('writer', 'Go.', { ...byKey, contextId });
    expect(await rejectionOf(start)).toMatchObject(REFUSED);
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

  it('is refused to a key while the host cannot tell', async () => {
    const made = await world();
    await made.saved(UNREADABLE);
    const start = made.bureau.tasks.start('writer', 'Go.', byKey);
    expect(await rejectionOf(start)).toMatchObject(REFUSED);
  });

  it('works for a key in any other folder', async () => {
    const made = await world();
    await made.saved(ELSEWHERE);
    const task = await made.bureau.tasks.start('writer', 'Go.', byKey);
    expect(await task.result()).toMatchObject({ content: 'Done.' });
  });

  // No other way in needs the check: a schedule, like a child run, starts no agent of this kind.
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
});
