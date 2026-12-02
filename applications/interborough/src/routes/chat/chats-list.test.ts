/**
 * The chat list's own header and states (design rows 16c, 16f, 16g, 17u to 17x, 11g, 11h): the
 * title with its secondary "+", the search and the status segments, the day bands, and each state
 * of the list (first use, no results, loading, failing) read inside the pane while the rest of the
 * page stays live.
 */
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import { dateLine, viewerTimeZone, zoneLabel } from '~/src/lib/format/clock.ts';
import { installFetchImplementation } from '~/src/lib/live-source/fetch.test-support.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import { AGENT, bureau, CONTEXT, landAt } from '~/src/lib/route-component.test-support.ts';
import Chats from './chats.svelte';

let restore: (() => void) | undefined;
afterEach(() => {
  cleanup();
  restore?.();
  restore = undefined;
});

const mount = () => render(QueryPage, { props: { page: Chats } } as never);

const NOW = Date.now();
const HOUR = 3_600_000;
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString();

/** Four chats as the sample world has them: two waiting, one done, one ended, on three days. */
const CHATS = [
  {
    ...CONTEXT,
    id: 'refund',
    title: 'Please refund order 4471, it arrived damaged.',
    agentName: 'tool-runner',
    lastMessagePreview:
      'Order 4471 is $42.00, delivered Monday, and the carrier flagged it as damaged. It is inside the 30-day window, so I can refund the full amount to the original card.',
    activity: 'awaiting-input',
    updatedAt: at(0),
  },
  {
    ...CONTEXT,
    id: 'release',
    title: 'Ship the release notes fix.',
    agentName: 'request-human-input',
    lastMessagePreview: 'Which environment should the release go to?',
    activity: 'awaiting-input',
    updatedAt: at(1),
  },
  {
    ...CONTEXT,
    id: 'hello',
    title: 'Say hello',
    agentName: 'assistant',
    lastMessagePreview: 'Hello! How can I help?',
    updatedAt: at(24),
  },
  {
    ...CONTEXT,
    id: 'billing',
    title: 'Rename the billing tables',
    agentName: 'tool-runner',
    lastMessagePreview: 'Rename the billing tables',
    endReason: 'host-stopped',
    updatedAt: at(72),
  },
];

function serveChats() {
  const served = bureau({
    'bureau.contexts.list': () => ({ contexts: CHATS, nextOffset: null }),
    'bureau.reviews.list': () => ({ reviews: [] }),
    'bureau.agents.list': () => ({ agents: [AGENT] }),
  });
  restore = served.restore;
  return served;
}

/** The segment of the status control with this value. */
function segment(scope: HTMLElement, value: string): HTMLElement {
  const found = scope.querySelector<HTMLElement>(`[data-cinder-segment-value="${value}"]`);
  if (found === null) throw new Error(`No ${value} segment.`);
  return found;
}

async function list() {
  const result = mount();
  const region = await result.findByRole('region', { name: 'Chats' });
  await waitFor(() => expect(region.querySelectorAll('[data-chat]')).toHaveLength(4));
  return { ...result, region };
}

