/**
 * The conversation page's files (COR-2724): the managed assets a row carries are drawn by Chat's
 * `ChatMessageAssets` from the Bureau's content route, a row of only files has no empty bubble, and
 * a file the person sent is not also drawn as text.
 */
import { cleanup, render, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import { createQueryClient } from '~/src/lib/query.ts';
import { bureau, CONTEXT, landAt } from '~/src/lib/route-component.test-support.ts';
import ChatConversation from './chat-conversation.svelte';

let restore: (() => void) | undefined;
afterEach(() => {
  cleanup();
  restore?.();
  restore = undefined;
});

const bureauFile = (type: string, id: string, mimeType: string) => ({
  type,
  source: { type: 'file', value: id, provider: 'bureau', mimeType },
});

const TURNS = [
  {
    id: 'u1',
    role: 'user',
    content: [
      { type: 'text', text: 'Here is the screenshot.' },
      bureauFile('image', 'pic-1', 'image/png'),
    ],
  },
  { id: 'u2', role: 'user', content: [bureauFile('document', 'doc-1', 'application/pdf')] },
  {
    id: 'a1',
    role: 'assistant',
    content: 'Got both.',
    metadata: {
      'bureau:assetParts': [{ index: 1, assetId: 'clip-1', mediaType: 'audio/mpeg' }],
    },
  },
];

function open() {
  const served = bureau({ 'bureau.contexts.get': () => CONTEXT }, (url) => {
    if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages: TURNS });
    if (url.includes('/threads/')) {
      return new Response(
        `data: ${JSON.stringify({ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' })}\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    }
    return undefined;
  });
  restore = served.restore;
  landAt('/chats/session-1');
  return render(QueryPage, {
    props: {
      page: ChatConversation,
      pageProps: { sessionId: 'session-1', title: 'Plan the week', agentName: 'assistant' },
      client: createQueryClient(),
    },
  } as never);
}

describe('the files on a row', () => {
  test('are Chat’s file rows at the Bureau’s content route, one list under each row', async () => {
    const { container } = open();
    await waitFor(() =>
      expect(container.querySelectorAll('ul.chat-message-assets')).toHaveLength(3),
    );

    const lists = [...container.querySelectorAll('ul.chat-message-assets')].map((list) => ({
      role: list.getAttribute('data-role'),
      kinds: [...list.querySelectorAll('li.chat-message-asset')].map((item) =>
        item.getAttribute('data-kind'),
      ),
    }));
    expect(lists).toEqual([
      { role: 'user', kinds: ['image'] },
      { role: 'user', kinds: ['file'] },
      { role: 'assistant', kinds: ['audio'] },
    ]);
    expect(container.querySelector('li[data-kind="image"] img')?.getAttribute('src')).toBe(
      '/bureau/assets/pic-1/content',
    );
    expect(container.querySelector('li[data-kind="file"] a')?.getAttribute('href')).toBe(
      '/bureau/assets/doc-1/content',
    );
    expect(container.querySelector('li[data-kind="audio"] audio')?.getAttribute('src')).toBe(
      '/bureau/assets/clip-1/content',
    );
  });

  test('a row of only files draws no message bubble, and no row names a file as text', async () => {
    const { container } = open();
    await waitFor(() =>
      expect(container.querySelectorAll('ul.chat-message-assets')).toHaveLength(3),
    );

    const bubbles = container.querySelectorAll('.chat-message-wrapper[data-role="user"]');
    expect(bubbles).toHaveLength(1);
    expect(bubbles[0]?.textContent).toContain('Here is the screenshot.');
    expect(container.textContent).not.toContain('doc-1');
  });
});
