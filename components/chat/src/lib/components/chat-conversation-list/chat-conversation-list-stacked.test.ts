/**
 * The stacked presentation of the conversation list (COR-2726): the list a host draws beside an open
 * conversation. Each row is a link with its status word and time, rows sit under the host's day
 * bands in the order it gives them, a plain click opens the row without leaving the application and
 * a modified click is the browser's, the list owns its loading and failing states, the host's own
 * empty state stands in when nothing is listed, load-more pages the list, and one more row can lead
 * somewhere else (the archived conversations). Interborough's `/chats` tests pin the same through
 * the real route.
 */

/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { createRawSnippet } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';
import type { ConversationSummary } from './conversation-summary.ts';

setupHappyDom();

const { render, fireEvent, cleanup, waitFor } = await import('@testing-library/svelte');
const { default: ChatConversationList } = await import('./chat-conversation-list.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function summary(
  overrides: Partial<ConversationSummary> & Pick<ConversationSummary, 'id'>,
): ConversationSummary {
  const { id, ...rest } = overrides;
  return {
    id,
    title: rest.title ?? id,
    status: 'active',
    messageCount: 0,
    unreadCount: 0,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    participantNames: [],
    ...rest,
  };
}

const ROWS: ConversationSummary[] = [
  summary({
    id: 'refund',
    title: 'Refund order 4471',
    lastMessageText: 'I need your approval to refund it.',
    updatedAt: '2026-06-02T09:30:00.000Z',
    href: '/chats/refund',
    statusWord: 'Waiting on you',
    agent: { id: 'tool-runner', name: 'Tool runner' },
  }),
  summary({
    id: 'hello',
    title: 'Say hello',
    lastMessageText: 'Hello! How can I help?',
    updatedAt: '2026-06-01T09:30:00.000Z',
    href: '/chats/hello',
    statusWord: 'Done',
    agent: { id: 'assistant', name: 'Assistant' },
  }),
];

function stacked(props: Record<string, unknown> = {}) {
  return render(ChatConversationList, {
    props: {
      conversations: ROWS,
      presentation: 'stacked',
      order: 'given',
      ariaLabel: 'Chats',
      ...props,
    },
  });
}

