/**
 * The header of the conversation list beside an open conversation (COR-2726): the title with the
 * host's action at the inline end, a search field, and the status segments with their counts. The
 * host owns what the search and the segments narrow.
 */

/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { createRawSnippet } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, fireEvent, cleanup } = await import('@testing-library/svelte');
const { default: ChatConversationListHeader } =
  await import('./chat-conversation-list-header.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const SEGMENTS = [
  { value: 'all', label: 'All', count: 4 },
  { value: 'waiting', label: 'Waiting on you', count: 2 },
  { value: 'done', label: 'Done', count: 'pending' as const },
];

function mount(props: Record<string, unknown> = {}) {
  return render(ChatConversationListHeader, {
    props: {
      title: 'Chats',
      headingLevel: 1,
      searchLabel: 'Search chats',
      segments: SEGMENTS,
      ...props,
    },
  });
}

describe('ChatConversationListHeader', () => {
  test('draws the title as a heading of the level it is given, with the host’s action', () => {
    const actions = createRawSnippet(() => ({
      render: () => '<a href="/chats/new">New chat</a>',
    }));
    const { getByRole } = mount({ actions });

    expect(getByRole('heading', { level: 1, name: 'Chats' })).not.toBeNull();
    expect(getByRole('link', { name: 'New chat' })).not.toBeNull();
  });

  test('draws a search field the host reads through its binding, and segments with their counts', async () => {
    const { getByRole, container } = mount();

    const field = getByRole('searchbox', { name: 'Search chats' }) as HTMLInputElement;
    await fireEvent.input(field, { target: { value: 'refund' } });
    expect(field.value).toBe('refund');
    expect(container.querySelector('[data-cinder-segment-value="waiting"]')?.textContent).toContain(
      '2',
    );
    expect(container.querySelector('[data-cinder-segment-value="all"]')?.textContent).toContain(
      'All',
    );
  });

  test('puts the segments in a block of their own, so the control reads its room from a parent with a box', () => {
    const { container } = mount();

    const control = container.querySelector('.cinder-segmented-control-container');
    const parent = control?.parentElement;
    expect(parent?.classList.contains('cinder-chat-conversation-list-header__segments')).toBe(true);
    expect(parent?.parentElement?.classList.contains('cinder-chat-conversation-list-header')).toBe(
      true,
    );
  });

  test('tells the host which segment was chosen', async () => {
    const chosen: string[] = [];
    const { container } = mount({ onSegmentChange: (value: string) => chosen.push(value) });

    await fireEvent.click(
      container.querySelector('[data-cinder-segment-value="waiting"]') as HTMLElement,
    );

    expect(chosen).toEqual(['waiting']);
  });

  test('leaves out the search and the segments over nothing, and the segments alone when they do not fit', () => {
    const none = mount({ searchVisible: false });
    expect(none.queryByRole('searchbox')).toBeNull();
    expect(none.container.querySelector('[data-cinder-segment-value]')).toBeNull();
    cleanup();

    const narrow = mount({ segmentsVisible: false });
    expect(narrow.queryByRole('searchbox')).not.toBeNull();
    expect(narrow.container.querySelector('[data-cinder-segment-value]')).toBeNull();
  });

  test('draws what goes above the title, such as the way back out of a view', () => {
    const before = createRawSnippet(() => ({
      render: () => '<a href="/chats" data-testid="back">Chats</a>',
    }));
    const { getByTestId, getByRole } = mount({ before, title: 'Archived chats' });

    expect(getByTestId('back')).not.toBeNull();
    expect(getByRole('heading', { name: 'Archived chats' })).not.toBeNull();
  });
});
