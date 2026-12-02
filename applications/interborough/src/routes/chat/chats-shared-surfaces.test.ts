/**
 * The chat routes adopt Chat's shared list and header (COR-2726 AC1): `/chats` draws its list pane
 * with `ChatConversationListHeader` and the stacked `ChatConversationList`, and keeps what the
 * route's own list had, the day bands, each row's link, the status word of line two and the
 * Archived chats entry. The list-detail layout, the URL filters and the navigation stay the page's.
 */
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import { dateLine, viewerTimeZone, zoneLabel } from '~/src/lib/format/clock.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import { AGENT, bureau, CONTEXT, landAt } from '~/src/lib/route-component.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import Chats from './chats.svelte';

let restore: (() => void) | undefined;
afterEach(() => {
  cleanup();
  restore?.();
  restore = undefined;
});

const NOW = Date.now();
const HOUR = 3_600_000;
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString();

const CHATS = [
  {
    ...CONTEXT,
    id: 'refund',
    title: 'Please refund order 4471, it arrived damaged.',
    agentName: 'tool-runner',
    lastMessagePreview: 'I need your approval to refund it.',
    activity: 'awaiting-input',
    updatedAt: at(0),
  },
  {
    ...CONTEXT,
    id: 'hello',
    title: 'Say hello',
    agentName: 'assistant',
    lastMessagePreview: 'Hello! How can I help?',
    updatedAt: at(48),
  },
];

function serve(archived = false) {
  restore = bureau({
    'bureau.contexts.list': (params) =>
      params['archived'] === 'only'
        ? {
            contexts: archived ? [{ ...CONTEXT, id: 'old', archivedAt: at(500) }] : [],
            nextOffset: null,
          }
        : { contexts: CHATS, nextOffset: null },
    'bureau.reviews.list': () => ({ reviews: [] }),
    'bureau.agents.list': () => ({ agents: [AGENT] }),
  }).restore;
}

const mount = () => render(QueryPage, { props: { page: Chats } } as never);

describe('the chat list pane is Chat’s list and header', () => {
  test('draws its header with Chat’s ChatConversationListHeader: the title, New chat, search and segments', async () => {
    serve();
    landAt('/chats');

    const { container, findByRole } = mount();
    await findByRole('heading', { level: 1, name: 'Chats' });

    const header = container.querySelector('.cinder-chat-conversation-list-header');
    expect(header).not.toBeNull();
    expect(
      container
        .querySelector('.cinder-chat-conversation-list-header__title h1')
        ?.textContent?.trim(),
    ).toBe('Chats');
    const pane = container.querySelector('header') as HTMLElement;
    expect(within(pane).getByRole('link', { name: 'New chat' }).getAttribute('href')).toBe(
      '/chats/new',
    );
    expect(within(pane).getByRole('searchbox', { name: 'Search chats' })).not.toBeNull();
    expect(within(pane).getByRole('radiogroup', { name: 'Status' })).not.toBeNull();
  });

  test('draws its rows with Chat’s stacked ChatConversationList, each a link with a status word', async () => {
    serve();
    landAt('/chats');

    const { container } = mount();
    await waitFor(() => expect(container.querySelectorAll('[data-chat]')).toHaveLength(2));

    expect(container.querySelector('[data-cinder-conversation-list-stacked]')).not.toBeNull();
    const refund = container.querySelector('[data-chat="refund"]') as HTMLElement;
    expect(refund.querySelector('a')?.getAttribute('href')).toBe('/chats/refund');
    expect(refund.textContent).toContain('Waiting on you');
    expect(refund.textContent).toContain('I need your approval to refund it.');
    const hello = container.querySelector('[data-chat="hello"]') as HTMLElement;
    expect(hello.textContent).toContain('Done');
  });

  test('keeps the day bands: Today and a band for the earlier day, with the zone named once', async () => {
    serve();
    landAt('/chats');

    const { container } = mount();
    await waitFor(() => expect(container.querySelectorAll('[data-chat]')).toHaveLength(2));

    const text = container.textContent ?? '';
    expect(text).toContain('Today');
    expect(text).toContain(dateLine(NOW - 48 * HOUR, viewerTimeZone()));
    expect(text).toContain(zoneLabel(NOW, viewerTimeZone()));
    expect(text.split(zoneLabel(NOW, viewerTimeZone()))).toHaveLength(2);
  });

  test('keeps the Archived chats entry at the end of the list, and opens the archived view in the same pane', async () => {
    serve(true);
    landAt('/chats');

    const { container, findByRole } = mount();
    await waitFor(() => expect(container.querySelectorAll('[data-chat]')).toHaveLength(2));
    const entry = await waitFor(() => {
      const found = container.querySelector<HTMLElement>('[data-cinder-conversation-entry]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(entry.textContent).toContain('Archived chats');
    expect(entry.querySelector('a')?.getAttribute('href')).toContain('view=archived');

    await fireEvent.click(entry.querySelector('a') as HTMLAnchorElement);

    await findByRole('heading', { name: 'Archived chats' });
    expect(router.current.search.get('view')).toBe('archived');
  });

  test('draws no Archived chats entry while no chat is archived', async () => {
    serve(false);
    landAt('/chats');

    const { container } = mount();
    await waitFor(() => expect(container.querySelectorAll('[data-chat]')).toHaveLength(2));

    expect(container.querySelector('[data-cinder-conversation-entry]')).toBeNull();
  });
});
