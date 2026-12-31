import { quietFor } from '@lostgradient/testing/wait-until';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { breadcrumbTrail } from '~/src/application/breadcrumbs.svelte.ts';
import { ConnectionMonitor } from '~/src/application/connection.svelte.ts';
import { AGENT_EDITOR_COPY, AGENTS_COPY } from '~/src/application/copy/agents.ts';
import {
  STUB_REMOTE_AGENT_DIRECTORY,
  StubFault,
  stubHostPaths,
  stubRemoteHostPaths,
} from '~/src/lib/bureau-stub.test-support.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import { createQueryClient, queryKeys } from '~/src/lib/query.ts';
import { AGENT, bureau, CONTEXT, landAt } from '~/src/lib/route-component.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import AgentDetail from './agent-detail.svelte';
import AgentList from './agent-list.svelte';

let restore: (() => void) | undefined;
afterEach(() => {
  cleanup();
  restore?.();
  restore = undefined;
});

const mount = (page: unknown, connection?: ConnectionMonitor) =>
  render(QueryPage, { props: { page, connection } } as never);

const FILE_AGENT = {
  ...AGENT,
  name: 'researcher',
  displayName: 'Researcher',
  kind: 'file',
  description: 'Finds sources.',
};
// A code agent whose listing names its tools; `INTERNAL` and `AGENT` name none, so they do not say.
const ASSISTANT = { ...AGENT, tools: ['search-web', 'send-mail'] };
const INTERNAL = {
  ...AGENT,
  name: 'internal',
  displayName: 'internal',
  description: null,
  a2a: true,
};