describe('ChatConversationList, stacked', () => {
  test('draws each conversation as a link row with its status word, time and latest message', () => {
    const { container, getByRole } = stacked({
      formatTime: (row: ConversationSummary) => (row.id === 'refund' ? '9:30 AM' : '9:31 AM'),
    });

    expect(getByRole('list', { name: 'Chats' })).not.toBeNull();
    const refund = container.querySelector('[data-chat="refund"]');
    expect(refund?.querySelector('a')?.getAttribute('href')).toBe('/chats/refund');
    expect(refund?.textContent).toContain('Refund order 4471');
    expect(refund?.textContent).toContain('Waiting on you');
    expect(refund?.querySelector('time')?.getAttribute('datetime')).toBe(
      '2026-06-02T09:30:00.000Z',
    );
    expect(refund?.textContent).toContain('I need your approval to refund it.');
    expect(refund?.textContent).not.toContain('Tool runner');
  });

  test('keeps the order the host gives, where the default sorts newest first', () => {
    const oldestFirst = [...ROWS].reverse();
    const given = stacked({ conversations: oldestFirst });
    expect(
      [...given.container.querySelectorAll('[data-chat]')].map((row) =>
        row.getAttribute('data-chat'),
      ),
    ).toEqual(['hello', 'refund']);
    cleanup();

    const sorted = stacked({ conversations: oldestFirst, order: 'recent' });
    expect(
      [...sorted.container.querySelectorAll('[data-chat]')].map((row) =>
        row.getAttribute('data-chat'),
      ),
    ).toEqual(['refund', 'hello']);
  });

  test('names the agent before the latest message in a list wide enough for it', () => {
    const { container } = stacked({ agentVisible: true });

    expect(container.querySelector('[data-chat="refund"]')?.textContent).toContain(
      'Tool runner, I need your approval to refund it.',
    );
  });

  test('groups consecutive rows under the host’s bands, and says which row is first', () => {
    const firsts: string[] = [];
    const { container } = stacked({
      groupBy: (row: ConversationSummary, context: { first: boolean }) => {
        if (context.first) firsts.push(row.id);
        return row.id === 'refund'
          ? { key: 'today', label: 'Today', detail: 'Central time' }
          : { key: 'yesterday', label: 'Yesterday' };
      },
    });

    expect(firsts).toEqual(['refund']);
    expect(container.textContent).toContain('Today');
    expect(container.textContent).toContain('Central time');
    expect(container.textContent).toContain('Yesterday');
  });

  test('marks the open conversation selected', () => {
    const { container } = stacked({ activeConversationId: 'hello' });

    expect(container.querySelector('[data-chat="hello"]')?.outerHTML).toContain('aria-current');
    expect(container.querySelector('[data-chat="refund"]')?.outerHTML).not.toContain(
      'aria-current',
    );
  });

  test('opens a row on a plain click without following the link, and leaves a modified click to the browser', async () => {
    const opened: string[] = [];
    const { container } = stacked({ onSelectConversation: (id: string) => opened.push(id) });
    const link = container.querySelector<HTMLAnchorElement>('[data-chat="hello"] a[href]');
    if (link === null) throw new Error('The row has no link.');

    const plain = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(plain);
    expect(opened).toEqual(['hello']);
    expect(plain.defaultPrevented).toBe(true);

    for (const modifier of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey'] as const) {
      const event = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        button: 0,
        [modifier]: true,
      });
      link.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(opened).toEqual(['hello']);
  });

  test('shows skeleton rows while the list is read, and not the rows or the entry', () => {
    const { container } = stacked({
      status: 'loading',
      loadingLabel: 'Loading chats',
      entry: { label: 'Archived chats', href: '/chats?view=archived' },
    });

    expect(container.querySelector('[data-chat]')).toBeNull();
    expect(container.querySelector('[data-cinder-conversation-entry]')).toBeNull();
    expect(container.querySelector('.cinder-skeleton-group, .cinder-skeleton')).not.toBeNull();
  });

  test('says the read failed, with the host’s Try again, and not the rows or the entry', async () => {
    let retried = 0;
    const { container, getByRole } = stacked({
      status: 'failed',
      failure: {
        title: 'Chats could not be loaded',
        description: 'Try again.',
        props: { onRetry: () => (retried += 1) },
      },
      entry: { label: 'Archived chats', href: '/chats?view=archived' },
    });

    expect(container.textContent).toContain('Chats could not be loaded');
    expect(container.querySelector('[data-chat]')).toBeNull();
    expect(container.querySelector('[data-cinder-conversation-entry]')).toBeNull();
    await fireEvent.click(getByRole('button', { name: /try again|retry/i }));
    expect(retried).toBe(1);
  });

  test('draws the host’s empty state in place of the list, and the entry after it', () => {
    const empty = createRawSnippet(() => ({
      render: () => '<p data-testid="first-use">Start your first chat</p>',
    }));
    const { container } = stacked({
      conversations: [],
      empty,
      entry: { label: 'Archived chats', href: '/chats?view=archived' },
    });

    expect(container.querySelector('[data-testid="first-use"]')?.textContent).toBe(
      'Start your first chat',
    );
    expect(container.querySelector('[data-chat]')).toBeNull();
    expect(container.querySelector('[data-cinder-conversation-entry]')).not.toBeNull();
  });

  test('says there are none when the host gives no empty state', () => {
    const { container } = stacked({ conversations: [], emptyText: 'No chats' });

    expect(container.textContent).toContain('No chats');
  });

  test('pages with load more while there are more, and not at the end of the list', async () => {
    let loaded = 0;
    const { container, rerender } = stacked({
      hasMore: true,
      buttonLabel: 'Load more chats',
      endOfListMessage: '',
      onLoadMore: () => (loaded += 1),
    });

    const button = container.querySelector<HTMLButtonElement>('button');
    expect(button?.textContent).toContain('Load more chats');
    await fireEvent.click(button as HTMLButtonElement);
    await waitFor(() => expect(loaded).toBe(1));

    await rerender({ hasMore: false });
    expect(container.querySelector('button')).toBeNull();
  });

  test('leads to the archived conversations through its entry, and a plain click is the host’s', () => {
    const chosen: string[] = [];
    const { container } = stacked({
      entry: {
        label: 'Archived chats',
        href: '/chats?view=archived',
        onSelect: (event: MouseEvent) => {
          event.preventDefault();
          chosen.push('archived');
        },
      },
    });

    const entry = container.querySelector('[data-cinder-conversation-entry]');
    const link = entry?.querySelector<HTMLAnchorElement>('a[href]');
    expect(link?.getAttribute('href')).toBe('/chats?view=archived');
    expect(entry?.textContent).toContain('Archived chats');
    link?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    expect(chosen).toEqual(['archived']);
  });
});