describe('the pane header', () => {
  test('is "Chats" with a labelled primary New chat, then a Search chats field (16c)', async () => {
    serveChats();
    landAt('/chats');

    const { region, findByRole } = await list();

    const heading = await findByRole('heading', { level: 1 });
    expect(heading.textContent?.trim()).toBe('Chats');
    const header = region.querySelector('header') as HTMLElement;
    const plus = within(header).getByRole('link', { name: 'New chat' });
    expect(plus.getAttribute('href')).toBe('/chats/new');
    // Its words are on the button, never a "+" alone (owner report, 2026-11-19).
    expect(plus.classList.contains('button-variant-primary')).toBe(true);
    expect(plus.textContent?.trim()).toBe('New chat');
    expect(plus.hasAttribute('data-cinder-icon-only')).toBe(false);
    // With no chat open the list is all there is, so it offers no toggle to hide it (COR-2327).
    expect(within(header).queryByRole('button', { name: 'Hide chats' })).toBeNull();
    // The field is below the title row, not beside it.
    const field = within(header).getByRole('searchbox', { name: 'Search chats' });
    expect(plus.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('has status segments that count every chat: All 4, Waiting on you 2, Done 1; Ended is in All only (11g)', async () => {
    serveChats();
    landAt('/chats');

    const { region } = await list();

    const segments = within(region).getByRole('radiogroup', { name: 'Status' });
    expect(
      [...segments.querySelectorAll('[role="radio"]')].map((segment) =>
        segment.textContent?.replaceAll(/\s+/g, ' ').replace(/ ?, ?/, ', ').trim(),
      ),
    ).toEqual(['All, 4', 'Waiting on you, 2', 'Done, 1']);
  });

  test('narrows the list to the segment chosen, and back to All', async () => {
    serveChats();
    landAt('/chats');
    const { region } = await list();

    await fireEvent.click(segment(region, 'waiting'));
    await waitFor(() => expect(region.querySelectorAll('[data-chat]')).toHaveLength(2));
    expect(
      [...region.querySelectorAll('[data-chat]')].map((row) => row.getAttribute('data-chat')),
    ).toEqual(['refund', 'release']);

    await fireEvent.click(segment(region, 'done'));
    await waitFor(() => expect(region.querySelectorAll('[data-chat]')).toHaveLength(1));
    expect(region.querySelector('[data-chat="hello"]')).not.toBeNull();

    await fireEvent.click(segment(region, 'all'));
    await waitFor(() => expect(region.querySelectorAll('[data-chat]')).toHaveLength(4));
  });
});

describe('the rows (16f, 16g, 11h)', () => {
  test('lead line two with the status word: Waiting on you with the question, Done, and Ended, a chat-only word', async () => {
    serveChats();
    landAt('/chats');

    const { region } = await list();

    const row = (id: string) => region.querySelector(`[data-chat="${id}"]`)?.textContent ?? '';
    expect(row('refund')).toContain('Waiting on you');
    expect(row('refund')).toContain(
      'Order 4471 is $42.00, delivered Monday, and the carrier flagged it as damaged. It is inside the 30-day window, so I can refund the full amount to the original card.',
    );
    expect(row('release')).toContain('Waiting on you');
    expect(row('hello')).toContain('Done');
    expect(row('hello')).toContain('Hello! How can I help?');
    expect(row('billing')).toContain('Ended');
    expect(row('billing')).toContain('The server restarted before I finished.');
    // The agent that said it rides in the row's tooltip; a narrow pane has no room to print it.
    expect(
      region.querySelector('[data-chat="refund"] .cinder-stacked-list-item__meta-text')
        ?.textContent ?? '',
    ).not.toContain('Tool runner');
  });

  test('sit under day bands that name each day and show the time zone once', async () => {
    serveChats();
    landAt('/chats');

    const { region } = await list();

    const zone = viewerTimeZone();
    const bands = [...region.querySelectorAll('.cinder-data-list-group__header')].map((band) =>
      band.textContent?.replaceAll(/\s+/g, ' ').trim(),
    );
    const zoneName = zoneLabel(NOW, zone);
    expect(bands).toEqual([
      `Today ${zoneName}`,
      `Yesterday, ${dateLine(NOW - 24 * HOUR, zone)}`,
      dateLine(NOW - 72 * HOUR, zone),
    ]);
  });
});

describe('searching', () => {
  test('narrows the list by title, message or agent, and says what was searched when nothing matches (17v)', async () => {
    serveChats();
    landAt('/chats');
    const { region, findByRole } = await list();
    const field = within(region).getByRole('searchbox', { name: 'Search chats' });

    await fireEvent.input(field, { target: { value: 'refund' } });
    await waitFor(() => expect(region.querySelectorAll('[data-chat]')).toHaveLength(1));
    expect(region.querySelector('[data-chat="refund"]')).not.toBeNull();

    await fireEvent.input(field, { target: { value: 'parcelly' } });
    const title = await findByRole('heading', { level: 3, name: 'No chats match “parcelly”' });
    const state = title.closest('.cinder-empty-state') as HTMLElement;
    expect(state.textContent).toContain('Check the spelling or try another word.');
    expect(region.querySelectorAll('[data-chat]')).toHaveLength(0);
    // The header stays live, and the one button of the state clears the search.
    expect(within(region).getByRole('searchbox', { name: 'Search chats' })).not.toBeNull();
    await fireEvent.click(within(state).getByRole('button', { name: 'Clear search' }));
    await waitFor(() => expect(region.querySelectorAll('[data-chat]')).toHaveLength(4));
    expect((field as HTMLInputElement).value).toBe('');
  });

  test('says a segment with no chat in it, and Show all chats goes back', async () => {
    const served = bureau({
      'bureau.contexts.list': () => ({ contexts: [CHATS[2]], nextOffset: null }),
      'bureau.reviews.list': () => ({ reviews: [] }),
    });
    restore = served.restore;
    landAt('/chats');
    const { findByRole, findAllByRole } = mount();
    await findAllByRole('link', { name: /Say hello/ });

    await fireEvent.click(
      await findByRole('radiogroup', { name: 'Status' }).then((group) => segment(group, 'waiting')),
    );
    const title = await findByRole('heading', { level: 3, name: 'Nothing is waiting on you' });
    await fireEvent.click(
      within(title.closest('.cinder-empty-state') as HTMLElement).getByRole('button', {
        name: 'Show all chats',
      }),
    );

    await findAllByRole('link', { name: /Say hello/ });
  });
});

describe('the states of the list', () => {
  /** The Bureau with no chat at all, these agents and these providers. */
  function serveNoChats(
    agents: readonly unknown[],
    providers: readonly { id: string; connected: boolean }[],
  ) {
    const served = bureau(
      {
        'bureau.contexts.list': () => ({ contexts: [], nextOffset: null }),
        'bureau.reviews.list': () => ({ reviews: [] }),
        'bureau.agents.list': () => ({ agents }),
      },
      (url) =>
        url.endsWith('/host/providers')
          ? Response.json({
              configurationRevision: 'fixture-revision',
              providers: providers.map((provider) => ({
                name: provider.id,
                configured: provider.connected,
                connected: provider.connected,
                hasKey: provider.connected,
              })),
              catalog: [],
              models: [],
            })
          : undefined,
    );
    restore = served.restore;
  }

  test('first use is one page with "No chats yet" and the only primary New chat, and no list pane beside it (17u, COR-2438 21a, 21d)', async () => {
    serveNoChats([{ ...AGENT, media: null }], []);
    landAt('/chats');

    const { findByRole, container, queryByRole } = mount();

    const title = await findByRole('heading', { level: 2, name: 'No chats yet' });
    const state = title.closest('.cinder-empty-state') as HTMLElement;
    expect(state.textContent).toContain('Start one with an agent.');
    await waitFor(() =>
      expect(within(state).getByRole('link', { name: 'New chat' }).classList).toContain(
        'button-variant-primary',
      ),
    );
    // One empty state: no list pane, and no second state where a chat would open.
    expect(container.querySelectorAll('.cinder-empty-state')).toHaveLength(1);
    expect(container.querySelectorAll('.button-variant-primary')).toHaveLength(1);
    expect(queryByRole('region', { name: 'Chats' })).toBeNull();
    expect(queryByRole('region', { name: 'Open chat' })).toBeNull();
    expect(state.closest('[data-cinder-bordered], .cinder-card')).toBeNull();
    expect(state.querySelector('.cinder-empty-state-icon svg')).not.toBeNull();
    expect(container.querySelector('.cinder-search-field, .cinder-segmented-control')).toBeNull();
    expect(container.textContent).not.toContain('No chat open');
  });

  test('first use with no provider and no agent asks for a provider first, never New chat (COR-2438 21b)', async () => {
    serveNoChats([], []);
    landAt('/chats');

    const { findByRole, container } = mount();

    const title = await findByRole('heading', { level: 2, name: 'Connect a provider first' });
    const state = title.closest('.cinder-empty-state') as HTMLElement;
    const action = within(state).getByRole('link', { name: 'Connect a provider' });
    expect(action.getAttribute('href')).toBe('/settings/models');
    expect(container.querySelector('a[href="/chats/new"]')).toBeNull();
  });

  test('first use with a provider and no agent asks for an agent (COR-2438 21b)', async () => {
    serveNoChats([], [{ id: 'anthropic', connected: true }]);
    landAt('/chats');

    const { findByRole, container } = mount();

    const title = await findByRole('heading', { level: 2, name: 'Create an agent first' });
    const state = title.closest('.cinder-empty-state') as HTMLElement;
    expect(within(state).getByRole('link', { name: 'Create an agent' }).getAttribute('href')).toBe(
      '/agents/new',
    );
    expect(container.querySelector('a[href="/chats/new"]')).toBeNull();
  });

  test('a new chat with no chat at all draws one empty state, the new chat’s, never the list’s beside it (COR-2438 21a)', async () => {
    serveNoChats([], []);
    landAt('/chats/new');

    const { findByTestId, container } = mount();

    const state = await findByTestId('new-chat-not-ready');
    expect(state.textContent).toContain('Connect a provider first');
    expect(container.querySelectorAll('.cinder-empty-state')).toHaveLength(1);
    expect(container.textContent).not.toContain('No chats yet');
  });

  test('loading is skeleton rows under the live header, after 300 milliseconds (17w)', async () => {
    restore = installFetchImplementation(() => new Promise<Response>(() => {}));
    landAt('/chats');

    const { findByRole, container } = mount();

    const region = await findByRole('region', { name: 'Chats' });
    expect(within(region).getByRole('heading', { level: 1, name: 'Chats' })).not.toBeNull();
    expect(within(region).getByRole('link', { name: 'New chat' })).not.toBeNull();
    // The segments have no counts to give yet, and say so rather than claiming none.
    expect(
      [...region.querySelectorAll('[role="radio"]')].map((segment) =>
        segment.textContent?.replaceAll(/\s+/g, ' ').trim(),
      ),
    ).toEqual(['All, loading–', 'Waiting on you, loading–', 'Done, loading–']);
    // load-proof: the skeleton's own delay is a product rule (nothing before 300 ms); waiting for it to show is waiting for the rule, never for speed
    await waitFor(() => expect(region.querySelector('.cinder-skeleton-list')).not.toBeNull());
    expect(within(region).getByRole('status').textContent).toContain('Loading chats');
    expect(container.querySelectorAll('[data-chat]')).toHaveLength(0);
  });

  test('failing keeps the error in the list with its own Try again, and the pane beside it live (17x)', async () => {
    let healthy = false;
    const served = bureau(
      {
        'bureau.reviews.list': () => ({ reviews: [] }),
        'bureau.contexts.list': () => {
          if (!healthy) throw new Error('The server broke.');
          return { contexts: [CHATS[2]], nextOffset: null };
        },
      },
      undefined,
    );
    restore = served.restore;
    landAt('/chats');

    const { findByRole, findAllByRole } = mount();

    const title = await findByRole('heading', { level: 3, name: 'Couldn’t load chats' });
    const state = title.closest('.cinder-error-state') as HTMLElement;
    expect(state.textContent).toContain('Interborough didn’t send them back.');
    expect(
      within(state)
        .getByRole('button', { name: 'Try again' })
        .classList.contains('button-variant-secondary'),
    ).toBe(true);
    const pane = await findByRole('region', { name: 'Open chat' });
    expect(pane).not.toBeNull();
    // The list is not there to choose from, so the pane does not point at it: a quiet hint, with no
    // second empty state beside the list's (COR-2438).
    expect(pane.textContent).not.toContain('Choose a chat from the list');
    expect(within(pane).getByTestId('chats-no-chat-open').textContent?.trim()).toBe('No chat open');
    expect(pane.querySelector('.cinder-empty-state')).toBeNull();
    expect(await findByRole('searchbox', { name: 'Search chats' })).not.toBeNull();

    healthy = true;
    await fireEvent.click(within(state).getByRole('button', { name: 'Try again' }));

    await findAllByRole('link', { name: /Say hello/ });
  });
});

describe('the list on a phone and a modified click', () => {
  test('a phone’s list is its own screen titled Chat, with Search and status segments (06l)', async () => {
    serveChats();
    landAt('/chats');
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query === '(max-width: 639.98px)',
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    })) as unknown as typeof window.matchMedia;
    try {
      const { container, findByRole } = mount();

      const heading = await findByRole('heading', { level: 1 });
      expect(heading.textContent?.trim()).toBe('Chat');
      expect(await findByRole('searchbox', { name: 'Search chats' })).not.toBeNull();
      const status = await findByRole('radiogroup', { name: 'Status' });
      for (const name of [/^All/, /^Waiting on you/, /^Done/]) {
        expect(within(status).getByRole('radio', { name })).not.toBeNull();
      }
      expect(container.querySelector('.chat-input-wrapper')).toBeNull();
    } finally {
      window.matchMedia = original;
    }
  });

  test('a modified click is left to the browser, so a row can open in another tab', async () => {
    serveChats();
    landAt('/chats');
    const { region } = await list();
    const link = region.querySelector<HTMLAnchorElement>('a[href^="/chats/"]');
    if (link === null) throw new Error('No row link.');

    const modified = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
    link.dispatchEvent(modified);
    expect(modified.defaultPrevented).toBe(false);

    const plain = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(true);
  });

  test('a wide pane names the agent before each row’s message (11g)', async () => {
    serveChats();
    landAt('/chats');
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => 600,
    });
    try {
      const { region } = await list();

      const agents = [...region.querySelectorAll('.cinder-chat-conversation-list__agent-name')].map(
        (element) => element.textContent?.trim(),
      );
      expect(agents.length).toBeGreaterThan(0);
      expect(agents.every((text) => text?.endsWith(','))).toBe(true);
    } finally {
      if (original === undefined) Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
      else Object.defineProperty(HTMLElement.prototype, 'clientWidth', original);
    }
  });
});

describe('the rows hold no middle dot (COR-2388)', () => {
  test('no rendered text in the chat rows contains U+00B7', async () => {
    serveChats();
    landAt('/chats');

    const { region } = await list();

    const rows = region.querySelectorAll('[data-chat]');
    expect(rows).toHaveLength(4);
    for (const row of rows) expect(row.textContent).not.toContain(String.fromCodePoint(0xb7));
  });
});