describe('the list of agents', () => {
  const chat = (id: string, agentName: string, updatedAt: string) => ({
    ...CONTEXT,
    id,
    agentName,
    updatedAt,
    origin: 'chat' as 'chat' | 'goal' | 'schedule',
  });
  // The clock of today, "Yesterday" or a day: the words a row says when an agent was last used.
  const WHEN = /^(\d{1,2}:\d{2}\u00a0[AP]M|Yesterday|[A-Z][a-z]{2} \d{1,2})$/;

  /** A model agent (its listing names a media profile) and the one provider the host reports. */
  function serveWithProvider(provider: { hasKey: boolean; connected: boolean }) {
    const answered = { providers: false };
    const served = bureau(
      {
        'bureau.agents.list': () => ({
          agents: [{ ...FILE_AGENT, media: { modalities: {}, mimeFamilies: [], mediaLimits: [] } }],
        }),
        'bureau.contexts.list': () => ({ contexts: [], nextOffset: null }),
      },
      (url) => {
        if (!url.endsWith('/host/providers')) return undefined;
        answered.providers = true;
        return Response.json({
          configurationRevision: null,
          providers: [{ name: 'ollama', configured: provider.hasKey, ...provider }],
          catalog: [],
          models: [],
        });
      },
    );
    restore = served.restore;
    landAt('/agents');
    return { ...mount(AgentList), answered };
  }

  test('turns New chat off for a model agent while no provider is connected', async () => {
    const { findByTestId } = serveWithProvider({ hasKey: false, connected: false });

    const newChat = await findByTestId('agent-new-chat');
    await waitFor(() => expect(newChat.getAttribute('aria-disabled')).toBe('true'));
    expect(newChat.getAttribute('title')).toBeNull();
    expect(newChat.closest('.cinder-tooltip-wrapper')).not.toBeNull();
    expect(newChat.getAttribute('aria-describedby')).toContain('researcher-new-chat-reason');

    newChat.focus();
    await waitFor(() =>
      expect(document.querySelector('[role="tooltip"][data-cinder-visible]')?.textContent).toBe(
        'Connect a provider to start a chat',
      ),
    );
  });

  test('keeps New chat on for a model agent while the only provider is keyless (COR-2414)', async () => {
    const { findByTestId, answered } = serveWithProvider({ hasKey: false, connected: true });

    await waitFor(() => expect(answered.providers).toBe(true));
    // The answer is read in a later turn; a reader that said no provider would have blocked by now.
    await quietFor(100);
    const newChat = await findByTestId('agent-new-chat');
    expect(newChat.getAttribute('aria-disabled')).toBeNull();
  });

  test('uses Cinder tooltips for the ordered file-agent actions', async () => {
    const { container, findByTestId, answered } = serveWithProvider({
      hasKey: false,
      connected: true,
    });

    await waitFor(() => expect(answered.providers).toBe(true));
    const memory = await findByTestId('agent-memory');
    const chat = await findByTestId('agent-new-chat');
    const edit = await findByTestId('agent-edit');
    const actions = container.querySelector('[data-agent="researcher"] .ib-agent-row__actions');

    expect(
      [...(actions?.querySelectorAll<HTMLElement>('[data-testid]') ?? [])].map(
        (action) => action.dataset['testid'],
      ),
    ).toEqual(['agent-memory', 'agent-new-chat', 'agent-edit']);
    for (const [action, label] of [
      [memory, 'Memory of Researcher'],
      [chat, 'New chat with Researcher'],
      [edit, 'Edit Researcher'],
    ] as const) {
      expect(action.getAttribute('aria-label')).toBe(label);
      expect(action.getAttribute('title')).toBeNull();
      expect(action.closest('.cinder-tooltip-wrapper')).not.toBeNull();
    }

    memory.focus();
    await waitFor(() =>
      expect(document.querySelector('[role="tooltip"][data-cinder-visible]')?.textContent).toBe(
        'Memory of Researcher',
      ),
    );
  });

  test('holds New agent, Memory, New chat, and Enable and restart while offline without blocking reads', async () => {
    const connection = new ConnectionMonitor({
      probe: async () => 1,
      probeDelayMs: () => 60_000,
    });
    const served = bureau({
      'bureau.agents.list': () => ({ agents: [FILE_AGENT] }),
      'bureau.contexts.list': () => ({ contexts: [], nextOffset: null }),
      'bureau.agents.definitions.list': () => ({
        agents: [
          {
            id: 'held-agent',
            source: 'code',
            name: 'held-agent',
            description: null,
            state: 'unavailable',
            unavailable: { code: 'plugin-disabled', message: 'Plugin Sample is disabled' },
            a2a: false,
            hash: null,
            problem: null,
          },
        ],
        nextOffset: null,
      }),
    });
    restore = served.restore;
    landAt('/agents');
    const { findByRole, findByTestId } = mount(AgentList, connection);

    const newAgent = await findByRole('link', { name: AGENT_EDITOR_COPY.newAction });
    const memory = await findByTestId('agent-memory');
    const newChat = await findByTestId('agent-new-chat');
    const edit = await findByTestId('agent-edit');
    const enable = await findByTestId('agents-enable');
    expect(edit.getAttribute('href')).toBe('/agents/researcher/edit');
    expect(newAgent.getAttribute('aria-disabled')).toBeNull();

    connection.setBrowserOffline(true);

    for (const action of [newAgent, memory, newChat, enable]) {
      await waitFor(() => expect(action.getAttribute('aria-disabled')).toBe('true'));
      expect(action.getAttribute('aria-describedby')).toBeTruthy();
    }
    expect(edit.getAttribute('aria-disabled')).toBeNull();
    expect(edit.getAttribute('href')).toBe('/agents/researcher/edit');

    connection.reportReachable();

    await waitFor(() => expect(newAgent.getAttribute('aria-disabled')).toBeNull());
    for (const action of [memory, newChat, enable]) {
      expect(action.getAttribute('aria-disabled')).toBeNull();
    }
    connection.dispose();
  });

  test('shows each agent as a status-first row: its name, identifier and last use, its chats, what waits on the person, and a fixed slot of icon buttons', async () => {
    const recently = new Date(Date.now() - 3 * 60_000).toISOString();
    const served = bureau({
      'bureau.agents.list': () => ({ agents: [ASSISTANT, FILE_AGENT, INTERNAL] }),
      // The Bureau filters by origin before it pages, so a goal's or a schedule's session is in
      // the count only when the request asks for them.
      'bureau.contexts.list': (params) => ({
        contexts: [
          chat('session-1', 'assistant', '2026-10-19T09:00:00.000Z'),
          { ...chat('session-2', 'assistant', recently), activity: 'awaiting-input' as const },
          chat('session-3', 'researcher', '2026-10-18T09:00:00.000Z'),
          { ...chat('goal-session', 'assistant', recently), origin: 'goal' as const },
          { ...chat('fire-session', 'researcher', recently), origin: 'schedule' as const },
        ].filter(
          (context) => params['origin'] === undefined || context.origin === params['origin'],
        ),
        nextOffset: null,
      }),
    });
    restore = served.restore;
    landAt('/agents');

    const { container, findByRole } = mount(AgentList);

    await findByRole('link', { name: /^Assistant/ });
    const rows = (name: string) => container.querySelector(`[data-agent="${name}"]`);
    const part = (name: string, testId: string) =>
      rows(name)?.querySelector(`[data-testid="${testId}"]`);
    await waitFor(() => expect(part('assistant', 'agent-chat-count')?.textContent).toBe('2 chats'));

    // Where an agent is defined is not worded, no tool count is drawn, and no avatar leads a row.
    expect(container.textContent).not.toContain('Defined in');
    expect(rows('researcher')?.textContent).not.toContain('tools');
    expect(rows('researcher')?.textContent).not.toContain('anthropic/sonnet');
    expect(container.querySelector('[class*="avatar"]')).toBeNull();

    // Line one: the human name, which says its own identifier, and when the agent was last used. One
    // never used says so in the date's place, so no count stands alone under an empty line.
    expect(rows('assistant')?.querySelector('.ib-agent-name')?.textContent).toBe('Assistant');
    expect(part('assistant', 'agent-identifier')).toBeNull();
    expect(rows('internal')?.querySelector('.ib-agent-name')?.textContent).toBe('Internal');
    expect(part('internal', 'agent-identifier')).toBeNull();
    expect(part('assistant', 'agent-last-chat')?.textContent).toMatch(WHEN);
    expect(part('researcher', 'agent-last-chat')?.textContent).toMatch(WHEN);
    expect(part('internal', 'agent-last-chat')).toBeNull();
    expect(container.textContent).not.toContain('No activity yet');

    // Line two: the description, then the count.
    expect(part('assistant', 'agent-description')?.textContent).toBe('Answers every message.');
    expect(part('researcher', 'agent-chat-count')?.textContent).toBe('1 chat');
    expect(part('internal', 'agent-chat-count')?.textContent).toBe('No chats yet');
    const inTimePlace = (agent: string) =>
      part(agent, 'agent-chat-count')?.closest('.cinder-stacked-list-item__time') != null;
    expect(inTimePlace('internal')).toBe(true);
    expect(inTimePlace('researcher')).toBe(false);

    // An agent with a chat that waits on the person says so in the status column, in words.
    expect(part('assistant', 'agent-needs-you')?.textContent).toContain('Waiting on you');
    expect(part('researcher', 'agent-needs-you')).toBeNull();
    expect(part('internal', 'agent-needs-you')).toBeNull();

    // The row is one link to the agent's page, and a modified click is left to the browser.
    const link = rows('assistant')?.querySelector<HTMLAnchorElement>('a[href="/agents/assistant"]');
    expect(link).not.toBeNull();
    link?.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }),
    );
    expect(router.pathname).toBe('/agents');
    link?.click();
    expect(router.pathname).toBe('/agents/assistant');

    // Only the chats a person started are counted, asked of the Bureau so it filters before paging.
    const listed = served.calls.filter((call) => call.method === 'bureau.contexts.list');
    expect(listed.length).toBeGreaterThan(0);
    for (const call of listed) expect(call.params).toMatchObject({ origin: 'chat' });

    // Every agent offers Memory and New chat, each named for the agent; Edit is for a file agent
    // only, and the slot keeps its place where there is none.
    for (const name of ['assistant', 'researcher', 'internal']) {
      expect(rows(name)?.querySelector(`a[href="/agents/${name}/memory"]`)).not.toBeNull();
      expect(rows(name)?.querySelector(`a[href="/chats/new?agent=${name}"]`)).not.toBeNull();
    }
    expect(rows('assistant')?.querySelector('[aria-label="Memory of Assistant"]')).not.toBeNull();
    expect(
      rows('assistant')?.querySelector('[aria-label="New chat with Assistant"]'),
    ).not.toBeNull();
    expect(rows('researcher')?.querySelector('a[href="/agents/researcher/edit"]')).not.toBeNull();
    expect(rows('researcher')?.querySelector('[aria-label="Edit Researcher"]')).not.toBeNull();
    expect(rows('assistant')?.querySelector('a[href="/agents/assistant/edit"]')).toBeNull();
    expect(rows('assistant')?.querySelector('.ib-agent-row__no-edit')).not.toBeNull();
  });

  test('says nothing of chat counts or times when the Bureau cannot list the chats, rather than that there are none', async () => {
    restore = bureau({
      'bureau.agents.list': () => ({ agents: [AGENT] }),
      'bureau.contexts.list': () => {
        throw new StubFault('Unavailable', 503, 'The Bureau is down.');
      },
    }).restore;
    landAt('/agents');

    const client = createQueryClient();
    const { container, findByRole } = render(QueryPage, {
      props: { page: AgentList, client },
    } as never);

    await findByRole('link', { name: /^Assistant/ });
    // The read has failed before anything is asserted about what it left out.
    await waitFor(() =>
      expect(client.getQueryState(queryKeys.contexts.usage())?.status).toBe('error'),
    );
    expect(container.querySelectorAll('[data-testid="agent-chat-count"]')).toHaveLength(0);
    expect(container.querySelectorAll('[data-testid="agent-last-chat"]')).toHaveLength(0);
    expect(container.textContent).not.toContain('No chats yet');
    expect(container.textContent).not.toContain('No activity yet');
  });

  test('lists the agents that can run in one card, most recently used first and never used last, under the words that say so', async () => {
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    restore = bureau({
      'bureau.agents.list': () => ({ agents: [INTERNAL, ASSISTANT, FILE_AGENT] }),
      'bureau.contexts.list': () => ({
        contexts: [
          chat('session-1', 'assistant', minutesAgo(60)),
          chat('session-2', 'researcher', minutesAgo(1)),
        ],
        nextOffset: null,
      }),
    }).restore;
    landAt('/agents');
    const { container, findByRole, findByText } = mount(AgentList);

    await findByRole('heading', { level: 2, name: 'Available 3' });
    await findByText('Sorted by last activity');
    const card = container.querySelector('[data-testid="agents-available"]');
    await waitFor(() =>
      expect(
        [...(card?.querySelectorAll('[data-agent]') ?? [])].map((row) =>
          row.getAttribute('data-agent'),
        ),
      ).toEqual(['researcher', 'assistant', 'internal']),
    );
    // Nothing is held back, so there is no second card.
    expect(container.querySelector('[data-testid="agents-unavailable"]')).toBeNull();
  });

  test('puts the identifier beside a name only when it says something the name does not, and keeps no slot for Edit where nothing can be edited', async () => {
    const renamed = { ...INTERNAL, name: 'refund-desk', displayName: 'Orders helper' };
    restore = bureau({
      'bureau.agents.list': () => ({ agents: [AGENT, INTERNAL, renamed] }),
      'bureau.contexts.list': () => ({ contexts: [], nextOffset: null }),
    }).restore;
    landAt('/agents');

    const { container, findByRole } = mount(AgentList);

    await findByRole('link', { name: /^Assistant/ });
    const identifiers = [...container.querySelectorAll('.ib-agent-id')];
    expect(identifiers.map((element) => element.textContent)).toEqual(['refund-desk']);
    expect(container.querySelector('.ib-agent-row__no-edit')).toBeNull();
    expect(container.querySelector('[data-edit-slot]')).toBeNull();
  });

  test('counts the agents in segments, narrows them by a search, and offers Clear filters when none matches', async () => {
    restore = bureau({
      'bureau.agents.list': () => ({ agents: [AGENT, INTERNAL] }),
      'bureau.contexts.list': () => ({ contexts: [], nextOffset: null }),
    }).restore;
    landAt('/agents');
    const { container, findByRole, findByLabelText } = mount(AgentList);

    await findByRole('link', { name: /^Assistant/ });
    await findByRole('radio', { name: /^All\s*,\s*2$/ });
    await findByRole('radio', { name: /^Available\s*,\s*2$/ });

    const search = await findByLabelText('Search agents');
    await fireEvent.input(search, { target: { value: 'intern' } });
    await waitFor(() =>
      expect(container.querySelector('[data-agent="assistant"]') === null).toBe(true),
    );
    expect(container.querySelector('[data-agent="internal"]')).not.toBeNull();
    await findByRole('radio', { name: /^All\s*,\s*1$/ });

    // Emptying the search takes it out again.
    await fireEvent.input(search, { target: { value: '' } });
    await waitFor(() => expect(container.querySelector('[data-agent="assistant"]')).not.toBeNull());
    await fireEvent.input(search, { target: { value: 'intern' } });
    await waitFor(() =>
      expect(container.querySelector('[data-agent="assistant"]') === null).toBe(true),
    );

    await fireEvent.input(search, { target: { value: 'nothing like this' } });
    await findByRole('heading', { level: 2, name: 'No agent matches this search' });
    expect(container.querySelector('[data-cinder-kind="filtered"]')).not.toBeNull();
    // The header keeps its "+", and Clear filters is the state's only action.
    expect(container.querySelector('a[href="/agents/new"]')).not.toBeNull();
    const clear = container.querySelector<HTMLButtonElement>(
      '[data-cinder-kind="filtered"] button',
    );
    if (clear === null) throw new Error('The empty state did not offer Clear filters.');
    await fireEvent.click(clear);
    await waitFor(() => expect(container.querySelector('[data-agent="assistant"]')).not.toBeNull());
  });

  test('says there are no agents, with the header’s New agent as the one primary button and the state’s Add a plugin, when the Bureau lists none', async () => {
    restore = bureau({
      'bureau.agents.list': () => ({ agents: [] }),
      'bureau.contexts.list': () => ({ contexts: [], nextOffset: null }),
    }).restore;
    landAt('/agents');
    const { container, findByRole } = mount(AgentList);

    await findByRole('heading', { level: 2, name: 'No agents yet' });
    expect(container.querySelector('[data-cinder-kind="first-use"]')).not.toBeNull();
    // The state repeats no New agent (owner, 2026-12-15, replacing the owner report of 2026-11-19).
    expect(
      container.querySelector('[data-cinder-kind="first-use"] a[href="/agents/new"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-cinder-kind="first-use"] a[href="/settings/plugins"]')
        ?.textContent,
    ).toContain('Add a plugin');
    // The header keeps its subtitle and its labelled New agent.
    expect(container.textContent).toContain('Agents run your chats, goals and schedules.');
    expect(container.querySelector('.cinder-page-header__create')?.textContent?.trim()).toBe(
      'New agent',
    );
  });

  test('offers a compact line for the first agent of your own when only the host’s agents exist', async () => {
    restore = bureau({
      'bureau.agents.list': () => ({ agents: [AGENT, INTERNAL] }),
      'bureau.contexts.list': () => ({ contexts: [], nextOffset: null }),
    }).restore;
    landAt('/agents');
    const { container, findByText } = mount(AgentList);

    await findByText('No agents of your own yet');
    const compact = container.querySelector('[data-testid="agents-none-of-yours"]');
    expect(compact?.textContent).toContain(
      'Built-in agents are ready; add your own for work they don’t cover.',
    );
    expect(compact?.querySelector('a[href="/agents/new"]')).not.toBeNull();
    // The disc carries a plus, the verb of its action, not the Agents glyph (row 12c).
    expect(compact?.querySelector('svg.lucide-plus')).not.toBeNull();
    expect(compact?.querySelector('svg.lucide-bot')).toBeNull();
  });

  test('says nothing of your own agents once one exists', async () => {
    restore = bureau({
      'bureau.agents.list': () => ({ agents: [AGENT, FILE_AGENT] }),
      'bureau.contexts.list': () => ({ contexts: [], nextOffset: null }),
    }).restore;
    landAt('/agents');
    const { container, findByRole } = mount(AgentList);

    await findByRole('link', { name: /^Researcher/ });
    expect(container.querySelector('[data-testid="agents-none-of-yours"]')).toBeNull();
  });

  test('opens an agent’s page and a new chat with it, and leaves a modified click to the browser', async () => {
    const served = bureau({ 'bureau.agents.list': () => ({ agents: [AGENT] }) });
    restore = served.restore;
    landAt('/agents');
    const { findByRole } = mount(AgentList);

    const name = await findByRole('link', { name: /^Assistant/ });
    name.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }));
    expect(router.pathname).toBe('/agents');
    name.click();
    expect(router.pathname).toBe('/agents/assistant');

    landAt('/agents');
    const action = await findByRole('link', { name: 'New chat with Assistant' });
    action.click();
    expect(router.current.search.get('agent')).toBe('assistant');
    expect(router.pathname).toBe('/chats/new');
  });

  test('opens an agent file’s editor, its memory, and the new agent form', async () => {
    const file = { ...AGENT, name: 'researcher', displayName: 'Researcher', kind: 'file' } as const;
    restore = bureau({ 'bureau.agents.list': () => ({ agents: [file] }) }).restore;
    landAt('/agents');
    const { findByRole } = mount(AgentList);

    const editLink = await findByRole('link', { name: 'Edit Researcher' });
    editLink.click();
    expect(router.pathname).toBe('/agents/researcher/edit');

    landAt('/agents');
    const memoryLink = await findByRole('link', { name: 'Memory of Researcher' });
    memoryLink.click();
    expect(router.pathname).toBe('/agents/researcher/memory');

    landAt('/agents');
    const newLink = await findByRole('link', { name: 'New agent' });
    newLink.click();
    expect(router.pathname).toBe('/agents/new');
  });
});

