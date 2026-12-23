import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';

import { RETRY_LABEL } from '~/src/application/copy/views.ts';
import { readyAgent, StubFault } from '~/src/lib/bureau-stub.test-support.ts';
import { clockTime } from '~/src/lib/format/clock.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import { AGENT, bureau, CONTEXT, landAt } from '~/src/lib/route-component.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import { HOOKS_COPY } from '~/src/routes/hooks/hook-copy.ts';
import {
  chatListRequest,
  DEFAULT_CHAT_FILTERS,
  sortOf,
  startedByOf,
  stateOf,
} from './agent-chat-filters.ts';
import AgentDetail from './agent-detail.svelte';

let restore: (() => void) | undefined;
afterEach(() => {
  setSystemTime();
  cleanup();
  restore?.();
  restore = undefined;
});

const mount = () => render(QueryPage, { props: { page: AgentDetail } } as never);

const FILE_AGENT = {
  ...AGENT,
  name: 'researcher',
  displayName: 'Researcher',
  kind: 'file',
  description: 'Finds sources.',
};

type Answers = Parameters<typeof bureau>[0];

function serve(extra: Answers = {}, definition = readyAgent({ id: 'researcher' })) {
  const served = bureau({
    'bureau.agents.list': () => ({ agents: [FILE_AGENT] }),
    'bureau.agents.definitions.get': () => definition,
    'bureau.contexts.list': () => ({
      contexts: [{ ...CONTEXT, agentName: 'researcher' }],
      nextOffset: null,
    }),
    'bureau.memory.list': () => ({ memories: [], nextOffset: null }),
    ...extra,
  });
  restore = served.restore;
  return served;
}

const lastListed = (served: ReturnType<typeof serve>) =>
  served.calls
    .filter((call) => call.method === 'bureau.contexts.list' && 'agentName' in call.params)
    .at(-1)?.params;

describe('the request the Chats tab makes', () => {
  test('sends no filter for the defaults and names the order', () => {
    expect(chatListRequest(DEFAULT_CHAT_FILTERS)).toEqual({
      sortBy: 'updatedAt',
      sortOrder: 'desc',
    });
  });

  test('sends each filter that is set so the Bureau applies it before it cuts a page', () => {
    expect(
      chatListRequest({
        state: 'needs-you',
        startedBy: 'schedule',
        title: 'refund',
        sort: 'oldest',
      }),
    ).toEqual({
      origin: 'schedule',
      activity: 'awaiting-input',
      titleContains: 'refund',
      sortBy: 'createdAt',
      sortOrder: 'asc',
    });
    expect(chatListRequest({ ...DEFAULT_CHAT_FILTERS, state: 'running' }).activity).toBe('running');
    expect(chatListRequest({ ...DEFAULT_CHAT_FILTERS, sort: 'newest' })).toMatchObject({
      sortBy: 'createdAt',
      sortOrder: 'desc',
    });
  });
});

describe('what the filter row reports', () => {
  test('reads each select as the filter it stands for, and the clearing row as no filter', () => {
    expect(startedByOf('schedule')).toBe('schedule');
    expect(startedByOf('goal')).toBe('goal');
    expect(startedByOf('')).toBe('any');
    expect(startedByOf('nonsense')).toBe('any');
    expect(sortOf('oldest')).toBe('oldest');
    expect(sortOf('newest')).toBe('newest');
    expect(sortOf('')).toBe('updated');
    expect(stateOf('running')).toBe('running');
    expect(stateOf('needs-you')).toBe('needs-you');
    expect(stateOf('nonsense')).toBe('all');
  });
});

