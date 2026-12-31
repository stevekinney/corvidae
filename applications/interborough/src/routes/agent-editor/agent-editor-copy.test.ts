/**
 * Duplicate (`/agents/new?from=<agent>`): the form for a new agent, filled from an agent that
 * exists. A built-in agent is copied from its `codeDefinition`, a file agent whole, so approvals and
 * budgets come along. The copy is named and created like any new agent, and a taken identifier is
 * refused the way it always is.
 */
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

import { AGENT_EDITOR_COPY } from '~/src/application/copy/agents.ts';
import type { AgentDetail } from '~/src/lib/agent-definitions.ts';
import {
  catalogFixture,
  faults,
  installBureauStub,
  readyAgent,
  type BureauStub,
} from '~/src/lib/bureau-stub.test-support.ts';
import { installFetchImplementation } from '~/src/lib/live-source/fetch.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import { copyIdentifierOf, copySeedOf } from './agent-copy.ts';
import Harness from './agent-editor-test-harness.test-harness.svelte';

const copy = AGENT_EDITOR_COPY;
const CONNECTED = { name: 'anthropic', hasKey: true, connected: true };

let stub: BureauStub | undefined;

beforeEach(() => {
  if (!(window instanceof Window)) throw new Error('expected a happy-dom test window');
  window.happyDOM.setURL('http://localhost/');
  router.navigate('/', { replace: true });
});

afterEach(() => {
  stub?.restore();
  stub = undefined;
});

/** A built-in agent, as `bureau.agents.definitions.get` shows one. */
function builtIn(codeDefinition: Partial<NonNullable<AgentDetail['codeDefinition']>> = {}) {
  return readyAgent({
    id: 'assistant',
    source: 'code',
    name: 'Assistant',
    hash: null,
    definition: null,
    codeDefinition: {
      name: 'Assistant',
      description: 'Helps with things',
      model: 'anthropic/claude-haiku-5',
      models: [],
      tools: ['lookup-order'],
      skills: ['summarize'],
      card: [],
      instructions: 'Help the person.',
      ...codeDefinition,
    },
  });
}

function bureau(
  source: AgentDetail | (() => never),
  catalog = catalogFixture(),
  handlers: Record<string, (params: Record<string, unknown>) => unknown> = {},
  options: Parameters<typeof installBureauStub>[1] = {},
): BureauStub {
  stub = installBureauStub(
    {
      'bureau.agents.catalog': () => catalog,
      'bureau.agents.definitions.get': typeof source === 'function' ? source : () => source,
      'bureau.agents.definitions.revisions': () => ({ revisions: [] }),
      'bureau.agents.versions.list': () => ({ versions: [] }),
      'bureau.agents.definitions.create': (params) => ({
        id: String(params['id']),
        hash: 'created',
      }),
      ...handlers,
    },
    options,
  );
  return stub;
}

function copyOf(id: string) {
  router.navigate(`/agents/new?from=${encodeURIComponent(id)}`, { replace: true });
  return render(Harness, { props: {} } as never);
}

async function type(element: HTMLElement, value: string): Promise<void> {
  await fireEvent.input(element, { target: { value } });
}

