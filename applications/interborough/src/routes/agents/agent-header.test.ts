/**
 * The frame every tab of an agent's page shares (board PageAgent, rows 38a to 38d, 39c to 39g and
 * 46g): the header with the name and its identifier, the description, the status line and the
 * reason an agent cannot answer, its actions, the tab bar with each tab's count, what a tab's body
 * shows while it loads, fails or holds old data, and the page of an agent a disabled plugin ships.
 */
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import { AGENT_PAGE_COPY, AGENTS_COPY } from '~/src/application/copy/agents.ts';
import { MEMORY_COPY } from '~/src/application/copy/memory.ts';
import {
  catalogFixture,
  installBureauStub,
  readyAgent,
  StubFault,
  type BureauHandler,
  type BureauStub,
} from '~/src/lib/bureau-stub.test-support.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import { createQueryClient, queryKeys } from '~/src/lib/query.ts';
import { AGENT, CONTEXT, landAt } from '~/src/lib/route-component.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import AgentDetail from './agent-detail.svelte';

let stub: BureauStub | undefined;
afterEach(() => {
  cleanup();
  stub?.restore();
  stub = undefined;
});

const mount = (client = createQueryClient()) =>
  render(QueryPage, { props: { page: AgentDetail, client } } as never);

const MEDIA = { modalities: {}, mimeFamilies: [], mediaLimits: [] };
const FILE_AGENT = {
  ...AGENT,
  name: 'researcher',
  displayName: 'Researcher',
  kind: 'file',
  description: 'Finds sources.',
  media: MEDIA,
};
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
const chat = (id: string, activity: string, agentName = 'researcher') => ({
  ...CONTEXT,
  id,
  agentName,
  activity,
});

/** The server for one test: the file agent with two chats, one waiting, and whatever a test overrides. */
function serve(
  answers: Record<string, BureauHandler> = {},
  providers: readonly {
    readonly name: string;
    readonly hasKey: boolean;
    readonly connected?: boolean;
  }[] = [{ name: 'anthropic', hasKey: true, connected: true }],
): BureauStub {
  stub = installBureauStub(
    {
      'bureau.agents.list': () => ({ agents: [FILE_AGENT] }),
      'bureau.agents.definitions.get': () => readyAgent({ id: 'researcher' }),
      'bureau.contexts.list': () => ({
        contexts: [chat('a', 'awaiting-input'), chat('b', 'idle')],
        nextOffset: null,
      }),
      'bureau.memory.list': () => ({ memories: [], nextOffset: null }),
      'bureau.hooks.list': () => ({ hooks: [HOOK] }),
      'bureau.agents.versions.list': () => ({ versions: [] }),
      ...answers,
    },
    { hostProviders: providers },
  );
  return stub;
}