describe('the Chats tab', () => {
  test('asks for the state a person picks and reads the first page again', async () => {
    landAt('/agents/researcher');
    const served = serve();
    const { findByRole } = mount();

    await fireEvent.click(await findByRole('radio', { name: /^Waiting on you/ }));

    await waitFor(() =>
      expect(lastListed(served)).toMatchObject({ activity: 'awaiting-input', offset: 0 }),
    );
    // An archived chat is put away: the agent's chats leave it out (COR-2285 V5).
    expect(lastListed(served)).toMatchObject({ archived: 'exclude' });
  });

  test('asks for a title when the search is submitted', async () => {
    landAt('/agents/researcher');
    const served = serve();
    const { findByRole } = mount();

    const search = await findByRole('searchbox', { name: 'Search chats by title' });
    await fireEvent.input(search, { target: { value: 'refund' } });

    await waitFor(() => expect(lastListed(served)).toMatchObject({ titleContains: 'refund' }));
  });

  test('says a filter matched nothing with the filtered kind and clears it', async () => {
    landAt('/agents/researcher');
    const served = serve({
      'bureau.contexts.list': (params) =>
        params['activity'] === undefined
          ? { contexts: [{ ...CONTEXT, agentName: 'researcher' }], nextOffset: null }
          : { contexts: [], nextOffset: null },
    });
    const { container, findByRole, findByText } = mount();
    await findByText('Plan the week');

    await fireEvent.click(await findByRole('radio', { name: /^Running/ }));

    await findByText('No chats match');
    expect(container.querySelector('[data-cinder-kind="filtered"]')).not.toBeNull();
    // No inline status line stands in for the empty state (the filter bar's own live region is not one).
    const lines = [...container.querySelectorAll('[role="status"]')].filter(
      (line) => line.closest('[role="search"]') === null,
    );
    expect(lines).toHaveLength(0);
    await fireEvent.click(await findByRole('button', { name: 'Clear filters' }));
    await findByText('Plan the week');
    expect(lastListed(served)?.['activity']).toBeUndefined();
  });

  test('counts every chat it lists, whoever started it, and leaves the header to the ones a person started', async () => {
    landAt('/agents/researcher');
    const all = [
      { id: 'a', activity: 'idle', origin: 'chat' },
      { id: 'b', activity: 'idle', origin: 'chat' },
      { id: 'c', activity: 'running', origin: 'chat' },
      { id: 'd', activity: 'idle', origin: 'chat' },
      { id: 'goal', activity: 'awaiting-input', origin: 'goal' },
      { id: 'put-away', activity: 'idle', origin: 'schedule', archived: true },
    ];
    serve({
      'bureau.contexts.list': (params) => ({
        contexts: all
          .filter((chat) => params['origin'] === undefined || chat.origin === params['origin'])
          .filter((chat) => params['archived'] !== 'exclude' || chat.archived !== true)
          .map(({ id, activity }) => ({
            ...CONTEXT,
            id,
            title: id,
            agentName: 'researcher',
            activity,
          })),
        nextOffset: null,
      }),
    });
    const { container, findByRole, findByTestId } = mount();

    await findByRole('radio', { name: /^All/ });
    const words = (selector: string) =>
      [...container.querySelectorAll(selector)].map((element) =>
        (element.textContent ?? '').replaceAll(/\s+/g, ' ').trim(),
      );
    await waitFor(() =>
      expect(words('[role="radio"]')).toEqual(['All,5', 'Waiting on you,1', 'Running,1']),
    );
    expect(words('[role="tab"]')).toContain('Chats 5');
    expect(container.querySelectorAll('[data-chat]')).toHaveLength(5);
    const status = await findByTestId('agent-status');
    await waitFor(() => expect(status.textContent).toContain('Running, 4 chats started by you'));
  });

  test('marks a chat that is running or waiting on a person, in the order the Bureau cut them', async () => {
    landAt('/agents/researcher');
    serve({
      'bureau.contexts.list': () => ({
        contexts: [
          {
            ...CONTEXT,
            id: 'a',
            title: 'Waiting chat',
            agentName: 'researcher',
            activity: 'awaiting-input',
          },
          {
            ...CONTEXT,
            id: 'b',
            title: 'Running chat',
            agentName: 'researcher',
            activity: 'running',
          },
          { ...CONTEXT, id: 'c', title: 'Quiet chat', agentName: 'researcher', activity: 'idle' },
        ],
        nextOffset: null,
      }),
    });
    const { container, findByText } = mount();

    await findByText('Waiting chat');

    const rows = [...container.querySelectorAll('[data-chat]')];
    expect(rows.map((row) => row.getAttribute('data-chat'))).toEqual(['a', 'b', 'c']);
    expect(rows[0]?.textContent).toContain('Waiting chat');
    expect(rows[1]?.textContent).toContain('Running chat');
    expect(rows[2]?.textContent).toContain('Quiet chat');
    // Each row leads with its status word, which is the Waiting on you of the chat list.
    expect(rows[0]?.textContent).toContain('Waiting on you');
    expect(rows[1]?.textContent).toContain('Running');
    expect(rows[2]?.textContent).toContain('Done');
    // On a phone the list runs edge to edge on the shared mechanism, not in a second gutter.
    expect(rows[0]?.closest('.cinder-edge-to-edge-list')).not.toBeNull();
  });

  test('says an agent with no chats has none, with New chat as the action', async () => {
    landAt('/agents/researcher');
    serve({ 'bureau.contexts.list': () => ({ contexts: [], nextOffset: null }) });
    const { container, findByText } = mount();

    // The header says "No chats yet" from the agent's counts before the tab's own read lands, so
    // wait for the tab's empty state itself; once it shows, the header does not say it again.
    await findByText('Chats with Researcher appear here, newest first.');
    await waitFor(() =>
      expect(container.querySelector('[data-testid="agent-status"]')?.outerHTML ?? null).toBeNull(),
    );

    expect(container.querySelector('[data-cinder-kind="first-use"]')).not.toBeNull();
    expect(container.querySelector('[role="status"]')).toBeNull();
    const action = container.querySelector('[data-cinder-kind="first-use"] a');
    expect(action?.textContent).toContain('New chat');
  });
});

