/**
 * COR-3670: the pages that save an agent, over a real Bureau with real files. A paired Worker is part
 * of what an agent's file says and no page edits it, so every save has to send it back. Only the
 * host's Workers are a stand-in, which counts what it is asked.
 */
import { principalFromApiKey } from '@lostgradient/backchannel';
import {
  BUREAU_SCOPES,
  createAgentContributions,
  createBureau,
  createBureauHandler,
  createMemoryAssetStorage,
  type BureauOptions,
} from '@lostgradient/bureau';
import { agentFileDirectory } from '@lostgradient/bureau/sources';
import { createAgent as createCodeAgent } from '@lostgradient/operative';
import { anthropicRows } from '@lostgradient/operative-anthropic';
import { MemoryStorage } from '@lostgradient/storage';
import { AUTHORIZATION_SCOPES } from '@lostgradient/weft';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { createTool } from 'armorer';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

import { AGENT_EDITOR_COPY, AGENT_PAGE_COPY } from '~/src/application/copy/agents.ts';
import {
  createAgent,
  getAgentCatalog,
  getAgentDefinition,
  updateAgent,
  type AgentDefinitionInput,
  type AgentDetail,
} from '~/src/lib/agent-definitions.ts';
import type { BureauOutput } from '~/src/lib/bureau-api.ts';
import { stubHostPaths, urlOf } from '~/src/lib/bureau-stub.test-support.ts';
import { chooseOption, optionLabels } from '~/src/lib/listbox.test-support.ts';
import { installFetchImplementation } from '~/src/lib/live-source/fetch.test-support.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import { createQueryClient } from '~/src/lib/query.ts';
import { landAt, typeInComposer } from '~/src/lib/route-component.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import { copySeedOf } from '~/src/routes/agent-editor/agent-copy.ts';
import { chooseModel } from '~/src/routes/agent-editor/agent-editor-model-support.test-support.ts';
import { AgentEditorState } from '~/src/routes/agent-editor/agent-editor-state.svelte.ts';
import EditorPage from '~/src/routes/agent-editor/agent-editor-test-harness.test-harness.svelte';
import { AgentAccessState } from './agent-access-state.svelte.ts';
import AgentPage from './agent-detail.svelte';
import { settingsDefinition, settingsFormOf } from './agent-settings.ts';

const WORKER = {
  installation: '742839c3-c8cf-4b11-b747-0c8f85e8751f',
  billing: 'api-key',
} as const;
const ON_WORKER = { model: 'worker/openai/gpt-5', worker: WORKER };
const ORDINARY = 'anthropic/claude-opus-5';
const UNSAVED =
  'This host has several people, so this file has to be saved in Interborough by the person who paired the Worker.';