describe('the seed of a copy', () => {
  test('is a built-in agent’s own statement of itself, as a definition that opts out of A2A', () => {
    const seed = copySeedOf(builtIn({ models: ['anthropic/claude-haiku-5'] }));
    expect(seed).toEqual({
      name: 'Assistant copy',
      description: 'Helps with things',
      model: 'anthropic/claude-haiku-5',
      models: ['anthropic/claude-haiku-5'],
      effort: null,
      tools: ['lookup-order'],
      card: [],
      skills: ['summarize'],
      a2a: false,
      limits: { steps: null, cost: null, tools: null },
      retry: null,
      compaction: null,
      interceptors: null,
      escalations: null,
      references: null,
      guardrails: null,
      approvals: null,
      from: null,
      children: null,
      instructions: 'Help the person.',
    });
  });

  test('has no model for a scripted agent, no instructions for one that states none, and no model list', () => {
    const seed = copySeedOf(builtIn({ model: null, instructions: null }));
    expect(seed).toMatchObject({ model: '', instructions: '', models: null });
  });

  test('starts a scripted agent that allows some models on the first of them, so the model list holds it', () => {
    const seed = copySeedOf(builtIn({ model: null, models: ['anthropic/claude-haiku-5'] }));
    expect(seed).toMatchObject({
      model: 'anthropic/claude-haiku-5',
      models: ['anthropic/claude-haiku-5'],
    });
  });

  test('is a file agent whole, with its references but without its A2A opt-in', () => {
    const file = readyAgent();
    const seed = copySeedOf({
      ...file,
      definition:
        file.definition === null
          ? null
          : { ...file.definition, a2a: true, references: ['notes.md'] },
    });
    expect(seed).toMatchObject({
      name: 'Researcher copy',
      a2a: false,
      references: ['notes.md'],
    });
    expect(seed?.card).toEqual(file.definition?.card ?? []);
  });

  test('is nothing for an agent with no definition', () => {
    expect(copySeedOf(readyAgent({ state: 'invalid', definition: null }))).toBeNull();
    expect(copySeedOf({ ...builtIn(), codeDefinition: null })).toBeNull();
  });

  test('starts the identifier as <id>-copy, cut to fit, a plugin’s agent under its own name', () => {
    expect(copyIdentifierOf('assistant')).toBe('assistant-copy');
    expect(copyIdentifierOf('demo:assistant')).toBe('assistant-copy');
    const long = 'a'.repeat(64);
    expect(copyIdentifierOf(long)).toBe(`${'a'.repeat(59)}-copy`);
    expect(copyIdentifierOf(`${'a'.repeat(58)}-bbbb`)).toBe(`${'a'.repeat(58)}-copy`);
    expect(copyIdentifierOf('')).toBe('');
  });
});