describe('the header every tab of an agent’s page shares', () => {
  test('names the agent once, with no identifier that only repeats the name, and its description', async () => {
    landAt('/agents/researcher');
    serve();
    const { container, findByTestId } = mount();

    const header = await findByTestId('agent-header');
    expect(header.querySelector('h1')?.textContent?.trim()).toBe('Researcher');
    expect(header.querySelector('[data-testid="agent-identifier"]')).toBeNull();
    expect(container.textContent).toContain('Finds sources.');
    // No avatar: the agent is its name, as on the list.
    expect(header.querySelector('.cinder-avatar, img')).toBeNull();
  });

  test('says what the chats are doing and how many there are, with the dot in its tone', async () => {
    landAt('/agents/researcher');
    serve();
    const { findByTestId } = mount();

    const status = await findByTestId('agent-status');
    await waitFor(() => expect(status.textContent).toMatch(/Waiting on you\s+2 chats/));
    // The line draws the state and the count alone (rows 38b and 46g). The count says whose chats
    // it covers on hover, focus or a tap, to a screen reader as to a sighted person.
    const count = within(status).getByRole('button', { name: '2 chats' });
    const note = document.getElementById(count.getAttribute('aria-describedby') ?? '');
    expect(note?.getAttribute('role')).toBe('tooltip');
    expect(note?.textContent?.trim()).toBe(AGENT_PAGE_COPY.header.chatsStartedNote);
    await fireEvent.focusIn(count);
    await waitFor(() => expect(note?.getAttribute('aria-hidden')).toBe('false'));
    expect(status.querySelector('[data-cinder-status="warning"]')).not.toBeNull();
    // A comma separates the parts: never a middle dot.
    expect(status.textContent).not.toContain(String.fromCodePoint(0xb7));
  });

  test('says an agent on a model cannot answer while no provider is connected, with the way to connect one', async () => {
    landAt('/agents/researcher');
    serve({}, [{ name: 'anthropic', hasKey: false, connected: false }]);
    const { findByTestId, queryByRole } = mount();

    const reason = await findByTestId('agent-provider-reason');
    expect(queryByRole('link', { name: /^New chat$/ })).toBeNull();
    expect(reason.textContent).toContain(AGENT_PAGE_COPY.header.needsProvider);
    const link = within(reason).getByRole('link', { name: AGENT_PAGE_COPY.header.connectProvider });
    expect(link.getAttribute('href')).toBe('/settings/models');
    await fireEvent.click(link);
    expect(router.pathname).toBe('/settings/models');
  });

  test('keeps New chat in the header while no provider is connected, held and saying why', async () => {
    landAt('/agents/researcher');
    serve({}, [{ name: 'anthropic', hasKey: false, connected: false }]);
    const { findByTestId, queryByRole } = mount();

    await findByTestId('agent-provider-reason');
    const header = await findByTestId('agent-header');
    const newChat = within(header).getByRole('button', { name: 'New chat' });
    expect(newChat.getAttribute('aria-disabled')).toBe('true');
    const reason = document.getElementById(newChat.getAttribute('aria-describedby') ?? '');
    expect(reason?.textContent?.trim()).toBe(AGENTS_COPY.row.connectToChat);
    await fireEvent.click(newChat);
    expect(router.pathname).toBe('/agents/researcher');
    expect(queryByRole('link', { name: 'New chat' })).toBeNull();
  });

  test('keeps the provider reason on the Settings tab, so the tabs under it do not move', async () => {
    landAt('/agents/researcher/settings');
    serve({}, [{ name: 'anthropic', hasKey: false, connected: false }]);
    const { findByTestId } = mount();

    const reason = await findByTestId('agent-provider-reason');
    expect(reason.textContent).toContain(AGENT_PAGE_COPY.header.needsProvider);
  });

  test('says nothing of providers while the only one is keyless (COR-2414)', async () => {
    landAt('/agents/researcher');
    serve({}, [{ name: 'ollama', hasKey: false, connected: true }]);
    const { findByTestId, queryByTestId } = mount();

    await findByTestId('agent-status');
    expect(queryByTestId('agent-provider-reason')).toBeNull();
  });

  test('says nothing of providers while one holds a key', async () => {
    landAt('/agents/researcher');
    serve();
    const { findByTestId, queryByTestId } = mount();

    await findByTestId('agent-status');
    expect(queryByTestId('agent-provider-reason')).toBeNull();
  });

  test('holds a secondary Edit with its pencil and the primary New chat, and no Memory action', async () => {
    landAt('/agents/researcher');
    serve();
    const { findByRole, findByTestId } = mount();

    const header = await findByTestId('agent-header');
    const edit = await findByRole('link', { name: 'Edit' });
    expect(header.contains(edit)).toBe(true);
    expect(edit.classList.contains('button-variant-secondary')).toBe(true);
    expect(edit.querySelector('svg')).not.toBeNull();
    const newChat = within(header).getByRole('link', { name: 'New chat' });
    expect(newChat.classList.contains('button-variant-primary')).toBe(true);
    expect(newChat.querySelector('svg')).not.toBeNull();
    // Memory is a tab, not an action, and an owner's agent is edited, not duplicated, from here.
    expect(within(header).queryByRole('link', { name: /Memory/ })).toBeNull();
    expect(within(header).queryByRole('link', { name: AGENT_PAGE_COPY.duplicate })).toBeNull();
  });
});