let directory: string;
let asked: unknown[];
/** Whether the Worker runs a file nobody is known to have saved, as on a host with one person. */
let onePerson: boolean;
/** Whether a model provider has a key on this host, which an agent on a Worker doesn't need. */
let connected: boolean;
const cleanups: (() => unknown)[] = [];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'interborough-worker-pages-'));
  asked = [];
  onePerson = true;
  connected = false;
  const workers: BureauOptions['workerFileAgents'] = {
    revision: () => 1,
    standing: () => undefined,
    runsWordsOf: (_choice, author) => onePerson || author !== undefined,
    answersFor: () => true,
    generate: (choice) => async () => {
      asked.push(choice);
      return { content: 'From the Worker.', toolCalls: [] };
    },
  };
  const check = { name: 'check', description: 'Checks.' };
  const ana = {
    version: 1,
    workspaceId: 'workspace-a',
    actorId: 'ana',
    actorKind: 'user',
    owner: 'team:ana',
    membershipRevision: '1',
    capabilities: ['workspace:use', 'workspace:manage'],
  } as const;
  const workspace = {
    workspaceId: ana.workspaceId,
    resolveMembership: async () => ana,
    resolveOwnerMembership: async () => ana,
  };
  const bureau = await createBureau({
    id: 'worker-agent-pages',
    workspace,
    agents: {
      code: createCodeAgent({
        name: 'code',
        generate: async () => ({ content: 'code', toolCalls: [] }),
      }),
    },
    agentSource: agentFileDirectory(directory, {
      tools: {
        'lookup-order': createTool({
          name: 'lookup-order',
          description: 'Looks an order up',
          input: z.object({}),
          metadata: { readOnly: true },
          execute: async () => 'order',
        }),
      },
    }),
    agentContributions: createAgentContributions([
      {
        plugin: 'x',
        guardrails: {
          input: [
            {
              ...check,
              detect: async () => ({ triggered: false, category: 'policy', confidence: 0 }),
            },
          ],
        },
        interceptors: [{ name: 'audit', onStep: async () => {} }],
      },
    ]),
    storage: new MemoryStorage(),
    assets: { storage: createMemoryAssetStorage() },
    durable: true,
    models: {
      catalog: anthropicRows(),
      generate: () => async () => ({ content: 'From this host.', toolCalls: [] }),
    },
    workerFileAgents: workers,
    codexFileAgent: () => ({
      runner: {
        name: 'codex',
        async *runTurn() {
          yield { type: 'message', text: 'From Codex.' };
        },
      },
      descriptor: { ...anthropicRows()[0]!, provider: 'openai', endpoint: 'codex', model: 'gpt-5' },
      billing: 'plan',
    }),
  });
  const handler = createBureauHandler(bureau, {
    // A signed-in person, so that a save has an author.
    workspace,
    authenticateRequest: async () => ({
      method: 'browser-session',
      principal: {
        ...principalFromApiKey({
          subject: 'ana',
          scopes: [...AUTHORIZATION_SCOPES, ...BUREAU_SCOPES],
        }),
        method: 'browser-session',
      },
    }),
  });
  const restore = installFetchImplementation(async (input, init) => {
    const { pathname } = new URL(urlOf(input), 'http://localhost');
    if (pathname === '/host/paths') return Response.json(stubHostPaths(directory, directory));
    if (pathname === '/host/providers')
      return Response.json({
        configurationRevision: 'one',
        providers: [{ name: 'anthropic', hasKey: connected, configured: connected, connected }],
        catalog: [],
        models: [],
      });
    if (!pathname.endsWith('/jsonrpc')) return new Response('Not found', { status: 404 });
    return handler(
      new Request('http://localhost/jsonrpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: init?.body ?? null,
      }),
    );
  });
  cleanups.push(
    () => rm(directory, { recursive: true, force: true }),
    () => bureau.dispose(),
    restore,
  );
  refresh = () => bureau.agents.refresh();
});
let refresh: () => Promise<unknown>;
afterEach(async () => {
  cleanup();
  for (const undo of cleanups.splice(0).toReversed()) await undo();
});

const bytes = (id: string) => readFile(join(directory, `${id}.md`), 'utf8');
const put = async (id: string, text: string) => {
  await writeFile(join(directory, `${id}.md`), text);
  await refresh();
};
const byHand = () =>
  put(
    'helper',
    `---\nname: Helper\nmodel: ${ON_WORKER.model}\nworker:\n  installation: ${WORKER.installation}\n  billing: ${WORKER.billing}\n---\nWork.\n`,
  );
/** What the server says the file holds, read past the browser's own schema. */
async function saved(id = 'helper') {
  const response = await fetch('/bureau/jsonrpc', {
    method: 'POST',
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'bureau.agents.definitions.get',
      params: { id },
    }),
  });
  const { result } = (await response.json()) as {
    result: BureauOutput<'bureau.agents.definitions.get'>;
  };
  return result;
}

const type = (element: HTMLElement, value: string) =>
  fireEvent.input(element, { target: { value } });
const edit = AGENT_EDITOR_COPY;
const settings = AGENT_PAGE_COPY.settings;