const INVALID_LISTING = {
  id: 'broken',
  source: 'file',
  state: 'invalid',
  name: 'broken',
  description: null,
  a2a: false,
  hash: 'hash-bad',
  problem: { code: 'unknown-model', message: 'The model is not in the catalog.', issues: null },
};

const READY_LISTING = {
  ...INVALID_LISTING,
  id: 'researcher',
  name: 'Researcher',
  state: 'ready',
  problem: null,
};

const hostPaths = (url: string) =>
  url.endsWith('/host/paths')
    ? Response.json(
        stubHostPaths('/home/tester/.interborough/agents', '/home/tester/.interborough/workflows'),
      )
    : undefined;

describe('the list of agents, and the agent editor', () => {
  test('offers New agent, which opens the form for a new agent', async () => {
    restore = bureau({ 'bureau.agents.list': () => ({ agents: [FILE_AGENT] }) }).restore;
    landAt('/agents');
    const { findByRole } = mount(AgentList);

    const action = await findByRole('link', { name: AGENT_EDITOR_COPY.newAction });
    expect(action.getAttribute('href')).toBe('/agents/new');
    action.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }),
    );
    expect(router.pathname).toBe('/agents');
    action.click();
    expect(router.pathname).toBe('/agents/new');
  });

  test('lists the agents this host never runs apart, with the host’s reason once (COR-3660)', async () => {
    const reason = 'Never on this host.';
    const remedy = 'Remove the tool.';
    const agents = {
      'codex-direct': { description: 'Works in the notes.', issues: null },
      'codex-delegate': {
        description: 'Hands work on.',
        issues: [{ path: 'tools', message: remedy }],
      },
      'codex-plain': { description: null, issues: null },
    };
    const says = {
      'codex-direct': 'Agent codex-direct Works in the notes.',
      'codex-delegate': `Agent codex-delegate Hands work on. ${remedy}`,
      'codex-plain': 'Agent codex-plain',
    };
    restore = bureau(
      {
        'bureau.agents.list': () => ({ agents: [AGENT] }),
        'bureau.agents.definitions.list': () => ({
          agents: Object.entries(agents).map(([id, { description, issues }]) => ({
            ...INVALID_LISTING,
            id,
            name: `Agent ${id}`,
            description,
            problem: { code: 'unavailable-on-host', message: reason, issues },
          })),
          nextOffset: null,
        }),
      },
      hostPaths,
    ).restore;
    landAt('/agents');
    const { container, findByText, queryByText } = mount(AgentList);

    await findByText(AGENTS_COPY.unavailableHereLabel);
    expect(container.textContent?.split(reason)).toHaveLength(2);
    for (const [id, text] of Object.entries(says)) {
      const row = container.querySelector(`[data-agent="${id}"]`);
      expect(row?.textContent?.replaceAll(/\s+/g, ' ').trim()).toBe(text);
      expect(row?.querySelector('a')?.getAttribute('href')).toBe(`/agents/${id}/edit`);
    }
    expect(queryByText(AGENTS_COPY.invalidListLabel)).toBeNull();
    expect(queryByText(AGENT_EDITOR_COPY.invalidBadge)).toBeNull();
  });

  test('lists an agent whose payer Codex does not use as one that needs setup, not as a broken file (COR-3265)', async () => {
    const message = 'This agent is set to use your ChatGPT plan, but Codex isn’t using it now.';
    const agents = [
      { id: 'notes', issues: [{ path: 'codex.billing', message }] },
      // Nor is anything wrong with the file of one that waits for something else (COR-3670).
      { id: 'tools', issues: [{ path: 'tools', message: 'Its plugin is disabled.' }] },
    ];
    restore = bureau(
      {
        'bureau.agents.list': () => ({ agents: [AGENT] }),
        'bureau.agents.definitions.list': () => ({
          agents: agents.map(({ id, issues }) => ({
            ...INVALID_LISTING,
            id,
            name: `Agent ${id}`,
            problem: { code: 'needs-setup', message, issues },
          })),
          nextOffset: null,
        }),
      },
      hostPaths,
    ).restore;
    landAt('/agents');
    const { container, findByText, getByRole } = mount(AgentList);

    await findByText('Agents that need setup');
    const row = container.querySelector('[data-agent="notes"]');
    expect(row?.querySelector('.cinder-badge')?.textContent?.trim()).toBe('Codex needs setup');
    expect(row?.textContent).toContain(message);
    expect(row?.textContent).not.toMatch(/invalid|fix|reload|needs-setup|codex\.billing/i);
    expect(row?.querySelector('a')?.getAttribute('href')).toBe('/agents/notes');
    expect(container.querySelector('[data-agent="tools"] .cinder-badge')?.textContent?.trim()).toBe(
      AGENTS_COPY.needsSetupBadge,
    );

    await fireEvent.input(getByRole('searchbox'), { target: { value: 'agent notes' } });
    await waitFor(() =>
      expect(container.querySelector('[data-agent="tools"]') === null).toBe(true),
    );
    expect(container.querySelector('[data-agent="notes"]')).not.toBeNull();
  });

  test('shows an invalid agent file with its error and its path, and a way to its editor', async () => {
    const served = bureau(
      {
        'bureau.agents.list': () => ({ agents: [AGENT, FILE_AGENT] }),
        'bureau.agents.definitions.list': () => ({
          agents: [{ ...READY_LISTING }, INVALID_LISTING],
          nextOffset: null,
        }),
      },
      hostPaths,
    );
    restore = served.restore;
    landAt('/agents');
    const { container, findByText, getByRole, getByLabelText } = mount(AgentList);

    await findByText(AGENT_EDITOR_COPY.invalidBadge);
    const row = container.querySelector('[data-agent="broken"]');
    expect(row?.getAttribute('data-state')).toBe('invalid');
    expect(row?.querySelector('a.cinder-stacked-list-item__title-link')?.getAttribute('href')).toBe(
      '/agents/broken/edit',
    );
    expect(row?.textContent).toContain('unknown-model');
    // The row says what to do, not the raw error, and never a path: the agent's name links to its
    // editor, which names the file (owner, 2026-11-19, 2026-12-02).
    expect(row?.textContent).toContain(AGENT_EDITOR_COPY.invalid.description);
    expect(row?.textContent).not.toContain('The model is not in the catalog.');
    expect(row?.querySelector('[data-testid="agent-file-path"]')).toBeNull();
    expect(row?.textContent).not.toContain('agents/broken.md');
    expect(row?.textContent).not.toContain('/home/tester');
    // A file that loaded is listed once, by `bureau.agents.list`, and never as invalid.
    expect(container.querySelectorAll('[data-agent="researcher"]')).toHaveLength(1);
    expect(container.querySelector('[data-agent="researcher"]')?.getAttribute('data-state')).toBe(
      'available',
    );
    // The search narrows the files with a problem as it narrows the agents.
    const search = getByLabelText('Search agents');
    await fireEvent.input(search, { target: { value: 'brok' } });
    await waitFor(() =>
      expect(container.querySelector('[data-agent="researcher"]') === null).toBe(true),
    );
    expect(container.querySelector('[data-agent="broken"]')).not.toBeNull();
    await fireEvent.input(search, { target: { value: '' } });
    await waitFor(() =>
      expect(container.querySelector('[data-agent="researcher"]')).not.toBeNull(),
    );
    getByRole('link', { name: 'broken' }).click();
    expect(router.pathname).toBe('/agents/broken/edit');
  });

  test('shows no path for an invalid agent on a remote host either', async () => {
    const served = bureau(
      {
        'bureau.agents.list': () => ({ agents: [AGENT, FILE_AGENT] }),
        'bureau.agents.definitions.list': () => ({
          agents: [{ ...READY_LISTING }, INVALID_LISTING],
          nextOffset: null,
        }),
      },
      (url) => (url.endsWith('/host/paths') ? Response.json(stubRemoteHostPaths()) : undefined),
    );
    restore = served.restore;
    landAt('/agents');
    const { container, findByText } = mount(AgentList);

    await findByText(AGENT_EDITOR_COPY.invalidBadge);
    expect(
      container.querySelector('[data-agent="broken"] [data-testid="agent-file-path"]'),
    ).toBeNull();
    expect(container.textContent).not.toContain('agents/broken.md');
    expect(container.textContent).not.toContain(STUB_REMOTE_AGENT_DIRECTORY);
    expect(container.textContent).not.toContain(AGENT_EDITOR_COPY.remote.fileLabel);
  });

  test('follows the definitions list to its last page', async () => {
    const pages: Record<string, unknown> = {
      0: { agents: [INVALID_LISTING], nextOffset: 1 },
      1: {
        agents: [{ ...INVALID_LISTING, id: 'broken-two', name: 'broken-two' }],
        nextOffset: null,
      },
    };
    const served = bureau({
      'bureau.agents.list': () => ({ agents: [AGENT] }),
      'bureau.agents.definitions.list': (params) => pages[String(params['offset'])],
    });
    restore = served.restore;
    landAt('/agents');
    const { container, findByText } = mount(AgentList);

    await findByText('broken-two');
    expect(
      container.querySelector('[data-agent="broken-two"] [data-testid="agent-file-path"]'),
    ).toBeNull();
    expect(
      served.calls
        .filter((call) => call.method === 'bureau.agents.definitions.list')
        .map((call) => call.params['offset']),
    ).toEqual([0, 1]);
  });
});