describe('the skills the header names (sweep S65, COR-2429)', () => {
  test('are the merged list the Access tab grants: the file’s own skills, then the ones it is granted', async () => {
    landAt('/agents/researcher/access');
    const detail = readyAgent({ id: 'researcher' });
    if (detail.definition === null) throw new Error('expected a definition');
    const skill = (name: string, description: string) => ({
      name,
      description,
      source: { id: 'home', kind: 'user', location: '/skills/home', plugin: null },
      trust: 'trusted',
      trustReason: 'Listed in the configuration.',
      available: true,
      unavailableReason: null,
      allowedTools: [],
    });
    serve({
      'bureau.agents.definitions.get': () => ({
        ...detail,
        // The card's own skill, and one granted from the host's.
        definition: { ...detail.definition, skills: ['summarize'] },
      }),
      'bureau.agents.catalog': () => catalogFixture(),
      'bureau.guardrails.list': () => ({ guardrails: [] }),
      'bureau.skills.list': () => ({
        revision: 1,
        skills: [skill('summarize', 'Summarizes a document.'), skill('deploy', 'Ships a build.')],
        sources: [],
        trustLocked: null,
      }),
    });
    const { findByTestId } = mount();

    const skills = await findByTestId('agent-access-skills');
    await waitFor(() => expect(skills.querySelector('[data-skill="summarize"]')).not.toBeNull());
    const granted = [...skills.querySelectorAll<HTMLElement>('[data-skill]')]
      .filter(
        (row) => row.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked === true,
      )
      .map((row) => row.getAttribute('data-skill'));
    expect(granted).toEqual(['cite', 'summarize']);

    // Access remains the detailed source. The header does not repeat its facts as chips.
    expect(document.querySelector('[data-testid="agent-facts"]')).toBeNull();
  });
});

describe('the tab bar of an agent’s page', () => {
  test('carries each tab’s count once it is known, zero included, in the order the design gives', async () => {
    landAt('/agents/researcher');
    serve();
    const { findByRole, getAllByRole } = mount();

    await findByRole('tab', { name: 'Chats 2' });
    await findByRole('tab', { name: 'Access 1' });
    await findByRole('tab', { name: 'Hooks 1' });
    await findByRole('tab', { name: 'Memory 0' });
    expect(getAllByRole('tab').map((tab) => tab.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      'Chats 2',
      'Instructions',
      'Access 1',
      'Hooks 1',
      'Memory 0',
      'Settings',
    ]);
  });

  test('opens Chats for the agent’s own address', async () => {
    landAt('/agents/researcher');
    serve();
    const { findByRole } = mount();

    const awaited184 = await findByRole('tab', { name: /^Chats/ });
    expect(awaited184.getAttribute('aria-selected')).toBe('true');
  });
});