describe('the editor', () => {
  const open = () => {
    landAt('/agents/helper/edit');
    return render(EditorPage, { props: { id: 'helper' } } as never);
  };

  test('saves only the instructions of an agent on a Worker', async () => {
    await byHand();
    const view = open();
    await type(await view.findByRole('textbox', { name: /^Instructions/ }), 'Rest.');
    const notice = view.queryByTestId('agent-model-notice');
    const model = view.getByTestId('agent-saved-model-value').textContent?.trim();
    await fireEvent.click(view.getByRole('button', { name: edit.saveAction }));

    await waitFor(() => expect(router.pathname).toBe('/agents/helper'));
    expect(await saved()).toMatchObject({
      state: 'ready',
      definition: { ...ON_WORKER, instructions: 'Rest.' },
    });
    // Nothing is missing from this host for it.
    expect([notice, model]).toEqual([null, 'GPT 5, Worker']);
  });

  test('saves a file written by hand as it is, which is what lets its Worker run it', async () => {
    onePerson = false;
    await byHand();
    const { problem } = await getAgentDefinition('helper');
    expect(problem?.message).toBe(UNSAVED);
    const before = await bytes('helper');
    const view = open();
    await view.findByRole('textbox', { name: /^Instructions/ });
    expect(view.getByTestId('agent-worker-needed').textContent?.trim()).toBe(UNSAVED);
    await fireEvent.click(view.getByRole('button', { name: edit.saveAction }));

    await waitFor(() => expect(router.pathname).toBe('/agents/helper'));
    expect(await saved()).toMatchObject({ state: 'ready', definition: ON_WORKER });
    expect(await bytes('helper')).toBe(before);
  });

  test('tries it on its Worker, with no provider connected here', async () => {
    await byHand();
    const view = open();
    await view.findByRole('textbox', { name: /^Instructions/ });
    await typeInComposer(view.container, 'Hello?');
    await fireEvent.click(view.getByRole('button', { name: /^Send/ }));

    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked).toEqual([
      {
        installationId: WORKER.installation,
        connection: 'openai',
        billing: 'api-key',
        model: 'gpt-5',
      },
    ]);
  });

  // A saved agent's model changes on its Settings tab; a copy chooses one here.
  test.each([
    ['is copied with its Worker', []],
    ['is copied without its Worker onto an ordinary model', ['Claude Opus 5']],
    [
      'is copied with its Worker once its own model is chosen again',
      ['Claude Opus 5', 'GPT 5 OpenAI'],
    ],
  ])('an agent on a Worker %s', async (_name, choices) => {
    connected = true;
    await byHand();
    landAt('/agents/new?from=helper');
    const view = render(EditorPage, { props: {} } as never);
    const model = await view.findByRole('combobox', { name: 'Model' });
    for (const choice of choices) await chooseModel(model, choice);
    await fireEvent.click(view.getByRole('button', { name: edit.createAction }));

    await waitFor(() => expect(router.pathname).toBe('/agents/helper-copy'));
    const { definition } = await saved('helper-copy');
    expect({ model: definition?.model, worker: definition?.worker }).toEqual(
      choices.at(-1) === 'Claude Opus 5' ? { model: ORDINARY, worker: undefined } : ON_WORKER,
    );
  });
});

describe('the Settings tab', () => {
  const MODEL = 'agent-settings-model';
  const open = async () => {
    landAt('/agents/helper/settings');
    const view = render(QueryPage, {
      props: { page: AgentPage, client: createQueryClient() },
    } as never);
    const model = await view.findByLabelText(settings.modelLabel, { selector: 'select, button' });
    return { ...view, model };
  };

  test('saves another setting of an agent on a Worker', async () => {
    await byHand();
    const view = await open();
    const notice = view.queryByTestId('agent-settings-no-provider');
    const steps = await view.findByLabelText('Step limit');
    await type(steps, '20');
    await fireEvent.blur(steps);
    await fireEvent.click(await view.findByRole('button', { name: settings.save }));

    await waitFor(async () => {
      const { definition } = await saved();
      expect(definition).toMatchObject({ ...ON_WORKER, limits: { steps: 20 } });
    });
    expect(notice).toBeNull();
  });

  test('leaves the Worker out with an ordinary model, and lists its own to go back to', async () => {
    connected = true;
    await byHand();
    const view = await open();
    // The host's own models are listed once the catalog is read.
    await waitFor(async () => {
      const labels = await optionLabels(view.container, MODEL);
      expect(labels.length).toBeGreaterThan(1);
    });
    const choose = (label: string) => chooseOption(view.container, label, MODEL);
    const save = async () =>
      fireEvent.click(await view.findByRole('button', { name: settings.save }));
    await choose('Claude Opus 5');
    await choose('GPT 5');
    // As the file has it again, so there is nothing to save.
    await view.findByText(settings.unchanged);

    await choose('Claude Opus 5');
    await save();
    await waitFor(async () => {
      const { definition } = await saved();
      expect(definition?.model).toBe(ORDINARY);
      expect(definition).not.toHaveProperty('worker');
    });
  });

  test('sends the Worker back with changed instructions, and leaves it out with an ordinary model', async () => {
    await byHand();
    const { definition, hash } = await getAgentDefinition('helper');
    const form = settingsFormOf(definition!);
    const first = await updateAgent(
      'helper',
      hash!,
      settingsDefinition(definition!, { ...form, instructions: 'Rest.' }),
    );
    expect(await saved()).toMatchObject({ definition: { ...ON_WORKER, instructions: 'Rest.' } });

    await updateAgent(
      'helper',
      first.hash,
      settingsDefinition(definition!, { ...form, model: ORDINARY }),
    );
    const moved = await saved();
    expect(moved.definition?.model).toBe(ORDINARY);
    expect(moved.definition).not.toHaveProperty('worker');
  });
});