describe('the Instructions tab', () => {
  test('renders the file’s body as a document and lists its reference documents', async () => {
    landAt('/agents/researcher/instructions');
    const definition = readyAgent({ id: 'researcher' });
    if (definition.definition === null) throw new Error('expected a definition');
    serve(
      {},
      {
        ...definition,
        definition: {
          ...definition.definition,
          instructions: '# Be careful\n\nCite **every** source.',
          references: ['references/style.md', 'references/glossary.md'],
        },
        referenceSizes: [
          { path: 'references/style.md', size: 4096 },
          { path: 'references/glossary.md', size: 1536 },
        ],
      },
    );
    const { container, findByTestId, findAllByRole } = mount();

    const body = await findByTestId('agent-instructions-body');

    expect(body.querySelector('strong')?.textContent).toBe('every');
    expect(body.querySelector('h1, h2')?.textContent).toBe('Be careful');
    // The instructions keep Cinder's Markdown rhythm, so paragraphs do not run together.
    expect(body.classList).toContain('cinder-markdown-content');
    const references = await findByTestId('agent-references');
    expect(
      [...references.querySelectorAll('li')].map((item) => item.querySelector('code')?.textContent),
    ).toEqual(['references/style.md', 'references/glossary.md']);
    // Each document says its size, a whole number of units without its decimal.
    const items = [...references.querySelectorAll('li')];
    expect(items[0]?.textContent).toContain('4\u00a0KB');
    expect(items[0]?.textContent).not.toContain('4.0');
    expect(items[1]?.textContent).toContain('1.5\u00a0KB');
    // The documents are changed in the editor, which the note's link opens.
    const note = await findByTestId('agent-references-note');
    expect(note.textContent).toContain(
      'Documents are added and removed in the editor, so each change becomes a version.',
    );
    expect(within(note).getByRole('link', { name: 'Edit agent' }).getAttribute('href')).toBe(
      '/agents/researcher/edit?section=references',
    );
    // The header holds the one Edit; the tab does not repeat it (sweep S51).
    const edits = await findAllByRole('link', { name: 'Edit' });
    expect(edits.map((edit) => edit.getAttribute('href'))).toEqual(['/agents/researcher/edit']);
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  test('says an agent with no reference documents reads none', async () => {
    landAt('/agents/researcher/instructions');
    serve();
    const { container, findByTestId } = mount();

    const line = await findByTestId('agent-no-references');

    // One muted line, not an empty state, with the editor as its one link (row 39r).
    expect(line.textContent?.replaceAll(/\s+/g, ' ').trim()).toBe(
      'None added. Add one in the editor.',
    );
    expect(within(line).getAllByRole('link')).toHaveLength(1);
    expect(within(line).getByRole('link', { name: 'the editor' }).getAttribute('href')).toBe(
      '/agents/researcher/edit?section=references',
    );
    expect(container.querySelector('[data-cinder-kind="first-use"]')).toBeNull();
    expect(container.textContent).not.toContain('No reference documents');
  });

  test('says which version of the file it shows and who saved it', async () => {
    landAt('/agents/researcher/instructions');
    const definition = readyAgent({ id: 'researcher' });
    serve(
      {
        'bureau.agents.versions.list': () => ({
          versions: [
            {
              revision: 4,
              hash: 'identity-4',
              savedAt: '2026-10-29T15:00:00.000Z',
              savedBy: 'anonymous:local',
              definition: definition.definition,
              changedKeys: ['instructions'],
            },
          ],
        }),
      },
      definition,
    );
    const { findByTestId } = mount();

    const line = await findByTestId('agent-version');

    expect(line.textContent).toMatch(/^Version 4, saved Oct \d+ by you$/);
  });

  test('says an agent defined in code cannot be edited, and offers no Edit', async () => {
    landAt('/agents/assistant/instructions');
    const served = bureau({
      'bureau.agents.list': () => ({ agents: [AGENT] }),
      'bureau.agents.definitions.get': () => ({
        ...readyAgent({ id: 'assistant' }),
        source: 'code',
        hash: null,
        definition: null,
        codeDefinition: {
          name: 'assistant',
          description: null,
          model: null,
          models: [],
          tools: [],
          skills: [],
          card: [],
          instructions: 'Answer every message.',
        },
      }),
      'bureau.memory.list': () => ({ memories: [], nextOffset: null }),
    });
    restore = served.restore;
    const { findByTestId, queryByRole } = mount();

    await findByTestId('agent-built-in');

    const body = await findByTestId('agent-instructions-body');
    expect(body.textContent).toContain('Answer every message.');
    expect(queryByRole('link', { name: 'Edit' })).toBeNull();
  });
});

describe('the Hooks tab', () => {
  const HOOK = {
    id: 'hook-1',
    owner: 'anonymous:local',
    name: null,
    action: { type: 'notify', title: null },
    events: ['review.requested'],
    scope: { kind: 'agent', id: 'researcher' },
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    revision: 1,
    lastDelivery: null,
  };

  test('lists the hooks the Bureau holds for this agent, and New hook starts one limited to it', async () => {
    const served = serve({ 'bureau.hooks.list': () => ({ hooks: [HOOK] }) });
    landAt('/agents/researcher/hooks');
    const view = mount();

    await view.findByRole('link', {
      name: 'When a review is waiting, notify me',
    });
    expect(served.calls.find((call) => call.method === 'bureau.hooks.list')?.params).toEqual({
      scope: { kind: 'agent', id: 'researcher' },
    });
    const newHook = view.getByRole('link', { name: HOOKS_COPY.newAction });
    expect(newHook.getAttribute('href')).toContain('/hooks/new?agent=researcher');

    // A click meant for a new tab is the browser's to follow.
    await fireEvent.click(newHook, { metaKey: true });
    expect(router.pathname).toBe('/agents/researcher/hooks');
    await fireEvent.click(newHook);
    await waitFor(() => expect(router.pathname).toBe('/hooks/new'));
    expect(router.search.get('agent')).toBe('researcher');
  });

  test('says an agent with no hooks has none, with New hook as the action', async () => {
    serve({ 'bureau.hooks.list': () => ({ hooks: [] }) });
    landAt('/agents/researcher/hooks');
    const view = mount();

    await view.findByRole('heading', { name: HOOKS_COPY.agentTab.emptyTitle('Researcher') });
    expect(view.getByText(HOOKS_COPY.agentTab.emptyDescription)).not.toBeNull();
    // The empty state's New hook is secondary, like the one over the rows (sweep S51).
    const action = view.getByRole('link', { name: HOOKS_COPY.newAction });
    expect(action.classList.contains('button-variant-secondary')).toBe(true);
    expect(action.getAttribute('href')).toContain('/hooks/new?agent=researcher');
  });

  test('says what the list is, with a secondary New hook, and words each row’s switch by its state', async () => {
    serve({ 'bureau.hooks.list': () => ({ hooks: [HOOK] }) });
    landAt('/agents/researcher/hooks');
    const view = mount();

    await view.findByRole('link', { name: 'When a review is waiting, notify me' });

    expect(view.getByText(HOOKS_COPY.agentTab.intro('Researcher'))).not.toBeNull();
    expect(
      view
        .getByRole('link', { name: HOOKS_COPY.newAction })
        .classList.contains('button-variant-secondary'),
    ).toBe(true);
    expect(view.getByText(HOOKS_COPY.row.on)).not.toBeNull();
    expect(view.getByRole('switch').getAttribute('aria-checked')).toBe('true');
  });

  test('shows the raw event code beside an agent hook’s accurate event sentence', async () => {
    // The hook's last delivery was minutes ago, the same day, so its time is a clock time.
    setSystemTime(new Date(Date.UTC(2026, 10, 2, 16, 46)));
    serve({
      'bureau.hooks.list': () => ({
        hooks: [
          {
            ...HOOK,
            name: 'Refund audit',
            events: ['review.approved'],
            action: { type: 'webhook', url: 'https://audit.example.com/refunds' },
            lastDelivery: {
              id: 'delivery-delivered',
              kind: 'review.approved',
              test: false,
              status: 'delivered',
              lastAttempt: null,
              createdAt: Date.UTC(2026, 10, 2, 16, 33),
              updatedAt: Date.UTC(2026, 10, 2, 16, 33),
            },
          },
        ],
      }),
    });
    landAt('/agents/researcher/hooks');
    const view = mount();

    await view.findByRole('link', { name: 'Refund audit' });
    const row = view.container.querySelector<HTMLElement>('li[data-hook="hook-1"]');
    expect(row?.querySelector('.ib-hooks__event')?.textContent).toBe('review.approved');
    expect(row?.textContent).toContain(
      'When a review is approved, send a webhook to https://audit.example.com/refunds',
    );
    // Delivered and on, with the time of its last delivery (row 38t).
    expect(row?.querySelector('[data-status-word="Delivered"]')).not.toBeNull();
    expect(row?.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true');
    expect(row?.querySelector('.cinder-stacked-list-item__time')?.textContent).toContain(
      clockTime(Date.UTC(2026, 10, 2, 16, 33)),
    );
  });

  test('says a home with hooks off has none, and offers to read again when a read fails', async () => {
    serve({
      'bureau.hooks.list': () => {
        throw new StubFault('UnsupportedCapability', 501, 'This Bureau has no hooks', {
          capability: 'hooks',
        });
      },
    });
    landAt('/agents/researcher/hooks');
    const off = mount();
    await off.findByRole('heading', { level: 2, name: HOOKS_COPY.unavailable.title });
    cleanup();
    restore?.();

    let failing = true;
    serve({
      'bureau.hooks.list': () => {
        if (failing) throw new StubFault('EngineFailure', 500, 'It broke.');
        return { hooks: [HOOK] };
      },
    });
    landAt('/agents/researcher/hooks');
    const view = mount();
    await view.findByTestId('agent-tab-failed');
    failing = false;
    await fireEvent.click(view.getByRole('button', { name: RETRY_LABEL }));
    await view.findByRole('link', {
      name: 'When a review is waiting, notify me',
    });
  });
});

describe('the Settings tab', () => {
  const withSettings = () => {
    const definition = readyAgent({ id: 'researcher' });
    if (definition.definition === null) throw new Error('expected a definition');
    return {
      ...definition,
      definition: {
        ...definition.definition,
        models: ['anthropic/haiku'],
        guardrails: ['acme:tripwire'],
        limits: { steps: 12, cost: { run: 1.5 }, tools: { calls: 30, seconds: 90 } },
      },
    };
  };
  // Bureau lists every key on a first version, and `[]` on a later save that changed nothing.
  const ALL_KEYS = ['name', 'model', 'instructions'];
  const version = (revision: number, hash: string, changedKeys: string[]) => ({
    revision,
    hash,
    savedAt: '2026-10-19T09:00:00.000Z',
    savedBy: revision === 1 ? null : 'anonymous:local',
    owner: 'anonymous:local',
    definition: withSettings().definition,
    referenceDigests: null,
    changedKeys,
  });

  test('shows the model and its provider, the models to switch to and the step limit as a form, and leaves access to its own tab', async () => {
    landAt('/agents/researcher/settings');
    serve({ 'bureau.agents.versions.list': () => ({ versions: [] }) }, withSettings());
    const { findByTestId, findByLabelText, container } = mount();

    const model = await findByTestId('agent-settings-model');
    await waitFor(() => expect(model.textContent?.trim()).toBe('Sonnet, Anthropic'));
    const awaited468 = await findByTestId('agent-settings-models');
    expect(awaited468.textContent).toContain('Haiku');
    const steps = (await findByLabelText('Step limit')) as HTMLInputElement;
    await waitFor(() => expect(steps.value).toBe('12'));

    const settings = await findByTestId('agent-settings');
    for (const text of ['acme:tripwire', '$1.50', '90 seconds']) {
      expect(settings.textContent).not.toContain(text);
    }
    expect(container.querySelector('[data-testid="agent-versions"]')).not.toBeNull();
  });

  test('marks the effort a chat starts at, and none when the file sets none', async () => {
    landAt('/agents/researcher/settings');
    const agent = withSettings();
    serve(
      { 'bureau.agents.versions.list': () => ({ versions: [] }) },
      {
        ...agent,
        definition: { ...agent.definition, effort: 'high' },
      },
    );
    const { findByRole } = mount();
    const effort = await findByRole('radio', { name: 'High' });
    expect(effort.getAttribute('aria-checked')).toBe('true');
  });

  test('marks no effort for an agent whose file sets none', async () => {
    landAt('/agents/researcher/settings');
    serve({ 'bureau.agents.versions.list': () => ({ versions: [] }) }, withSettings());
    const { findAllByRole, findByRole } = mount();
    const effort = await findByRole('radio', { name: 'None' });
    expect(effort.getAttribute('aria-checked')).toBe('true');
    const effortChoices = await findAllByRole('radio');
    expect(effortChoices.map((option) => option.textContent?.trim())).toEqual([
      'None',
      'Low',
      'Medium',
      'High',
    ]);
  });

  test('restores an older version over the hash of the file as read, once confirmed, and lists the result', async () => {
    landAt('/agents/researcher/settings');
    let versions = [version(2, 'identity-2', ['instructions']), version(1, 'identity-1', ALL_KEYS)];
    const served = serve(
      {
        'bureau.agents.versions.list': () => ({ versions }),
        'bureau.agents.versions.restore': () => {
          versions = [version(3, 'identity-3', ['instructions']), ...versions];
          return { id: 'researcher', hash: 'hash-3', revision: 3 };
        },
      },
      withSettings(),
    );
    const { findByRole, findByText, queryByRole } = mount();

    // The newest version is the one the file holds, so only the older one offers Restore.
    await findByText('Version 2');
    expect(queryByRole('button', { name: 'Restore Version 2' })).toBeNull();
    const restoreButton = await findByRole('button', { name: 'Restore Version 1' });
    expect(restoreButton.hasAttribute('data-changes')).toBe(true);
    await fireEvent.click(restoreButton);

    // Nothing is written until the question is answered.
    const dialog = await findByRole('dialog', { name: 'Restore Version 1?' });
    expect(served.calls.some((call) => call.method === 'bureau.agents.versions.restore')).toBe(
      false,
    );
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Restore Version 1' }));

    await findByText('Version 3');
    expect(
      served.calls.find((call) => call.method === 'bureau.agents.versions.restore')?.params,
    ).toEqual({ id: 'researcher', revision: 1, expectedHash: 'hash-1' });
  });

  test('shows what each version changed in the Bureau’s words, and the restore question names them (rows 38x, 38z, COR-2429)', async () => {
    landAt('/agents/researcher/settings');
    const versions = [
      {
        ...version(4, 'identity-4', ['instructions', 'tools']),
        summary: 'Instructions: added “Refunds over $25 need approval.”; Tools: added issue-refund',
      },
      { ...version(3, 'identity-3', ['description']), summary: 'Description: changed' },
      { ...version(2, 'identity-2', ['instructions']), summary: 'Instructions: rewrote' },
      { ...version(1, 'identity-1', ALL_KEYS), summary: 'Created' },
    ];
    // The tools of version 4 hold the one it added, so the page names it in its own words.
    const v3 = versions[1]?.definition;
    if (v3 === undefined) throw new Error('expected a definition');
    versions[0] = {
      ...(versions[0] as (typeof versions)[number]),
      definition: { ...v3, tools: [...v3.tools, 'issue-refund'] },
    };
    serve({ 'bureau.agents.versions.list': () => ({ versions }) }, withSettings());
    const { findByRole, findByTestId } = mount();

    const list = await findByTestId('agent-versions');
    await waitFor(() =>
      expect(list.textContent).toContain(
        'Instructions: added “Refunds over $25 need approval.”; Tools: added Issue refund',
      ),
    );
    expect(list.textContent).toContain('Instructions: rewrote');
    expect(list.textContent).toContain('Created');

    await fireEvent.click(await findByRole('button', { name: 'Restore Version 3' }));
    const dialog = await findByRole('dialog', { name: 'Restore Version 3?' });
    expect(dialog.textContent).toContain(
      // One colon each, and no period doubled after the quoted line (design review 2).
      'Restoring Version 3 removes Version 4’s changes (Instructions: added “Refunds over $25 need approval.”; Tools: added Issue refund). This makes Version 5',
    );
  });

  test('restores a built-in agent’s version over the hash of its overrides (row 38z, COR-2429)', async () => {
    landAt('/agents/assistant/settings');
    const overrideVersion = (revision: number, instructions: string) => ({
      revision,
      hash: `overrides-${String(revision)}`,
      savedAt: '2026-10-19T09:00:00.000Z',
      savedBy: 'anonymous:local',
      owner: 'anonymous:local',
      definition: null,
      overrides: { instructions },
      referenceDigests: null,
      changedKeys: ['instructions'],
      summary: `Instructions: added “${instructions}”`,
    });
    const served = bureau({
      'bureau.agents.list': () => ({ agents: [AGENT] }),
      'bureau.agents.definitions.get': () => ({
        ...readyAgent({ id: 'assistant' }),
        source: 'code',
        hash: null,
        definition: null,
        codeDefinition: {
          name: 'assistant',
          description: null,
          model: 'anthropic/sonnet',
          models: [],
          tools: [],
          skills: [],
          card: [],
          instructions: 'Ask before refunds.',
        },
      }),
      // The hash of the overrides in force, which a restore names: never a version's own hash.
      'bureau.agents.overrides.get': () => ({
        id: 'assistant',
        hash: 'hash-in-force',
        version: 2,
        overrides: { instructions: 'Ask before refunds.' },
        ownTools: [],
      }),
      'bureau.agents.versions.list': () => ({
        versions: [
          overrideVersion(2, 'Ask before refunds.'),
          overrideVersion(1, 'Answer briefly.'),
        ],
      }),
      'bureau.agents.versions.restore': () => ({ id: 'assistant', hash: 'hash-3', revision: 3 }),
      'bureau.agents.catalog': () => ({ models: [], tools: [] }),
      'bureau.contexts.list': () => ({ contexts: [], nextOffset: null }),
      'bureau.memory.list': () => ({ memories: [], nextOffset: null }),
    });
    restore = served.restore;
    const { findByRole } = mount();

    await fireEvent.click(await findByRole('button', { name: 'Restore Version 1' }));
    const dialog = await findByRole('dialog', { name: 'Restore Version 1?' });
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Restore Version 1' }));

    await waitFor(() =>
      expect(
        served.calls.find((call) => call.method === 'bureau.agents.versions.restore')?.params,
      ).toEqual({ id: 'assistant', revision: 1, expectedHash: 'hash-in-force' }),
    );
  });

  test('says why a restore was refused', async () => {
    landAt('/agents/researcher/settings');
    serve(
      {
        'bureau.agents.versions.list': () => ({
          versions: [version(2, 'identity-2', []), version(1, 'identity-1', ALL_KEYS)],
        }),
        'bureau.agents.versions.restore': () => {
          throw new StubFault('Unprocessable', 422, 'The model is gone.');
        },
      },
      withSettings(),
    );
    const { findByRole } = mount();

    await fireEvent.click(await findByRole('button', { name: 'Restore Version 1' }));
    const dialog = await findByRole('dialog', { name: 'Restore Version 1?' });
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Restore Version 1' }));

    const failure = within(dialog);
    await failure.findByText(/The model is gone/);
    expect(failure.getByRole('alert').textContent).toContain('The model is gone.');
  });

  test('names a first version and a later save that changed nothing apart', async () => {
    landAt('/agents/researcher/settings');
    serve(
      {
        'bureau.agents.versions.list': () => ({
          versions: [version(2, 'identity-2', []), version(1, 'identity-1', ALL_KEYS)],
        }),
      },
      withSettings(),
    );
    const { findByText, queryByText } = mount();

    await findByText('Saved with no change');
    await findByText('Created');
    expect(queryByText(/: changed/)).toBeNull();
  });

  test('says the agent changed and refetches the versions when a restore is stale', async () => {
    landAt('/agents/researcher/settings');
    let listed = 0;
    serve(
      {
        'bureau.agents.versions.list': () => {
          listed += 1;
          return { versions: [version(2, 'identity-2', []), version(1, 'identity-1', ALL_KEYS)] };
        },
        'bureau.agents.versions.restore': () => {
          throw new StubFault('StaleRevision', 409, 'stale', { currentRevision: 'hash-9' });
        },
      },
      withSettings(),
    );
    const { findByRole, findByText } = mount();

    await fireEvent.click(await findByRole('button', { name: 'Restore Version 1' }));
    const dialog = await findByRole('dialog', { name: 'Restore Version 1?' });
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Restore Version 1' }));

    await findByText(/changed after the page loaded/);
    await waitFor(() => expect(listed).toBeGreaterThan(1));
  });

  test('deletes the agent over the hash of the file as read, once its identifier is typed, and returns to the list', async () => {
    landAt('/agents/researcher/settings');
    const served = serve(
      {
        'bureau.agents.versions.list': () => ({ versions: [] }),
        'bureau.agents.references': () => ({
          agentName: 'researcher',
          schedules: [],
          workflows: [],
          hooks: [],
        }),
        'bureau.agents.definitions.delete': () => ({ id: 'researcher', hash: 'hash-1' }),
      },
      withSettings(),
    );
    const { findByRole, findByLabelText } = mount();

    const remove = await findByRole('button', { name: 'Delete agent' });
    expect(remove.hasAttribute('data-changes')).toBe(true);
    await fireEvent.click(remove);
    const dialog = await findByRole('dialog', { name: 'Delete Researcher?' });
    const confirm = within(dialog).getByRole('button', { name: 'Delete agent' });
    expect(confirm.hasAttribute('disabled')).toBe(true);
    await fireEvent.input(await findByLabelText('Type researcher to confirm'), {
      target: { value: 'researcher' },
    });
    await fireEvent.click(confirm);

    await waitFor(() => expect(router.pathname).toBe('/agents'));
    expect(
      served.calls.find((call) => call.method === 'bureau.agents.definitions.delete')?.params,
    ).toEqual({ id: 'researcher', expectedHash: 'hash-1' });
  });
});