describe('a tab’s body while it loads, fails or holds old data', () => {
  test('shows the placeholder in the tab body alone, with the header and the tabs live', async () => {
    landAt('/agents/researcher/settings');
    serve({ 'bureau.agents.definitions.get': () => new Promise(() => {}) });
    const { findByRole, findByTestId } = mount();

    await findByTestId('agent-tab-loading');
    expect(await findByTestId('agent-header')).not.toBeNull();
    expect(await findByRole('link', { name: 'New chat' })).not.toBeNull();
    const awaited199 = await findByRole('tab', { name: 'Settings' });
    expect(awaited199.getAttribute('aria-selected')).toBe('true');
  });

  test('says the tab could not load in its body alone, with the server’s status and Try again', async () => {
    landAt('/agents/researcher/settings');
    let failing = true;
    serve({
      'bureau.agents.definitions.get': () => {
        if (failing) throw new StubFault('EngineFailure', 500, 'It broke.');
        return readyAgent({ id: 'researcher' });
      },
    });
    const { findByRole, findByTestId } = mount();

    const failed = await findByTestId('agent-tab-failed');
    expect(failed.textContent).toContain(AGENT_PAGE_COPY.tabState.failedTitle);
    expect(failed.textContent).toContain(AGENT_PAGE_COPY.tabState.failedDescription(500));
    expect(await findByTestId('agent-header')).not.toBeNull();
    expect(await findByRole('tablist')).not.toBeNull();

    failing = false;
    await fireEvent.click(await findByRole('button', { name: 'Try again' }));
    const model = await findByTestId('agent-settings-model');
    await waitFor(() => expect(model.textContent?.trim()).toBe('Sonnet, Anthropic'));
  });

  test('keeps the old data under a banner that says when it was read, holds Edit, and never shows the error too', async () => {
    landAt('/agents/researcher/instructions');
    let failing = false;
    serve({
      'bureau.agents.definitions.get': () => {
        if (failing) throw new StubFault('EngineFailure', 500, 'It broke.');
        return readyAgent({ id: 'researcher' });
      },
    });
    const client = createQueryClient();
    const { findByRole, findByTestId, queryByTestId } = mount(client);
    await findByTestId('agent-instructions-body');

    failing = true;
    await client
      .refetchQueries({ queryKey: queryKeys.agents.definition('researcher') })
      .catch(() => undefined);

    const banner = await findByTestId('agent-tab-stale');
    expect(banner.textContent).toContain(AGENT_PAGE_COPY.tabState.staleTitle);
    expect(banner.textContent).toContain('Showing this tab as of');
    // The old data stays, and the error state is not drawn beside it.
    expect(await findByTestId('agent-instructions-body')).not.toBeNull();
    expect(queryByTestId('agent-tab-failed')).toBeNull();
    // Edit would change the agent, so it is held while the tab is old; New chat stays live.
    await waitFor(async () => {
      const edit = await findByRole('link', { name: 'Edit' });
      expect(edit.getAttribute('aria-disabled')).toBe('true');
    });

    failing = false;
    await fireEvent.click(within(banner).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(queryByTestId('agent-tab-stale')?.outerHTML ?? null).toBeNull());
    await waitFor(async () => {
      const edit = await findByRole('link', { name: 'Edit' });
      expect(edit.getAttribute('aria-disabled')).not.toBe('true');
    });
  });
});

