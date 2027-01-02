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
import { createAgent as createCodeAgent, withBackendDescriptors } from '@lostgradient/operative';
import { anthropicRows } from '@lostgradient/operative-anthropic';
import { MemoryStorage } from '@lostgradient/storage';
import { stubPrototypeMethod } from '@lostgradient/testing';
import { AUTHORIZATION_SCOPES } from '@lostgradient/weft';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { createTool } from 'armorer';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

import {
  AGENT_EDITOR_COPY,
  AGENT_PAGE_COPY,
  AGENT_SETUP_COPY,
  AGENTS_COPY,
} from '~/src/application/copy/agents.ts';
import { chatReadiness } from '~/src/application/first-run.ts';
import { probeFor } from '~/src/application/view-probes.ts';
import {
  createAgent,
  getAgentCatalog,
  getAgentDefinition,
  updateAgent,
  type AgentDefinitionInput,
  type AgentDetail,
} from '~/src/lib/agent-definitions.ts';
import type { BureauOutput } from '~/src/lib/bureau-api.ts';
import { listAgents } from '~/src/lib/bureau-client.ts';
import { stubHostPaths, urlOf } from '~/src/lib/bureau-stub.test-support.ts';
import { chooseOption, optionLabels } from '~/src/lib/listbox.test-support.ts';
import { installFetchImplementation } from '~/src/lib/live-source/fetch.test-support.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import { createQueryClient } from '~/src/lib/query.ts';
import { landAt, typeInComposer } from '~/src/lib/route-component.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import { copySeedOf } from '~/src/routes/agent-editor/agent-copy.ts';
import { chooseModel } from '~/src/routes/agent-editor/agent-editor-model-support.test-support.ts';
import AgentEditorPage from '~/src/routes/agent-editor/agent-editor-page.svelte';
import { AgentEditorState } from '~/src/routes/agent-editor/agent-editor-state.svelte.ts';
import EditorPage from '~/src/routes/agent-editor/agent-editor-test-harness.test-harness.svelte';
import { loadModelAgents } from '~/src/routes/schedules/schedule-row-context.ts';
import { AgentAccessState } from './agent-access-state.svelte.ts';
import AgentPage from './agent-detail.svelte';
import AgentList from './agent-list.svelte';
import ToastPage from './agent-memory-toasts.test-harness.svelte';
import { modelLabel, settingsDefinition, settingsFormOf } from './agent-settings.ts';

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
/** An agent that is in no list the person is answered, or `undefined`. */
let hidden: string | undefined;
/** Why the Worker can't be used now, or `undefined` while it can. */
let standing: 'worker-not-paired' | 'worker-choice-not-offered' | undefined;
/** Whether a model provider has a key on this host, which an agent on a Worker doesn't need. */
let connected: boolean;
/** What the editor reads of this host's own models: them, none it can call, or an error. */
let catalogIs: 'read' | 'empty' | 'failing';
const cleanups: (() => unknown)[] = [];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'interborough-worker-pages-'));
  asked = [];
  onePerson = true;
  hidden = undefined;
  connected = false;
  catalogIs = 'read';
  standing = undefined;
  let revision = 1;
  const workers: BureauOptions['workerFileAgents'] = {
    // Asked again at each refresh, so a test only sets what the Worker can do.
    revision: () => (revision += 1),
    standing: () => standing,
    onlyOwnersWords: () => !onePerson,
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
      // It says which model it calls, as every provider's does.
      generate: () =>
        withBackendDescriptors(
          async () => ({ content: 'From this host.', toolCalls: [] }),
          [anthropicRows()[0]!],
        ),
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
    const readsCatalog =
      typeof init?.body === 'string' && init.body.includes('"bureau.agents.catalog"');
    if (readsCatalog && catalogIs === 'failing') return new Response('Down', { status: 503 });
    const response = await handler(
      new Request('http://localhost/jsonrpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: init?.body ?? null,
      }),
    );
    const readsList =
      typeof init?.body === 'string' && init.body.includes('"bureau.agents.definitions.list"');
    if (hidden !== undefined && readsList) {
      const listed = (await response.json()) as { result: { agents: { id: string }[] } };
      listed.result.agents = listed.result.agents.filter(({ id }) => id !== hidden);
      return Response.json(listed);
    }
    if (!readsCatalog || catalogIs === 'read') return response;
    const answer = (await response.json()) as { result: { models: object[] } };
    answer.result.models = answer.result.models.map((model) => ({
      ...model,
      availability: 'unavailable',
    }));
    return Response.json(answer);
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

/**
 * Waits until no button is busy. A busy one takes no press, and after a refused save the page may have
 * read the agent again before its Save is done.
 */
const takesPresses = () =>
  waitFor(() =>
    expect(document.querySelector('button[aria-busy="true"]') === null, 'a button is busy').toBe(
      true,
    ),
  );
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
    expect(view.getByTestId('agent-setup').textContent).toContain(AGENT_SETUP_COPY.save);
    // The footer doesn't call "saved" what has to be saved.
    expect(view.getByTestId('agent-save-status').textContent?.trim()).toBe('');
    await fireEvent.click(view.getByRole('button', { name: AGENT_SETUP_COPY.saveAction }));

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