describe('Duplicate, on the new agent page', () => {
  test('fills the form from a built-in agent, names the copy, and creates a file agent', async () => {
    const calls = bureau(builtIn());
    const { findByRole, getByRole, getByTestId, queryByTestId } = copyOf('assistant');

    const name = await findByRole('textbox', { name: /^Name/ });
    expect((name as HTMLInputElement).value).toBe('Assistant copy');
    expect((getByRole('textbox', { name: /^Identifier/ }) as HTMLInputElement).value).toBe(
      'assistant-copy',
    );
    expect((getByRole('textbox', { name: /^Instructions/ }) as HTMLTextAreaElement).value).toBe(
      'Help the person.',
    );
    expect(getByTestId('agent-copied-from').textContent).toContain('Assistant');
    expect(queryByTestId('agent-copy-dropped-behaviors')).toBeNull();
    // Nothing exists yet: the source was read, and no write was made.
    expect(calls.callsTo('bureau.agents.definitions.create')).toEqual([]);

    await fireEvent.click(getByRole('button', { name: copy.createAction }));

    await waitFor(() => expect(router.pathname).toBe('/agents/assistant-copy'));
    expect(calls.callsTo('bureau.agents.definitions.create')).toEqual([
      {
        method: 'bureau.agents.definitions.create',
        params: {
          id: 'assistant-copy',
          definition: {
            name: 'Assistant copy',
            description: 'Helps with things',
            model: 'anthropic/claude-haiku-5',
            tools: ['lookup-order'],
            card: [],
            skills: ['summarize'],
            a2a: false,
            guardrails: null,
            limits: { steps: null, cost: null, tools: null },
            instructions: 'Help the person.',
          },
        },
      },
    ]);
  });

  test('discloses each behavior the code-agent copy leaves out before the editable fields', async () => {
    const calls = bureau({
      ...builtIn({ tools: ['lookup-order', 'unavailable-tool'] }),
      dropped: [
        'stopWhen',
        'approvals',
        'outputSchema',
        'guardrails',
        'generate',
        'future-behavior',
      ],
    });
    const { findByRole, getByTestId } = copyOf('assistant');
    const name = await findByRole('textbox', { name: /^Name/ });
    const list = getByTestId('agent-copy-dropped-behaviors');

    expect(Array.from(list.querySelectorAll('li'), (item) => item.textContent)).toEqual([
      'When it stops. The copy stops at its step limit.',
      'Asks. Every tool in the copy starts at its default.',
      'Structured output. The copy’s replies have no fixed shape.',
      'Guardrails. The copy runs only the default guardrails.',
      'Its own way of answering. The copy answers with a model instead.',
      'future-behavior',
    ]);
    expect(list.closest('[role="alert"]')).toBe(
      getByTestId('agent-copy-dropped').closest('[role="alert"]'),
    );
    expect(list.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(calls.callsTo('bureau.agents.definitions.create')).toEqual([]);
  });

  test('starts a blank form without a copy behavior notice or source read', async () => {
    const calls = bureau({ ...builtIn(), dropped: ['generate'] });
    router.navigate('/agents/new', { replace: true });
    const { findByRole, queryByTestId } = render(Harness, { props: {} } as never);

    await findByRole('textbox', { name: /^Name/ });
    expect(queryByTestId('agent-copy-dropped-behaviors')).toBeNull();
    expect(calls.callsTo('bureau.agents.definitions.get')).toEqual([]);
  });

  test('lets the person rename the copy before it is created', async () => {
    const calls = bureau(builtIn());
    const { findByRole, getByRole } = copyOf('assistant');
    const identifier = (await findByRole('textbox', { name: /^Identifier/ })) as HTMLInputElement;
    await type(identifier, 'my-assistant');
    await fireEvent.click(getByRole('button', { name: copy.createAction }));
    await waitFor(() => expect(router.pathname).toBe('/agents/my-assistant'));
    expect(calls.callsTo('bureau.agents.definitions.create')[0]?.params['id']).toBe('my-assistant');
  });

  test('keeps a file agent’s tool approvals, budgets, limits, default effort and model list, and drops its A2A opt-in', async () => {
    const file = readyAgent();
    const definition = file.definition;
    if (definition === null) throw new Error('expected a definition');
    const calls = bureau({
      ...file,
      definition: {
        ...definition,
        models: ['anthropic/sonnet', 'anthropic/claude-haiku-5'],
        effort: 'high',
        skills: ['summarize'],
        a2a: true,
        limits: {
          steps: 12,
          cost: { run: 1.5, chat: 4, warn: [0.5, 0.9] },
          tools: { calls: 10, seconds: 30 },
        },
        retry: { attempts: 3, delayMilliseconds: 200, jitter: true },
        compaction: { enabled: true, thresholdPercent: 80 },
        interceptors: ['acme:audit'],
        guardrails: ['acme:pii'],
        approvals: { 'lookup-order': 'always' },
      },
    });
    const { findByRole, getByRole } = copyOf('researcher');
    await findByRole('textbox', { name: /^Name/ });
    await fireEvent.click(getByRole('button', { name: copy.createAction }));
    await waitFor(() => expect(router.pathname).toBe('/agents/researcher-copy'));
    const sent = calls.callsTo('bureau.agents.definitions.create')[0]?.params['definition'];
    expect(sent).toMatchObject({
      name: 'Researcher copy',
      model: 'anthropic/sonnet',
      models: ['anthropic/sonnet', 'anthropic/claude-haiku-5'],
      effort: 'high',
      skills: ['summarize'],
      a2a: false,
      limits: {
        steps: 12,
        cost: { run: 1.5, chat: 4, warn: [0.5, 0.9] },
        tools: { calls: 10, seconds: 30 },
      },
      retry: { attempts: 3, delayMilliseconds: 200, jitter: true },
      compaction: { enabled: true, thresholdPercent: 80 },
      interceptors: ['acme:audit'],
      guardrails: ['acme:pii'],
      approvals: { 'lookup-order': 'always' },
    });
  });

  test('creates the copy with the original’s references, which sit in the directory it lands in', async () => {
    const file = readyAgent();
    const definition = file.definition;
    if (definition === null) throw new Error('expected a definition');
    const calls = bureau({
      ...file,
      definition: { ...definition, references: ['notes.md', 'style/guide.md'] },
    });
    const { findByRole, getByRole } = copyOf('researcher');
    await findByRole('textbox', { name: /^Name/ });
    await fireEvent.click(getByRole('button', { name: copy.createAction }));
    await waitFor(() => expect(router.pathname).toBe('/agents/researcher-copy'));
    expect(
      calls.callsTo('bureau.agents.definitions.create')[0]?.params['definition'],
    ).toMatchObject({ references: ['notes.md', 'style/guide.md'] });
  });

  test('sends no references for a copy of an agent that has none', async () => {
    const calls = bureau(readyAgent());
    const { findByRole, getByRole } = copyOf('researcher');
    await findByRole('textbox', { name: /^Name/ });
    await fireEvent.click(getByRole('button', { name: copy.createAction }));
    await waitFor(() => expect(router.pathname).toBe('/agents/researcher-copy'));
    expect(
      calls.callsTo('bureau.agents.definitions.create')[0]?.params['definition'],
    ).not.toHaveProperty('references');
  });

  test('shows the Bureau’s refusal when a plugin agent’s references are out of reach', async () => {
    const file = readyAgent({ id: 'demo:researcher' });
    const definition = file.definition;
    if (definition === null) throw new Error('expected a definition');
    const refusal =
      '"demo:researcher" names reference documents that sit beside the plugin’s files, so it cannot be duplicated.';
    const calls = bureau(
      { ...file, definition: { ...definition, references: ['notes.md'] } },
      catalogFixture(),
      {
        'bureau.agents.definitions.create': () => {
          throw faults.unprocessable(refusal);
        },
      },
    );
    const { findByRole, getByRole, findByText } = copyOf('demo:researcher');
    await findByRole('textbox', { name: /^Name/ });
    await fireEvent.click(getByRole('button', { name: copy.createAction }));
    await findByText(refusal);
    expect(router.pathname).toBe('/agents/new');
    expect(
      calls.callsTo('bureau.agents.definitions.create')[0]?.params['definition'],
    ).toMatchObject({ references: ['notes.md'] });
  });

  test('refuses an identifier that is taken, and writes nothing more', async () => {
    const calls = bureau(builtIn(), catalogFixture(), {
      'bureau.agents.definitions.create': () => {
        throw faults.taken('agent-file-exists');
      },
    });
    const { findByRole, getByRole, findByText } = copyOf('assistant');
    await findByRole('textbox', { name: /^Name/ });
    await fireEvent.click(getByRole('button', { name: copy.createAction }));
    await findByText(copy.identifierTaken('assistant-copy'));
    expect(router.pathname).toBe('/agents/new');
    expect(calls.callsTo('bureau.agents.definitions.create')).toHaveLength(1);
    // The form is kept, and a new identifier is tried the way a new agent's is.
    const identifier = getByRole('textbox', { name: /^Identifier/ }) as HTMLInputElement;
    expect(identifier.value).toBe('assistant-copy');
  });

  test('starts a scripted agent’s copy on the first model offered, and says which tools it leaves out', async () => {
    const calls = bureau(
      builtIn({ model: null, tools: ['lookup-order', 'ghost-tool', 'other-ghost'] }),
    );
    const { findByRole, getByRole, getByTestId } = copyOf('assistant');
    await findByRole('textbox', { name: /^Name/ });
    expect(getByTestId('agent-copy-dropped').textContent).toBe(
      copy.copy.droppedTools(['ghost-tool', 'other-ghost']),
    );
    await fireEvent.click(getByRole('button', { name: copy.createAction }));
    await waitFor(() => expect(router.pathname).toBe('/agents/assistant-copy'));
    expect(
      calls.callsTo('bureau.agents.definitions.create')[0]?.params['definition'],
    ).toMatchObject({ model: 'anthropic/claude-sonnet-5', tools: ['lookup-order'] });
  });

  describe('of a Codex agent while Codex lists no models (COR-3265)', () => {
    let restoreFetch: (() => void) | undefined;
    beforeEach(() => {
      restoreFetch = installFetchImplementation(async (input) =>
        String(input instanceof Request ? input.url : input).endsWith('/host/codex/models')
          ? Response.json({ enabled: true, models: [] })
          : new Response('Not found', { status: 404 }),
      );
    });
    afterEach(() => {
      stub?.restore();
      stub = undefined;
      restoreFetch?.();
    });

    const codexAgent = (billing?: 'plan') =>
      readyAgent({
        definition: {
          ...readyAgent().definition!,
          model: 'codex/gpt-5',
          tools: [],
          codex: { workingDirectory: '/work', ...(billing === undefined ? {} : { billing }) },
        },
      });

    test('saves with the payer, the model and the source it was copied from', async () => {
      const calls = bureau(
        codexAgent('plan'),
        catalogFixture(),
        {},
        { passThrough: true, hostProviders: [CONNECTED] },
      );
      const { findByRole, findByTestId, queryByText } = copyOf('researcher');
      // The control for a copy whose payer isn't in use: this one's is.
      await findByTestId('agent-try-provider');
      const save = await findByRole('button', { name: copy.createAction });
      await findByRole('combobox', { name: /^Model/ });
      expect(queryByText('Codex needs setup')).toBeNull();
      await fireEvent.click(save);
      await waitFor(() => expect(router.pathname).toBe('/agents/researcher-copy'));
      expect(calls.callsTo('bureau.agents.definitions.create')[0]?.params).toMatchObject({
        id: 'researcher-copy',
        copyOf: 'researcher',
        definition: {
          model: 'codex/gpt-5',
          codex: { workingDirectory: '/work', billing: 'plan' },
        },
      });
    });

    test('warns that the copy can’t run while its payer isn’t in use, and can still be saved', async () => {
      const message =
        'This agent is set to use your ChatGPT plan, but Codex isn’t using it now. Sign in with ChatGPT to run it.';
      bureau(
        {
          ...codexAgent('plan'),
          state: 'invalid',
          problem: {
            code: 'needs-setup',
            message,
            issues: [{ path: 'codex.billing', message }],
          },
        },
        catalogFixture(),
        {},
        { passThrough: true, hostProviders: [CONNECTED] },
      );
      const { findByRole, findByTestId, getByRole, queryByTestId } = copyOf('researcher');
      const notice = await findByTestId('agent-codex-setup');
      expect(notice.textContent).toContain('Codex needs setup');
      expect(notice.textContent).toContain(message);
      expect(notice.textContent).toContain('You can still save this copy');
      expect(getByRole('link', { name: 'Open model settings' }).getAttribute('href')).toBe(
        '/settings/models',
      );
      const model = (await findByRole('combobox', { name: /^Model/ })) as HTMLSelectElement;
      expect(model.selectedOptions[0]?.textContent?.trim()).toBe('GPT 5');
      // A provider is connected, but not the payer this copy would run on.
      expect(queryByTestId('agent-try-provider')).toBeNull();

      await fireEvent.click(await findByRole('button', { name: copy.createAction }));
      await waitFor(() => expect(router.pathname).toBe('/agents/researcher-copy'));
    });

    test('still waits for Codex when the agent copied names no payer', async () => {
      const calls = bureau(codexAgent(), catalogFixture(), {}, { passThrough: true });
      const { findByText, getByRole } = copyOf('researcher');
      await findByText('Codex needs setup');
      const save = getByRole('button', { name: copy.createAction }) as HTMLButtonElement;
      expect(save.disabled).toBe(true);
      // Enter in a field submits the form without the button.
      await fireEvent.submit(document.getElementById('agent-name')!.closest('form')!);
      expect(calls.callsTo('bureau.agents.definitions.create')).toEqual([]);
    });
  });

  test('says so when the agent to copy cannot be read, and offers to try again', async () => {
    const calls = bureau(() => {
      throw faults.notFound('assistant');
    });
    const { findByText, getByRole } = copyOf('assistant');
    await findByText(copy.copy.sourceFailed.title);
    expect(() => getByRole('button', { name: copy.createAction })).toThrow();
    await fireEvent.click(getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(calls.callsTo('bureau.agents.definitions.get')).toHaveLength(2));
  });

  test('says so when the agent is a file with nothing to copy', async () => {
    bureau(readyAgent({ state: 'invalid', definition: null }));
    const { findByText } = copyOf('researcher');
    await findByText(copy.copy.sourceFailed.title);
  });

  test('goes back to the agent it was copied from on Cancel', async () => {
    bureau(builtIn());
    const { findByRole, getByRole } = copyOf('assistant');
    await findByRole('textbox', { name: /^Name/ });
    await fireEvent.click(getByRole('button', { name: copy.cancelAction }));
    await waitFor(() => expect(router.pathname).toBe('/agents/assistant'));
  });
});