describe('one agent’s page', () => {
  function serve(
    agent: Record<string, unknown>,
    definition: Record<string, unknown> | null = null,
    contexts: (params: Record<string, unknown>) => unknown = () => ({
      contexts: [{ ...CONTEXT, agentName: agent['name'] }],
      nextOffset: null,
    }),
  ) {
    const served = bureau({
      'bureau.agents.list': () => ({ agents: [agent] }),
      // The shape the Bureau answers, which the agent editor's client parses in full.
      'bureau.agents.definitions.get': () => ({
        id: agent['name'],
        source: agent['kind'],
        state: 'ready',
        name: agent['displayName'],
        description: null,
        a2a: true,
        hash: definition === null ? null : 'hash-1',
        problem: null,
        definition:
          definition === null
            ? null
            : { name: agent['displayName'], description: null, a2a: true, ...definition },
      }),
      'bureau.contexts.list': contexts,
      'bureau.memory.list': memoryList,
    });
    restore = served.restore;
    return served;
  }

  const MEMORY = {
    id: 'memory-1',
    content: 'Likes aisle seats.',
    memoryClass: 'episodic',
    kind: 'fact',
    source: 'chat',
    writer: 'agent',
    trust: 'observed',
    createdAt: '2026-10-19T08:00:00.000Z',
    sessionId: null,
  };
  let memoryList: (params: Record<string, unknown>) => unknown = () => ({
    memories: [MEMORY],
    nextOffset: null,
  });
  beforeEach(() => {
    memoryList = () => ({ memories: [MEMORY], nextOffset: null });
  });

  test.each([
    { displayName: 'tool-runner', label: 'Tool runner', identifier: undefined },
    { displayName: undefined, label: 'Tool runner', identifier: undefined },
    // Its identifier stands beside a name that does not say it, and never in the heading.
    { displayName: 'Order tools', label: 'Order tools', identifier: 'tool-runner' },
  ])(
    'names a built-in agent with catalog display name $displayName',
    async ({ displayName, label, identifier }) => {
      serve({ ...AGENT, name: 'tool-runner', displayName });
      const path = '/agents/tool-runner';
      landAt(path);
      const { findByTestId } = mount(AgentDetail);

      const header = await findByTestId('agent-header');
      expect(header.querySelector('h1')?.textContent?.trim()).toBe(label);
      expect(header.querySelector('[data-testid="agent-identifier"]')?.textContent).toBe(
        identifier,
      );
      expect(breadcrumbTrail(path)).toEqual([{ label: 'Agents', href: '/agents' }, { label }]);
    },
  );

  test('does not repeat a chat that the next page gives again, and stays', async () => {
    const chat = (index: number) => ({
      ...CONTEXT,
      id: `session-${index}`,
      title: `Chat ${index}`,
      agentName: 'researcher',
    });
    // A chat began after the first page was read, so offset 1 starts with the row page 0 ended on.
    serve(FILE_AGENT, null, (params) =>
      params['offset'] === 0
        ? { contexts: [chat(0), chat(1)], nextOffset: 2 }
        : { contexts: [chat(1), chat(2)], nextOffset: null },
    );
    landAt('/agents/researcher');
    const { container, findByRole, findByText } = mount(AgentDetail);
    await findByText('Chat 1');

    const more = await findByRole('button', { name: 'Load more' });
    more.click();

    await findByText('Chat 2');
    expect(container.textContent).not.toContain('Something went wrong');
    expect(container.textContent?.match(/Chat 1/g)).toHaveLength(1);
  });

  test('shows a file agent’s chats with the name once and no facts or file version in the header', async () => {
    const served = serve(FILE_AGENT, {
      model: 'anthropic/sonnet',
      tools: ['lookup-order'],
      card: [{ id: 'cite', name: 'Cite', description: 'Cites sources', tags: [] }],
      instructions: 'Be careful.',
    });
    landAt('/agents/researcher');

    const { container, findByText } = mount(AgentDetail);

    await findByText('Plan the week');
    expect(container.querySelector('[data-testid="agent-facts"]')).toBeNull();
    expect(container.textContent).not.toContain('lookup-order');
    expect(container.textContent).not.toContain('Cite');
    // The header names no file version: the versions live in the Settings tab.
    expect(container.querySelector('[data-testid="agent-file-version"]')).toBeNull();
    expect(container.textContent).not.toContain('File version');
    expect(container.textContent).not.toContain('Revision');
    expect(container.querySelector('h1')?.textContent?.trim()).toBe('Researcher');
    expect(
      // The counts read chats in no order; only the Chats tab's own page asks for one.
      served.calls.find(
        (call) => call.method === 'bureau.contexts.list' && call.params['sortBy'] !== undefined,
      )?.params,
    ).toMatchObject({ agentName: 'researcher', sortBy: 'updatedAt', sortOrder: 'desc' });
  });

  test('keeps the header usable when catalog facts contain repeated names', async () => {
    const twin = (id: string) => ({ id, name: 'Cite', description: 'Cites sources', tags: [] });
    serve(FILE_AGENT, {
      model: 'anthropic/sonnet',
      tools: ['lookup-order', 'lookup-order'],
      card: [twin('cite-a'), twin('cite-b')],
      instructions: '',
    });
    landAt('/agents/researcher');
    const { container, findByRole } = mount(AgentDetail);

    await findByRole('heading', { name: 'Researcher' });
    expect(container.querySelector('[data-testid="agent-facts"]')).toBeNull();
    expect(container.textContent).not.toContain('Something went wrong');
  });

  test('claims nothing about the tools of an agent whose listing is silent', async () => {
    serve(AGENT);
    landAt('/agents/assistant');

    const { container, findByText } = mount(AgentDetail);

    await findByText('Answers every message.');
    expect(container.textContent).not.toContain('tools');
    expect(container.textContent).not.toContain('Tools');
  });

  test('reads no definition for an agent defined in code, shows no model for it, with no version, and offers New chat', async () => {
    const served = serve(ASSISTANT);
    landAt('/agents/assistant');

    const { container, findByRole } = mount(AgentDetail);

    const action = await findByRole('link', { name: 'New chat' });
    const shown = container.textContent ?? '';
    for (const present of ['Assistant', 'Answers every message.']) {
      expect(shown).toContain(present);
    }
    // Where it is defined is not worded, and it has no file version.
    for (const absent of [
      'Defined in',
      'Revision',
      'File version',
      'Skills',
      'Model',
      'Scripted',
      'search-web',
      'send-mail',
    ]) {
      expect(shown).not.toContain(absent);
    }
    action.click();
    expect(router.current.search.get('agent')).toBe('assistant');
    expect(served.calls.some((call) => call.method === 'bureau.agents.definitions.get')).toBe(
      false,
    );
  });

  test('does not read the model catalog for a code-defined agent’s Chats header', async () => {
    const withModel = { ...AGENT, media: { modalities: {}, mimeFamilies: [], mediaLimits: [] } };
    const served = bureau({
      'bureau.agents.list': () => ({ agents: [withModel] }),
      'bureau.agents.models': () => ({
        selectable: false,
        models: [{ provider: 'anthropic', model: 'claude-haiku', displayName: 'claude-haiku' }],
        default: { provider: 'anthropic', model: 'claude-haiku' },
      }),
      'bureau.contexts.list': () => ({ contexts: [], nextOffset: null }),
      'bureau.memory.list': memoryList,
    });
    restore = served.restore;
    landAt('/agents/assistant');

    const { container, findByRole } = mount(AgentDetail);

    await findByRole('link', { name: 'New chat' });
    expect(container.textContent).not.toContain('claude-haiku');
    expect(container.textContent).not.toContain('Scripted');
    expect(served.calls.some((call) => call.method === 'bureau.agents.models')).toBe(false);
  });

  test('puts the memory count on a Memory tab, and choosing the tab shows the memory in the page', async () => {
    serve(AGENT);
    landAt('/agents/assistant');
    const { findByRole, findByText, getByRole } = mount(AgentDetail);

    const tab = await findByRole('tab', { name: 'Memory 1' });
    // Memory is a tab among the page's others, not an action in its header.
    expect(getByRole('tablist').contains(tab)).toBe(true);
    expect(getByRole('tab', { name: /^Chats/ }).getAttribute('aria-selected')).toBe('true');
    await fireEvent.click(tab);
    await waitFor(() => expect(router.pathname).toBe('/agents/assistant/memory'));
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(await findByText(MEMORY.content)).not.toBeNull();
  });

  test('counts a memory once when a list that shifted gave it on two pages', async () => {
    const memory = (id: string) => ({ ...MEMORY, id });
    memoryList = (params) =>
      params['offset'] === 0
        ? { memories: [memory('a'), memory('b')], nextOffset: 2 }
        : { memories: [memory('b'), memory('c')], nextOffset: null };
    serve(AGENT);
    landAt('/agents/assistant');
    // The memory page has read both pages, and the agent page reads the same cache.
    const client = createQueryClient();
    client.setQueryData(queryKeys.memory.list('assistant'), {
      pages: [
        { memories: [memory('a'), memory('b')], nextOffset: 2 },
        { memories: [memory('b'), memory('c')], nextOffset: null },
      ],
      pageParams: [0, 2],
    });

    const { findByRole } = render(QueryPage, { props: { page: AgentDetail, client } } as never);

    await findByRole('tab', { name: 'Memory 3' });
  });

  test('marks a memory count that has more pages unread, and counts zero for an agent that remembers nothing', async () => {
    memoryList = () => ({ memories: [MEMORY], nextOffset: 1 });
    serve(AGENT);
    landAt('/agents/assistant');
    const more = mount(AgentDetail);
    await more.findByRole('tab', { name: 'Memory 1+' });
    more.unmount();
    restore?.();

    memoryList = () => ({ memories: [], nextOffset: null });
    serve(AGENT);
    landAt('/agents/assistant');
    const none = mount(AgentDetail);
    await none.findByRole('link', { name: 'New chat' });
    // An empty tab is a fact read before it is opened (board PageAgent, row 39o).
    expect(await none.findByRole('tab', { name: 'Memory 0' })).toBeTruthy();
  });

  test('keeps the Memory tab and drops the count when the Bureau cannot read the memory', async () => {
    memoryList = () => {
      throw new StubFault('Forbidden', 403, 'Memory is locked.');
    };
    serve(AGENT);
    landAt('/agents/assistant');
    const client = createQueryClient();
    const { findByRole, getByRole } = render(QueryPage, {
      props: { page: AgentDetail, client },
    } as never);

    await findByRole('link', { name: 'New chat' });
    // The read has failed before anything is asserted about what it left out.
    await waitFor(() =>
      expect(client.getQueryState(queryKeys.memory.list('assistant'))?.status).toBe('error'),
    );
    await fireEvent.click(getByRole('tab', { name: 'Memory' }));
    await waitFor(() => expect(router.pathname).toBe('/agents/assistant/memory'));
  });

  test('moving focus along the tabs does not choose one, because each is a history entry; Enter does', async () => {
    serve(AGENT);
    landAt('/agents/assistant');
    const { findByRole, getByRole } = mount(AgentDetail);

    const hooks = await findByRole('tab', { name: /^Hooks/ });
    hooks.focus();
    await fireEvent.keyDown(hooks, { key: 'ArrowRight' });
    // Focus reached Memory, and the address stayed: Settings is still one more arrow away.
    expect(document.activeElement).toBe(getByRole('tab', { name: /^Memory/ }));
    expect(router.pathname).toBe('/agents/assistant');
    await fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(getByRole('tab', { name: 'Settings' }));
    expect(router.pathname).toBe('/agents/assistant');

    getByRole('tab', { name: /^Memory/ }).focus();
    await fireEvent.keyDown(document.activeElement as Element, { key: 'Enter' });
    await waitFor(() => expect(router.pathname).toBe('/agents/assistant/memory'));
  });

  test('offers Edit for an agent that is a file, and not for one defined in code', async () => {
    serve(FILE_AGENT, {
      model: 'anthropic/sonnet',
      tools: [],
      card: [],
      instructions: '',
    });
    landAt('/agents/researcher');
    const file = mount(AgentDetail);

    const edit = await file.findByRole('link', { name: AGENT_EDITOR_COPY.editAction });
    expect(edit.getAttribute('href')).toBe('/agents/researcher/edit');
    edit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }));
    expect(router.pathname).toBe('/agents/researcher');
    edit.click();
    expect(router.pathname).toBe('/agents/researcher/edit');
    file.unmount();
    restore?.();

    serve(AGENT);
    landAt('/agents/assistant');
    const code = mount(AgentDetail);
    await code.findByRole('link', { name: 'New chat' });
    expect(code.queryByRole('link', { name: AGENT_EDITOR_COPY.editAction })).toBeNull();
  });

  test('offers New chat for an agent that opts into A2A, with no badge', async () => {
    serve(INTERNAL);
    landAt('/agents/internal');

    const { container, findByRole } = mount(AgentDetail);

    await findByRole('link', { name: 'New chat' });
    expect(container.textContent).not.toContain('Model');
    expect(container.textContent).not.toContain('A2A');
  });

  test('opens a session from its list', async () => {
    serve(AGENT);
    landAt('/agents/assistant');
    const { findByRole } = mount(AgentDetail);

    // Each chat row is one link to the chat.
    const row = await findByRole('link', { name: /Plan the week/ });
    row.click();

    await waitFor(() => expect(router.pathname).toBe('/chats/session-1'));
  });
});