describe('a copy where no provider is connected and none of its models can be called', () => {
  const copied = (from: string) => {
    landAt(`/agents/new?from=${from}`);
    return render(EditorPage, { props: {} } as never);
  };
  const saves = async (view: ReturnType<typeof copied>) => {
    await fireEvent.click(await view.findByRole('button', { name: edit.createAction }));
    await waitFor(() => expect(router.pathname).toBe('/agents/helper-copy'));
    const { definition } = await saved('helper-copy');
    expect({ model: definition?.model, worker: definition?.worker }).toEqual(ON_WORKER);
  };
  beforeEach(() => {
    catalogIs = 'empty';
  });

  test('is made and saved of an agent on a Worker', async () => {
    await byHand();
    const view = copied('helper');
    // The computer has its own connection, so a provider missing here is no news about it.
    await view.findByRole('combobox', { name: 'Model' });
    expect(view.queryByTestId('agent-model-unconnected') === null).toBe(true);
    await saves(view);
    expect(view.queryByText(edit.noProvider.title) === null).toBe(true);
  });

  test('is made and saved once a catalog that failed is read again', async () => {
    await byHand();
    catalogIs = 'failing';
    const view = copied('helper');
    const again = await view.findByRole('button', { name: /try again|retry|reload/i });
    expect(view.queryByText(edit.noProvider.title) === null).toBe(true);
    catalogIs = 'empty';
    await fireEvent.click(again);
    await saves(view);
  });

  test('says to connect one for an ordinary agent, and for a Worker this person didn’t pair', async () => {
    await writeFile(
      join(directory, 'plain.md'),
      `---\nname: Plain\nmodel: ${ORDINARY}\n---\nWork.\n`,
    );
    standing = 'worker-not-paired';
    await byHand();
    const plain = copied('plain');
    await plain.findByText(edit.noProvider.title);
    cleanup();

    const other = copied('helper');
    await other.findByText(edit.noProvider.title);
    cleanup();

    landAt('/agents/new');
    await render(EditorPage, { props: {} } as never).findByText(edit.noProvider.title);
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
    await choose('GPT 5, Worker');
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

const changedOf = (view: { queryByTestId: (id: string) => HTMLElement | null }) =>
  view.queryByTestId('agent-documents-changed')?.textContent?.replaceAll(/\s+/g, ' ').trim();

describe('the documents of an agent on a Worker, on a host with several people', () => {
  const GUIDE = 'Refund within 30 days.';
  const OTHER = 'Answer in one sentence.';
  const guide = (text: string) => put('guide', text);
  /** An agent saved with its guide, ready, and then the guide is written by hand. */
  const withGuide = async () => {
    onePerson = false;
    await guide(GUIDE);
    await createAgent('helper', {
      name: 'Helper',
      ...ON_WORKER,
      description: null,
      tools: [],
      card: [],
      references: ['guide.md'],
      instructions: 'Work.\n',
    });
    const read = await getAgentDefinition('helper');
    await updateAgent(
      'helper',
      read.hash!,
      settingsDefinition(read.definition!, settingsFormOf(read.definition!)),
      {
        documentsRead: read.referenceDocuments!,
      },
    );
    expect(await saved()).toMatchObject({ state: 'ready' });
  };
  const openEditor = async () => {
    landAt('/agents/helper/edit');
    const view = render(ToastPage, {
      props: { page: AgentEditorPage, pageProps: { id: 'helper' }, client: createQueryClient() },
    } as never);
    await view.findByRole('textbox', { name: /^Instructions/ });
    return view;
  };
  const openSettings = async () => {
    landAt('/agents/helper/settings');
    const view = render(ToastPage, {
      props: { page: AgentPage, client: createQueryClient() },
    } as never);
    await view.findByLabelText('Step limit');
    return view;
  };
  /** What nobody may answer for before they read it is refused, and the page then shows it. */
  const refusedWith = async (view: Awaited<ReturnType<typeof openEditor>>, before: string) => {
    await waitFor(() => expect(changedOf(view)).toBe(`guide.md ${OTHER}`));
    expect(view.getByTestId('agent-setup').textContent).toContain('guide.md');
    expect(await bytes('helper')).toBe(before);
    expect(await saved()).toMatchObject({ state: 'invalid', problem: { message: UNSAVED } });
    await takesPresses();
  };

  test.each([
    ['unchanged', undefined],
    ['with a changed description', 'Helps.'],
  ])('a save in the editor %s is refused until the new text was shown', async (_name, text) => {
    await withGuide();
    const view = await openEditor();
    const before = await bytes('helper');
    await guide(OTHER);
    if (text !== undefined) {
      await type(view.getByRole('textbox', { name: /^Description/ }), text);
    }
    await fireEvent.click(view.getByRole('button', { name: edit.saveAction }));
    await refusedWith(view, before);

    await fireEvent.click(view.getByRole('button', { name: AGENT_SETUP_COPY.saveAction }));
    await waitFor(() => expect(router.pathname).toBe('/agents/helper'));
    expect(await saved()).toMatchObject({ state: 'ready', description: text ?? null });
    await view.findByText('Saved. Helper can run now.');
  });

  test('a save on the Settings tab is refused until the new text was shown', async () => {
    await withGuide();
    const view = await openSettings();
    const before = await bytes('helper');
    await guide(OTHER);
    const save = async () => {
      const steps = await view.findByLabelText('Step limit');
      await type(steps, '20');
      await fireEvent.blur(steps);
      await fireEvent.click(await view.findByRole('button', { name: settings.save }));
    };
    await save();
    await refusedWith(view as never, before);

    await fireEvent.click(await view.findByRole('button', { name: settings.save }));
    await view.findByText('Saved. Helper can run now.');
    expect(await saved()).toMatchObject({ state: 'ready', definition: { limits: { steps: 20 } } });
    await waitFor(() => expect(changedOf(view)).toBeUndefined());
  });

  test('a version is restored only once the new text was shown', async () => {
    await withGuide();
    const read = await getAgentDefinition('helper');
    await updateAgent(
      'helper',
      read.hash!,
      {
        ...settingsDefinition(read.definition!, settingsFormOf(read.definition!)),
        description: 'Two.',
      },
      { documentsRead: read.referenceDocuments! },
    );
    const view = await openSettings();
    const before = await bytes('helper');
    await guide(OTHER);
    const restore = async () => {
      const label = AGENT_PAGE_COPY.versions.restoreLabel(1);
      // The question is closed, and Restore answers again, once the page has read the document.
      await waitFor(() => {
        expect(view.queryByRole('dialog') === null).toBe(true);
        expect(view.getByRole('button', { name: label })).toHaveProperty('disabled', false);
      });
      await fireEvent.click(view.getByRole('button', { name: label }));
      const confirm = AGENT_PAGE_COPY.versions.restoreDialog.confirm(1);
      const question = await view.findByRole('dialog');
      await fireEvent.click(within(question).getByRole('button', { name: confirm }));
    };
    await restore();
    await refusedWith(view as never, before);

    await restore();
    await waitFor(async () =>
      expect(await saved()).toMatchObject({ state: 'ready', description: null }),
    );
    await view.findByText('Saved. Helper can run now.');
  });

  test('a change on the Access tab is refused until the new text was shown', async () => {
    await withGuide();
    landAt('/agents/helper/access');
    const view = render(ToastPage, {
      props: { page: AgentPage, client: createQueryClient() },
    } as never);
    const check = () => view.findByRole('checkbox', { name: /Check/ });
    await check();
    const before = await bytes('helper');
    await guide(OTHER);
    await fireEvent.click(await check());
    await refusedWith(view as never, before);

    await fireEvent.click(await check());
    await view.findByText('Saved. Helper can run now.');
    expect(await saved()).toMatchObject({
      state: 'ready',
      definition: { guardrails: ['x:check'] },
    });
  });

  test('one that changed before the page was opened is shown at once', async () => {
    await withGuide();
    await guide(OTHER);
    const view = await openEditor();
    expect(changedOf(view)).toBe(`guide.md ${OTHER}`);
    expect(view.getByTestId('agent-setup').textContent).toContain('guide.md');
    await fireEvent.click(view.getByRole('button', { name: AGENT_SETUP_COPY.saveAction }));
    await waitFor(() => expect(router.pathname).toBe('/agents/helper'));
    expect(await saved()).toMatchObject({ state: 'ready' });
  });

  /** Moves an agent to a model of this host, as its author, which leaves it ready. */
  const ordinary = async (id = 'helper') => {
    const read = await getAgentDefinition(id);
    const form = settingsFormOf(read.definition!);
    const { worker: _worker, ...definition } = settingsDefinition(read.definition!, form);
    await updateAgent(
      id,
      read.hash!,
      { ...definition, model: ORDINARY },
      { documentsRead: read.referenceDocuments! },
    );
  };

  test('a restore of the version on the Worker names the changed document, whose text the page shows', async () => {
    connected = true;
    await withGuide();
    await ordinary();
    await guide(OTHER);
    expect(await saved()).toMatchObject({ state: 'ready', definition: { model: ORDINARY } });
    const view = await openSettings();
    await waitFor(() => expect(changedOf(view)).toBe(`guide.md ${OTHER}`));
    expect(view.getByTestId('agent-setup').textContent).toContain(
      AGENT_SETUP_COPY.documents.read(['guide.md']),
    );
    const versions = AGENT_PAGE_COPY.versions;
    await fireEvent.click(await view.findByRole('button', { name: versions.restoreLabel(1) }));
    const question = await view.findByRole('dialog');
    expect(question.textContent).toContain(versions.restoreDialog.documents(['guide.md'], true));
    expect(question.textContent).not.toMatch(/reordered|guide\.md changed/);
    const confirm = versions.restoreDialog.confirm(1);
    await fireEvent.click(within(question).getByRole('button', { name: confirm }));
    await waitFor(async () =>
      expect(await saved()).toMatchObject({ state: 'ready', definition: ON_WORKER }),
    );
    await waitFor(() => expect(changedOf(view)).toBeUndefined());
  });

  test('one of an agent whose helper is on the Worker is shown, with why it waits, until it is saved', async () => {
    connected = true;
    await withGuide();
    await createAgent('lead', {
      name: 'Team lead',
      description: null,
      model: ORDINARY,
      tools: [],
      card: [],
      children: ['helper'],
      references: ['guide.md'],
      instructions: 'Lead.\n',
    });
    // The create didn't say what was read, and a save of it does.
    await ordinary('lead');
    expect(await saved('lead')).toMatchObject({ state: 'ready' });
    await guide(OTHER);
    // Its helper is saved again over the same document, and is ready.
    const helper = await getAgentDefinition('helper');
    await updateAgent(
      'helper',
      helper.hash!,
      settingsDefinition(helper.definition!, settingsFormOf(helper.definition!)),
      { documentsRead: helper.referenceDocuments! },
    );
    expect(await saved()).toMatchObject({ state: 'ready' });
    expect(await saved('lead')).toMatchObject({
      state: 'invalid',
      problem: { code: 'needs-setup' },
    });

    landAt('/agents/lead/edit');
    const view = render(ToastPage, {
      props: { page: AgentEditorPage, pageProps: { id: 'lead' }, client: createQueryClient() },
    } as never);
    await view.findByRole('textbox', { name: /^Instructions/ });
    expect(changedOf(view)).toBe(`guide.md ${OTHER}`);
    const link = await view.findByRole('link', { name: 'Helper' });
    expect(link.getAttribute('href')).toBe('/agents/helper');
    const notice = view.getByTestId('agent-setup');
    expect(notice.textContent).toContain(AGENT_SETUP_COPY.saveForHelpers);
    expect(notice.textContent).toContain(AGENT_SETUP_COPY.documents.read(['guide.md']));
    await fireEvent.click(view.getByRole('button', { name: AGENT_SETUP_COPY.saveAction }));
    await waitFor(() => expect(router.pathname).toBe('/agents/lead'));
    expect(await saved('lead')).toMatchObject({ state: 'ready' });
    await view.findByText('Saved. Team lead can run now.');
  });

  test('one that changed is shown where an ordinary agent is saved, and on no other tab', async () => {
    connected = true;
    await withGuide();
    await ordinary();
    await guide(OTHER);
    const view = await openSettings();
    await waitFor(() => expect(changedOf(view)).toBe(`guide.md ${OTHER}`));
    expect(view.getByTestId('agent-setup').textContent).toContain(AGENT_SETUP_COPY.documents.first);
    for (const [tab, shown] of [
      ['/instructions', false],
      ['/access', true],
      ['/hooks', false],
      ['', false],
    ] as const) {
      router.navigate(`/agents/helper${tab}`, { keep: true });
      await waitFor(() => expect(changedOf(view) !== undefined, tab).toBe(shown));
    }
  });

  test('one that a file edited by hand lists since is shown before a save', async () => {
    await withGuide();
    await writeFile(join(directory, 'second.md'), 'Second.');
    const text = await bytes('helper');
    await put('helper', text.replace('- guide.md', '- guide.md\n  - second.md'));
    const view = await openEditor();
    expect(changedOf(view)).toBe('second.md Second.');
  });

  test('one that is gone keeps the save from being made', async () => {
    await withGuide();
    const view = await openEditor();
    const before = await bytes('helper');
    await rm(join(directory, 'guide.md'));
    await refresh();
    await fireEvent.click(view.getByRole('button', { name: edit.saveAction }));
    await view.findByText(edit.saveFailed);
    expect(await bytes('helper')).toBe(before);
  });

  test('one put beside it in the editor is saved with it', async () => {
    await withGuide();
    const view = await openEditor();
    const input = view.container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(['Second.'], 'second.md', { type: 'text/markdown' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await fireEvent.change(input);
    await waitFor(() =>
      expect(view.getByTestId('agent-references').textContent).toContain('second.md'),
    );
    await waitFor(() => expect(view.queryByTestId('agent-reference-arriving') === null).toBe(true));
    await type(view.getByRole('textbox', { name: /^Description/ }), 'Helps.');
    await fireEvent.click(view.getByRole('button', { name: edit.saveAction }));
    await waitFor(() => expect(router.pathname).toBe('/agents/helper'));
    expect(await saved()).toMatchObject({
      state: 'ready',
      description: 'Helps.',
      definition: { references: ['guide.md', 'references/helper/second.md'] },
    });
  });
});

describe('the text of a file that was changed outside Interborough', () => {
  const { file } = AGENT_SETUP_COPY;
  /** An agent saved here on a model of this host, and then `Work.` is written over by hand. */
  const changedByHand = async (words = 'Answer in one sentence.') => {
    onePerson = false;
    connected = true;
    await createAgent('helper', {
      name: 'Helper',
      description: null,
      model: ORDINARY,
      tools: [],
      card: [],
      instructions: 'Work.\n',
    });
    const text = await bytes('helper');
    await put('helper', text.replace('Work.', words));
  };
  const openPage = (path: string, page: unknown, pageProps: object = {}) => {
    landAt(path);
    return render(ToastPage, {
      props: { page, pageProps, client: createQueryClient() },
    } as never);
  };
  const openSettings = async () => {
    const view = openPage('/agents/helper/settings', AgentPage);
    await view.findByLabelText('Step limit');
    return view;
  };
  const openEditor = async (path = '/agents/helper/edit', props: object = { id: 'helper' }) => {
    const view = openPage(path, AgentEditorPage, props);
    await view.findByRole('textbox', { name: /^Instructions/ });
    return view;
  };
  const shownIn = (view: { queryByTestId: (id: string) => HTMLElement | null }) =>
    view.queryByTestId('agent-file-changed')?.textContent?.replaceAll(/\s+/g, ' ').trim();
  const saveSteps = async (view: Awaited<ReturnType<typeof openSettings>>) => {
    const steps = await view.findByLabelText('Step limit');
    await type(steps, '20');
    await fireEvent.blur(steps);
    await fireEvent.click(await view.findByRole('button', { name: settings.save }));
    await waitFor(async () =>
      expect(await saved()).toMatchObject({ definition: { limits: { steps: 20 } } }),
    );
  };

  test('is shown on the Settings tab, whose save makes whoever read it the author', async () => {
    await changedByHand();
    const view = await openSettings();
    const notice = view.getByTestId('agent-setup');
    expect(notice.textContent).toContain(file.outside);
    expect(notice.textContent).toContain(file.readChange);
    // Both the words last saved here and the ones the file holds, under the file's own name.
    const label = file.change('helper.md', 1);
    expect(shownIn(view)).toContain(label);
    const shownLines = within(view.getByRole('region', { name: file.lines }));
    shownLines.getByRole('region', { name: label });
    shownLines.getByRole('region', { name: 'helper.md' });
    expect(shownIn(view)).toContain('Work.');
    expect(shownIn(view)).toContain('Answer in one sentence.');
    // A tab saves what was changed on it, and the editor a file as it is.
    const review = within(notice).getByRole('link', { name: AGENT_SETUP_COPY.reviewAction });
    expect(review.getAttribute('href')).toBe('/agents/helper/edit');

    await saveSteps(view);
    expect(await saved()).toMatchObject({ state: 'ready', textChange: null });
    await waitFor(() => expect(view.queryByTestId('agent-setup') === null).toBe(true));
  });

  test('stays to be read after a save that doesn’t say it was shown', async () => {
    await changedByHand();
    const { hash, definition: held } = await getAgentDefinition('helper');
    const changed = { ...settingsDefinition(held!, settingsFormOf(held!)), description: 'Helps.' };
    await updateAgent('helper', hash!, changed);
    const { textChange } = await saved();
    expect(textChange?.lastSaved?.revision).toBe(1);
    const view = await openSettings();
    expect(shownIn(view)).toContain('Answer in one sentence.');
    expect(shownIn(view)).toContain('Helps.');
  });

  test('is saved as it is in the editor, which doesn’t call it saved before', async () => {
    await changedByHand();
    const before = await bytes('helper');
    const view = await openEditor();
    expect(view.getByTestId('agent-setup').textContent).toContain(file.outside);
    expect(view.getByTestId('agent-save-status').textContent?.trim()).toBe('');
    await fireEvent.click(view.getByRole('button', { name: edit.saveAction }));
    await waitFor(() => expect(router.pathname).toBe('/agents/helper'));
    expect(await saved()).toMatchObject({ textChange: null });
    expect(await bytes('helper')).toBe(before);
  });

  test('is shown on the page of a copy, whose own save makes whoever read it the author', async () => {
    await changedByHand();
    const view = await openEditor('/agents/new?from=helper', {});
    // This form's save makes nobody the author of the copy, so it shows nothing to read first.
    expect(shownIn(view)).toBeUndefined();
    await fireEvent.click(view.getByRole('button', { name: edit.createAction }));
    await waitFor(() => expect(router.pathname).toBe('/agents/helper-copy'));
    cleanup();

    const copy = await openEditor('/agents/helper-copy/edit', { id: 'helper-copy' });
    expect(shownIn(copy)).toContain('Answer in one sentence.');
    await fireEvent.click(copy.getByRole('button', { name: edit.saveAction }));
    await waitFor(() => expect(router.pathname).toBe('/agents/helper-copy'));
    expect(await saved('helper-copy')).toMatchObject({ textChange: null });
  });

  test('is the whole file where nobody has saved it here', async () => {
    onePerson = false;
    connected = true;
    const text = `---\nname: Helper\nmodel: ${ORDINARY}\n---\nWork.\n`;
    await put('helper', text);
    const view = await openSettings();
    const words = view.getByTestId('agent-setup').textContent;
    expect(words).toContain(file.outside);
    expect(words).toContain(file.readWhole);
    expect(shownIn(view)).toContain('helper.md');
    const name = AGENT_SETUP_COPY.documents.textOf('helper.md');
    expect(view.getByRole('region', { name }).textContent).toBe(text);
  });

  test('says between two distant changes how many lines it leaves out', async () => {
    const lines = Array.from({ length: 20 }, (_, index) => `Line ${index + 1}`);
    await changedByHand(lines.join('\n'));
    const { hash, definition: held } = await getAgentDefinition('helper');
    await updateAgent('helper', hash!, settingsDefinition(held!, settingsFormOf(held!)), {
      shownHash: hash!,
    });
    const changed = lines.with(1, 'Second').with(18, 'Nineteenth').join('\n');
    const text = await bytes('helper');
    await put('helper', text.replace(lines.join('\n'), changed));
    const view = await openSettings();
    expect(shownIn(view)).toContain(file.leftOut(10));
    const label = file.change('helper.md', 2);
    for (const part of [1, 2]) view.getByRole('region', { name: file.part(label, part, 2) });
  });

  test('is read again after a refused save on Settings, which keeps what was typed', async () => {
    await changedByHand();
    const view = await openSettings();
    const text = await bytes('helper');
    await put('helper', text.replace('Answer in one', 'Answer in a'));
    const steps = await view.findByLabelText('Step limit');
    await type(steps, '20');
    await fireEvent.blur(steps);
    await fireEvent.click(view.getByRole('button', { name: settings.save }));
    await view.findByText(settings.stale);
    await fireEvent.click(view.getByRole('button', { name: settings.reload }));
    await waitFor(() => expect(view.queryByText(settings.stale) === null).toBe(true));
    expect((view.getByLabelText('Step limit') as HTMLInputElement).value).toBe('20');
    expect(shownIn(view)).toContain('Answer in a sentence.');
    await takesPresses();
    await fireEvent.click(view.getByRole('button', { name: settings.save }));
    await waitFor(async () =>
      expect(await saved()).toMatchObject({
        textChange: null,
        definition: { limits: { steps: 20 }, instructions: 'Answer in a sentence.\n' },
      }),
    );
  });

  test('comes in over the reason of a refused save on Settings, which is brought into view again', async () => {
    await changedByHand('Work.');
    const view = await openSettings();
    expect(view.queryByTestId('agent-setup') === null).toBe(true);
    const text = await bytes('helper');
    await put('helper', text.replace('Work.', 'Rest.'));
    const steps = await view.findByLabelText('Step limit');
    await type(steps, '20');
    await fireEvent.blur(steps);
    /** Whether the notice stood on the page each time the reason was brought into view. */
    const noticed: boolean[] = [];
    const restoreScroll = stubPrototypeMethod(
      Element.prototype,
      'scrollIntoView',
      function (this: Element) {
        if (!this.textContent.includes(settings.stale)) return;
        noticed.push(view.queryByTestId('agent-setup') !== null);
      },
    );
    /** Says that the page's height changed, while something follows it. */
    let pageResized: (() => void) | undefined;
    class PageResizeObserver {
      readonly #changed: () => void;
      constructor(changed: () => void) {
        this.#changed = changed;
      }
      observe(element: Element) {
        if (element.matches('.ib-agent')) pageResized = this.#changed;
      }
      unobserve() {}
      disconnect() {
        if (pageResized === this.#changed) pageResized = undefined;
      }
    }
    const observer = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')!;
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: PageResizeObserver,
    });
    try {
      await fireEvent.click(view.getByRole('button', { name: settings.save }));
      await view.findByText(settings.stale);
      expect(noticed).toEqual([false]);
      await view.findByTestId('agent-setup');
      pageResized?.();
      expect(noticed).toEqual([false, true]);
      // It stays where the person leaves it.
      await fireEvent.wheel(view.getByText(settings.stale));
      expect(pageResized).toBeUndefined();
      // Refused again with the notice there, it is brought into view from the same Save.
      await takesPresses();
      await fireEvent.click(view.getByRole('button', { name: settings.save }));
      await waitFor(() => expect(noticed).toEqual([false, true, true]));
      // A focus that moves without a key or a pointer is the person's too.
      expect(pageResized).toBeDefined();
      await fireEvent.focusIn(steps);
      expect(pageResized).toBeUndefined();
    } finally {
      restoreScroll();
      Object.defineProperty(globalThis, 'ResizeObserver', observer);
    }
  });

  /** Where the page is once it has read the agent again after a refusal. */
  describe('is where the page lands', () => {
    /** The elements whose top was brought into view, and the ones that only had to be somewhere in it. */
    let tops: Element[];
    beforeEach(() => {
      tops = [];
      cleanups.push(
        stubPrototypeMethod(
          Element.prototype,
          'scrollIntoView',
          function (this: Element, options?: boolean | ScrollIntoViewOptions) {
            if (typeof options === 'object' && options.block === 'start') tops.push(this);
          },
        ),
      );
    });
    const noticeOf = (view: { getByTestId: (id: string) => HTMLElement }) =>
      view.getByTestId('agent-setup').closest<HTMLElement>('.ib-agent-setup')!;
    const landsOnNotice = async (view: Parameters<typeof noticeOf>[0]) => {
      await waitFor(() => expect(document.activeElement === noticeOf(view)).toBe(true));
      expect(tops.at(-1) === noticeOf(view)).toBe(true);
      expect(shownIn(view as never)).toContain('Rest.');
    };
    /** Settings with a change in the form, whose save is refused for what `change` did meanwhile. */
    const refusedOnSettings = async (change: () => Promise<unknown>) => {
      await changedByHand('Work.');
      const view = await openSettings();
      const steps = await view.findByLabelText('Step limit');
      await type(steps, '20');
      await fireEvent.blur(steps);
      await change();
      await fireEvent.click(view.getByRole('button', { name: settings.save }));
      await view.findByText(settings.stale);
      return view;
    };
    const byHandMeanwhile = async () => {
      const text = await bytes('helper');
      await put('helper', text.replace('Work.', 'Rest.'));
    };

    test.each(['reload', 'discard'] as const)('after %s on Settings', async (action) => {
      const view = await refusedOnSettings(byHandMeanwhile);
      await view.findByTestId('agent-setup');
      const button = view.getByRole('button', { name: settings[action] });
      await waitFor(() => expect(button).toHaveProperty('disabled', false));
      await fireEvent.click(button);
      await landsOnNotice(view);
      expect(view.queryByText(settings.stale) === null).toBe(true);
    });

    test('unless the person moved the page while it was read', async () => {
      const view = await refusedOnSettings(byHandMeanwhile);
      await view.findByTestId('agent-setup');
      void fireEvent.click(view.getByRole('button', { name: settings.reload }));
      void fireEvent.wheel(document.body);
      await waitFor(() => expect(document.activeElement === noticeOf(view)).toBe(true));
      expect(tops).toEqual([]);
    });

    test('which stays where it is when there is nothing to read', async () => {
      const view = await refusedOnSettings(async () => {
        const { hash, definition: held } = await getAgentDefinition('helper');
        const definition = settingsDefinition(held!, settingsFormOf(held!));
        await updateAgent('helper', hash!, { ...definition, description: 'Helps.' });
      });
      await fireEvent.click(view.getByRole('button', { name: settings.reload }));
      const form = view.getByTestId('agent-settings-form');
      await waitFor(() => expect(document.activeElement === form).toBe(true));
      expect(view.queryByTestId('agent-setup') === null).toBe(true);
      expect(tops).toEqual([]);
    });

    test('after the editor is reloaded', async () => {
      await changedByHand('Work.');
      const view = await openEditor();
      await byHandMeanwhile();
      await fireEvent.click(view.getByRole('button', { name: edit.saveAction }));
      await fireEvent.click(await view.findByRole('button', { name: edit.stale.action }));
      await landsOnNotice(view);
    });

    test('after a refused change on the Access tab', async () => {
      await changedByHand('Work.');
      const view = openPage('/agents/helper/access', AgentPage);
      const check = await view.findByRole('checkbox', { name: /Check/ });
      await byHandMeanwhile();
      await fireEvent.click(check);
      await landsOnNotice(view);
    });

    test('after a refused restore, which closes its question', async () => {
      await changedByHand('Work.');
      const { hash, definition: held } = await getAgentDefinition('helper');
      const definition = settingsDefinition(held!, settingsFormOf(held!));
      await updateAgent('helper', hash!, { ...definition, description: 'Two.' });
      const view = await openSettings();
      const label = AGENT_PAGE_COPY.versions.restoreLabel(1);
      const restore = await view.findByRole('button', { name: label });
      await byHandMeanwhile();
      await fireEvent.click(restore);
      const confirm = AGENT_PAGE_COPY.versions.restoreDialog.confirm(1);
      const question = await view.findByRole('dialog');
      await fireEvent.click(within(question).getByRole('button', { name: confirm }));
      await landsOnNotice(view);
      expect(view.queryByRole('dialog') === null).toBe(true);
    });
  });

  test('brings the reason of a refused save in the editor into view', async () => {
    await changedByHand();
    const view = await openEditor();
    const text = await bytes('helper');
    await put('helper', text.replace('Answer in one', 'Answer in a'));
    const seen: string[] = [];
    const restoreScroll = stubPrototypeMethod(
      Element.prototype,
      'scrollIntoView',
      function (this: Element) {
        seen.push(this.textContent ?? '');
      },
    );
    try {
      for (const attempt of [1, 2]) {
        await fireEvent.click(view.getByRole('button', { name: edit.saveAction }));
        await waitFor(() =>
          expect(seen.filter((text) => text.includes(edit.stale.title))).toHaveLength(attempt),
        );
      }
    } finally {
      restoreScroll();
    }
  });

  test('is unread in a copy whose source changed after the page read it', async () => {
    await changedByHand();
    const text = await bytes('helper');
    const view = await openEditor('/agents/new?from=helper', {});
    await put('helper', text.replace('Answer in one sentence.', 'Work.'));
    await fireEvent.click(view.getByRole('button', { name: edit.createAction }));
    await waitFor(() => expect(router.pathname).toBe('/agents/helper-copy'));
    expect(await bytes('helper-copy')).toContain('Answer in one sentence.');
    expect(await saved('helper-copy')).toMatchObject({ textChange: { lastSaved: null } });
  });

  test('stands beside the reason an agent on a Worker waits', async () => {
    onePerson = false;
    await byHand();
    const { hash } = await getAgentDefinition('helper');
    const { definition: held } = await getAgentDefinition('helper');
    await updateAgent('helper', hash!, settingsDefinition(held!, settingsFormOf(held!)), {
      shownHash: hash!,
    });
    expect(await saved()).toMatchObject({ state: 'ready', textChange: null });
    const text = await bytes('helper');
    await put('helper', text.replace('Work.', 'Rest.'));
    const view = await openEditor();
    const words = view.getByTestId('agent-setup').textContent;
    expect(words).toContain(AGENT_SETUP_COPY.save);
    expect(words).toContain(file.readChange);
    expect(words).not.toContain(file.outside);
    expect(shownIn(view)).toContain('Rest.');
    await fireEvent.click(view.getByRole('button', { name: AGENT_SETUP_COPY.saveAction }));
    await view.findByText('Saved. Helper can run now.');
  });

  test.each(['on a host with several people', 'on a host with one person'])(
    'has no notice when there is nothing to read %s',
    async (host) => {
      await changedByHand('Work.');
      if (host.endsWith('one person')) {
        onePerson = true;
        const text = await bytes('helper');
        await put('helper', text.replace('Work.', 'Rest.'));
      }
      const view = await openSettings();
      expect(view.queryByTestId('agent-setup') === null).toBe(true);
      expect(shownIn(view)).toBeUndefined();
      await saveSteps(view);
      expect(await saved()).toMatchObject({ state: 'ready', textChange: null });
    },
  );
});

describe('an agent that waits', () => {
  const NOT_PAIRED = "This Worker isn't paired.";
  const NOT_OFFERED = "This Worker doesn't offer that model on that connection.";

  test.each([
    ['worker-not-paired', NOT_PAIRED, ['/health/workers', '/agents/helper/settings']],
    ['worker-choice-not-offered', NOT_OFFERED, ['/agents/helper/settings']],
  ] as const)('stays in the editor after a save that leaves it %s', async (why, words, links) => {
    standing = why;
    await byHand();
    landAt('/agents/helper/edit');
    const view = render(ToastPage, {
      props: { page: AgentEditorPage, pageProps: { id: 'helper' }, client: createQueryClient() },
    } as never);
    await type(await view.findByRole('textbox', { name: /^Description/ }), 'Helps.');
    const notice = () => view.getByTestId('agent-setup');
    expect(notice().textContent).toContain(AGENT_SETUP_COPY.title);
    expect(notice().textContent).toContain(words);
    const hrefs = [...notice().querySelectorAll('a')].map((link) => link.getAttribute('href'));
    expect(hrefs).toEqual([...links]);
    await fireEvent.click(view.getByRole('button', { name: edit.saveAction }));

    await waitFor(() => expect(notice().textContent).toContain(AGENT_SETUP_COPY.savedTitle));
    expect(notice().textContent).toContain(words);
    expect(router.pathname).toBe('/agents/helper/edit');
    expect(await saved()).toMatchObject({ state: 'invalid', description: 'Helps.' });
    // The form holds what was saved, so it is saved again from here.
    expect(view.getByRole('textbox', { name: /^Description/ })).toHaveProperty('value', 'Helps.');
    await type(view.getByRole('textbox', { name: /^Description/ }), 'Helps more.');
    await takesPresses();
    await fireEvent.click(view.getByRole('button', { name: edit.saveAction }));
    await waitFor(async () => expect(await saved()).toMatchObject({ description: 'Helps more.' }));
  });

  test('has a page with its name, the reason, Edit and a Settings tab that puts it right', async () => {
    connected = true;
    standing = 'worker-choice-not-offered';
    await byHand();
    const client = createQueryClient();
    expect(await probeFor('agents', { agent: 'helper' })!(undefined as never, client)).toEqual({
      empty: false,
    });
    landAt('/agents/helper');
    const view = render(ToastPage, { props: { page: AgentPage, client } } as never);
    await view.findByRole('heading', { level: 1, name: 'Helper' });
    expect(view.getByTestId('agent-setup').textContent).toContain(NOT_OFFERED);
    expect(view.getByRole('link', { name: edit.editAction }).getAttribute('href')).toBe(
      '/agents/helper/edit',
    );
    const chat = view.getAllByRole('button', { name: 'New chat' });
    expect(chat.map((button) => button.getAttribute('aria-disabled'))).toEqual(['true']);
    expect(view.queryByRole('link', { name: 'New chat' })).toBeNull();

    router.navigate('/agents/helper/settings', { keep: true });
    await view.findByLabelText(settings.modelLabel, { selector: 'select, button' });
    await waitFor(async () => {
      const labels = await optionLabels(view.container, 'agent-settings-model');
      expect(labels.length).toBeGreaterThan(1);
    });
    await chooseOption(view.container, 'Claude Opus 5', 'agent-settings-model');
    await fireEvent.click(await view.findByRole('button', { name: settings.save }));
    await view.findByText('Saved. Helper can run now.');
    await waitFor(() => expect(view.queryByTestId('agent-setup') === null).toBe(true));
    await view.findByRole('link', { name: 'New chat' });
  });

  test('is listed with the agents that need setup, and a file with a mistake is not', async () => {
    standing = 'worker-not-paired';
    await byHand();
    await put('lead', `---\nname: Lead\nmodel: ${ORDINARY}\nchildren: [helper]\n---\nLead.\n`);
    await put('broken', '---\nname: Broken\nmodel: nobody/nothing\n---\nWork.\n');
    landAt('/agents');
    const view = render(QueryPage, {
      props: { page: AgentList, client: createQueryClient() },
    } as never);
    const list = await view.findByRole('list', { name: AGENTS_COPY.needSetupLabel });
    const words = list.textContent?.replaceAll(/\s+/g, ' ') ?? '';
    expect(words).toContain(`Helper ${AGENTS_COPY.needsSetupBadge}`);
    expect(words).toContain(NOT_PAIRED);
    expect(words).toContain(`The helper "helper" can't run now: ${NOT_PAIRED}`);
    expect(words).not.toContain('Broken');
    const invalid = view.getByRole('list', { name: AGENTS_COPY.invalidListLabel });
    expect(invalid.textContent).toContain('broken');
    expect(invalid.textContent).not.toContain('helper');
  });

  test('is listed in the words of its page for whoever may save it', async () => {
    onePerson = false;
    await byHand();
    landAt('/agents');
    const view = render(QueryPage, {
      props: { page: AgentList, client: createQueryClient() },
    } as never);
    const list = await view.findByRole('list', { name: AGENTS_COPY.needSetupLabel });
    expect(list.textContent).toContain(AGENT_SETUP_COPY.save);
    expect(list.textContent).not.toContain(UNSAVED);
  });

  test('names each helper it waits for, linked and on a line of its own, and no other', async () => {
    standing = 'worker-not-paired';
    await byHand();
    const text = (name: string, children: string) =>
      `---\nname: ${name}\nmodel: ${ORDINARY}\nchildren: [${children}]\n---\nLead.\n`;
    const helper = await bytes('helper');
    await put('second', helper.replace('Helper', 'Second reader'));
    await put('middle', text('Middle', 'second'));
    await put('lead', text('Lead', 'helper, second, middle'));
    // This person may not see one of them.
    hidden = 'second';
    landAt('/agents/lead');
    const view = render(ToastPage, {
      props: { page: AgentPage, client: createQueryClient() },
    } as never);
    const list = await view.findByTestId('agent-setup-helpers');
    const lines = [...list.querySelectorAll('li')].map((line) => [
      line.textContent?.replaceAll(/\s+/g, ' ').trim(),
      line.querySelector('a')?.getAttribute('href'),
    ]);
    expect(lines).toEqual([
      [`Helper: ${NOT_PAIRED}`, '/agents/helper'],
      [`Middle: ${AGENT_SETUP_COPY.helperOfHelper}`, '/agents/middle'],
    ]);
    const words = view.getByTestId('agent-setup').textContent;
    expect(words).toContain(AGENT_SETUP_COPY.helpers);
    expect(words).not.toMatch(/second/i);
  });

  test('with a setting its Worker can’t have says which, in the host’s words', async () => {
    await put(
      'helper',
      `---\nname: Helper\nmodel: ${ON_WORKER.model}\neffort: low\nworker:\n  installation: ${WORKER.installation}\n  billing: ${WORKER.billing}\n---\nWork.\n`,
    );
    landAt('/agents/helper/edit');
    const view = render(EditorPage, { props: { id: 'helper' } } as never);
    await view.findByTestId('agent-problem');
    const issues = view.container.querySelector('.weft-agent-editor__issues')!;
    expect(issues.textContent?.replaceAll(/\s+/g, ' ').trim()).toBe(
      "A Worker can't set an effort for now. Remove effort. (effort)",
    );
  });

  test('the model on its Worker is told apart from the same one on this host', () => {
    expect([modelLabel(ON_WORKER.model), modelLabel('openai/gpt-5')]).toEqual([
      'GPT 5, Worker',
      'GPT 5',
    ]);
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

describe('a chat on a host where no provider is connected', () => {
  const plain = () => put('plain', `---\nname: Plain\nmodel: ${ORDINARY}\n---\nWork.\n`);
  const openPage = (id: string) => {
    landAt(`/agents/${id}`);
    return render(ToastPage, {
      props: { page: AgentPage, client: createQueryClient() },
    } as never);
  };

  test('is offered on the page of an agent on a paired Worker', async () => {
    await byHand();
    const view = openPage('helper');
    const chats = await view.findAllByRole('link', { name: 'New chat' });
    expect(chats[0]?.getAttribute('aria-disabled')).toBeNull();
    await waitFor(() => expect(router.pathname).toBe('/agents/helper'));
    expect(view.queryByTestId('agent-provider-reason') === null).toBe(true);
  });

  test('is held on the page of one that waits, for its Worker and not for a provider', async () => {
    standing = 'worker-not-paired';
    await byHand();
    const view = openPage('helper');
    const setup = await view.findByTestId('agent-setup');
    expect(setup.textContent).toContain(AGENT_SETUP_COPY.pair);
    expect(view.queryByRole('link', { name: 'New chat' }) === null).toBe(true);
    expect(view.queryByTestId('agent-provider-reason') === null).toBe(true);
  });

  test('is held on the page of an agent on none of them, for the provider', async () => {
    await plain();
    const view = openPage('plain');
    await view.findByTestId('agent-provider-reason');
    expect(view.queryByRole('link', { name: 'New chat' }) === null).toBe(true);
  });

  test('is offered in the list for the one on a Worker alone', async () => {
    await byHand();
    await plain();
    landAt('/agents');
    const view = render(QueryPage, {
      props: { page: AgentList, client: createQueryClient() },
    } as never);
    await view.findByText('Plain');
    const held = () =>
      [...view.container.querySelectorAll('[id$="-new-chat-reason"]')].map(({ id }) => id);
    await waitFor(() => expect(held()).toEqual(['plain-new-chat-reason']));
  });

  test('works by the rule every place that starts one reads, and so does a schedule', async () => {
    await plain();
    // Of the agents in files: the one in code is a script, which needs nothing.
    const readiness = async () => {
      const listed = await listAgents();
      const agents = listed.filter(({ kind }) => kind === 'file');
      return chatReadiness({ providers: [{ connected: false }], agents });
    };
    expect(await readiness()).toBe('needs-provider');
    await byHand();
    expect(await readiness()).toBe('ready');
    const waiting = await loadModelAgents(['helper', 'plain']);
    expect([...waiting]).toEqual(['plain']);
  });
});