describe('the page of an agent a disabled plugin ships', () => {
  const RELEASE_HELPER = readyAgent({
    id: 'demo:release-helper',
    name: 'Release helper',
    description: 'Drafts release notes from the pull requests merged since the last tag.',
    source: 'code',
    state: 'unavailable',
    unavailable: { code: 'plugin-disabled', message: 'Plugin Demo is disabled' },
    hash: null,
    definition: null,
  });

  function serveUnavailable(): BureauStub {
    return serve({
      // The list holds what can run, so it leaves the agent out.
      'bureau.agents.list': () => ({ agents: [FILE_AGENT] }),
      'bureau.agents.definitions.get': () => RELEASE_HELPER,
      'bureau.contexts.list': () => ({
        contexts: [chat('c', 'idle', 'demo:release-helper')],
        nextOffset: null,
      }),
      'bureau.hooks.list': () => ({ hooks: [] }),
    });
  }

  test('reads it from its definition: Unavailable in a neutral tone, Duplicate, and New chat held with its reason', async () => {
    landAt('/agents/demo%3Arelease-helper');
    serveUnavailable();
    const { findByRole, findByTestId, queryByRole } = mount();

    const header = await findByTestId('agent-header');
    expect(header.querySelector('h1')?.textContent?.trim()).toBe('Release helper');
    expect(header.querySelector('[data-testid="agent-identifier"]')).toBeNull();
    const status = await findByTestId('agent-status');
    await waitFor(() => expect(status.textContent).toMatch(/Unavailable\s+1 chat/));
    expect(status.querySelector('[data-cinder-status="neutral"]')).not.toBeNull();

    const duplicate = within(header).getByRole('button', {
      name: AGENT_PAGE_COPY.plugin.duplicate,
    });
    expect(duplicate.classList.contains('button-variant-secondary')).toBe(true);
    // A held agent names its one recovery action in full. Its New chat action cannot start a chat.
    expect(duplicate.hasAttribute('data-cinder-icon-only')).toBe(false);
    expect(duplicate.textContent?.trim()).toBe(AGENT_PAGE_COPY.plugin.duplicate);
    // The name shows in a Tooltip, not a native title, and the glyph is not CopyButton's "copy".
    expect(duplicate.hasAttribute('title')).toBe(false);
    expect(duplicate.closest('.cinder-tooltip-wrapper')).not.toBeNull();
    expect(duplicate.querySelector('svg.lucide-copy-plus')).not.toBeNull();
    expect(queryByRole('link', { name: 'Edit' })).toBeNull();
    // Held, not removed: it stays focusable and says why it is off.
    const newChat = within(header).getByRole('button', { name: 'New chat' });
    expect(newChat.getAttribute('aria-disabled')).toBe('true');
    expect(queryByRole('link', { name: 'New chat' })).toBeNull();
    await findByRole('tab', { name: 'Chats 1' });
  });

  test('offers no New chat in the empty state of a held-back agent, and says what to enable', async () => {
    landAt('/agents/demo%3Arelease-helper');
    serve({
      'bureau.agents.list': () => ({ agents: [FILE_AGENT] }),
      'bureau.agents.definitions.get': () => RELEASE_HELPER,
      'bureau.contexts.list': () => ({ contexts: [], nextOffset: null }),
      'bureau.hooks.list': () => ({ hooks: [] }),
    });
    const { findByRole, findByText, getAllByRole } = mount();

    await findByRole('heading', { name: AGENT_PAGE_COPY.chats.emptyTitle });
    await findByText(AGENT_PAGE_COPY.chats.unavailableDescription('Demo'));
    // Only the header's held New chat remains: a button, never a live link.
    expect(getAllByRole('button', { name: 'New chat' }).length).toBe(1);
    expect(document.querySelector('a[href*="/chats/new"]')).toBeNull();
  });

  for (const [tab, path] of [
    ['Chats', '/agents/demo%3Arelease-helper'],
    ['Settings', '/agents/demo%3Arelease-helper/settings'],
  ] as const) {
    test(`heads the ${tab} tab with the banner that says why, and asks before it enables the plugin and restarts`, async () => {
      landAt(path);
      serveUnavailable();
      const { findByRole, findByTestId } = mount();

      const banner = await findByTestId('agent-unavailable');
      expect(banner.textContent).toContain(AGENT_PAGE_COPY.unavailable.title('Release helper'));
      expect(banner.textContent).toContain(AGENT_PAGE_COPY.unavailable.description('Demo'));
      await fireEvent.click(
        within(banner).getByRole('button', { name: AGENT_PAGE_COPY.unavailable.enable }),
      );
      const dialog = await findByRole('dialog', { name: 'Enable Demo and restart?' });
      expect(dialog.textContent).toContain('Release helper becomes available afterwards.');
    });
  }

  test('gives the notice section spacing under it, so the tab beneath never touches it', async () => {
    landAt('/agents/demo%3Arelease-helper');
    serveUnavailable();
    const { findByTestId } = mount();

    const banner = await findByTestId('agent-unavailable');
    expect(banner.closest('.ib-agent-unavailable')).not.toBeNull();
  });

  test('shows the same notice on Memory, in its own words, with the reason the held controls point to', async () => {
    landAt('/agents/demo%3Arelease-helper/memory');
    serveUnavailable();
    const { findByTestId } = mount();

    const notice = await findByTestId('agent-memory-unavailable');
    expect(notice.closest('.ib-agent-unavailable')).not.toBeNull();
    expect(notice.textContent).toContain(MEMORY_COPY.unavailable.title('Release helper'));
    expect(notice.textContent).toContain(MEMORY_COPY.unavailable.description('Demo'));
    expect(notice.querySelector('#agent-memory-unavailable-reason')).not.toBeNull();
    // The one notice style of every tab: a warning banner with Enable and restart, not a grey note.
    expect(notice.className).toContain('cinder-banner');
    expect(
      within(notice).getByRole('button', { name: AGENT_PAGE_COPY.unavailable.enable }),
    ).not.toBeNull();
  });
});