/** Every key the server can answer about a definition, so a key added there has to be named here. */
type Answered = NonNullable<BureauOutput<'bureau.agents.definitions.get'>['definition']>;
type Kinds = 'codex' | 'worker';
const EVERY = {
  name: 'Helper',
  description: 'Helps.',
  model: ORDINARY,
  models: [ORDINARY],
  effort: 'low',
  tools: ['lookup-order'],
  card: [{ id: 'cite', name: 'Cite', description: 'Cites.', tags: ['research'] }],
  skills: [],
  children: ['second'],
  a2a: true,
  limits: {
    steps: 12,
    cost: { run: 2, chat: 4, warn: [0.5] },
    tools: { calls: 3, seconds: 9 },
  },
  retry: { attempts: 2, delayMilliseconds: 5, jitter: false },
  compaction: { enabled: false },
  references: ['policy.md'],
  guardrails: ['x:check'],
  interceptors: ['x:audit'],
  escalations: ['x:check'],
  approvals: { 'lookup-order': 'always' },
  from: null,
  instructions: 'Work.\n',
} satisfies { [Key in Exclude<keyof Answered, Kinds>]-?: unknown };
const NOTHING = { effort: null, models: null, tools: [], children: null, compaction: null };
/** One agent for each kind of definition: together they hold every key. */
const KINDS = {
  'an ordinary agent': EVERY,
  'an agent on a Worker': {
    ...EVERY,
    ...NOTHING,
    ...ON_WORKER,
    limits: { steps: 12 },
    approvals: null,
  },
  'a Codex agent': {
    name: 'Helper',
    description: 'Helps.',
    model: 'codex/gpt-5',
    tools: [],
    card: EVERY.card,
    codex: { workingDirectory: tmpdir(), approvals: 'commands-only' },
    instructions: 'Work.\n',
  },
} satisfies Record<string, Partial<Record<keyof Answered, unknown>>>;

describe('a definition with every field', () => {
  /** What each page writes for the agent as it read it, with nothing changed. */
  const writers: Record<
    string,
    (detail: AgentDetail) => Promise<AgentDefinitionInput> | AgentDefinitionInput
  > = {
    'the editor': async (detail) =>
      AgentEditorState.edit(detail, await getAgentCatalog()).toDefinition(),
    'the Settings tab': ({ definition }) =>
      settingsDefinition(definition!, settingsFormOf(definition!)),
    'the Access tab': async (detail) => {
      const state = AgentAccessState.from(detail, await getAgentCatalog(), async () => {
        throw new Error('Nothing is changed.');
      });
      return state!.toDefinition();
    },
  };

  test.each(
    Object.entries(KINDS).flatMap(([kind, definition]) =>
      [...Object.keys(writers), 'a copy'].map((page) => [kind, page, definition] as const),
    ),
  )('%s is the same after a save by %s', async (kind, page, definition) => {
    await put('second', `---\nname: Second\nmodel: ${ORDINARY}\n---\nSecond.\n`);
    await writeFile(join(directory, 'policy.md'), 'Refund within 30 days.');
    await createAgent('helper', definition as unknown as AgentDefinitionInput);
    const before = await saved();
    // The server took every field, so none is missing from the comparison below.
    expect(before.definition).toMatchObject(definition);
    const read = await getAgentDefinition('helper');
    expect(read.definition).toEqual(before.definition as never);

    if (page === 'a copy') {
      const form = AgentEditorState.copy(copySeedOf(read)!, 'other', await getAgentCatalog());
      await createAgent('other', form.toDefinition());
      const { definition: copy } = await saved('other');
      const { name: _name, a2a: _a2a, ...rest } = before.definition!;
      expect(copy).toMatchObject(rest);
      return;
    }
    await updateAgent('helper', read.hash!, await writers[page]!(read));
    const after = await saved();
    expect(after.definition, kind).toEqual(before.definition);
  });
});
