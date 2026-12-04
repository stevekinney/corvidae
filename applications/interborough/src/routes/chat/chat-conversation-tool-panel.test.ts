/**
 * The panel of a failed call (COR-2016, design rows 21q and 21o; COR-2023, COR-2723): Chat draws the
 * turn's steps, and a step the page opens in its own panel (a failed call, or one with a plugin
 * panel) is chosen through the callback the page hands Chat. The panel opens beside the
 * transcript with what the call was given and what went wrong, choosing the row again or closing
 * the panel puts it away, and closing hands focus back to the row. An ordinary step opens in its row.
 */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import { bureau, CONTEXT, landAt } from '~/src/lib/route-component.test-support.ts';
import ChatToasts from '~/src/lib/toast-page.test-harness.svelte';
import ChatConversation from './chat-conversation.svelte';

let restore: (() => void) | undefined;
afterEach(() => {
  cleanup();
  restore?.();
  restore = undefined;
});

const sse = (events: readonly unknown[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });

const call = (id: string, name: string, args: string) => ({
  id: `assistant-${id}`,
  role: 'assistant',
  toolCalls: [{ id, type: 'function', function: { name, arguments: args } }],
});

/** A thread that looks an order up, fails to send an email, and replies. */
const THREAD = [
  { id: 'user-1', role: 'user', content: 'Look up 4471' },
  call('call-lookup', 'lookup-order', '{"orderId":"4471"}'),
  { id: 'tool-lookup', role: 'tool', toolCallId: 'call-lookup', content: '{"total":"$42.00"}' },
  call('call-missing', 'send-email', '{"to":"maya@example.com","template":"refund-notice"}'),
  {
    id: 'tool-missing',
    role: 'tool',
    toolCallId: 'call-missing',
    content: 'No reply from mail.example.com after 10s',
    metadata: {
      'conversationalist:toolResult': {
        outcome: 'error',
        content: 'No reply from mail.example.com after 10s',
        error: {
          message: 'No reply from mail.example.com after 10s',
          code: 'smtp-timeout',
          category: 'timeout',
          retryable: true,
        },
      },
    },
  },
  { id: 'assistant-done', role: 'assistant', content: 'The email did not go out.' },
];

async function opened() {
  restore = bureau(
    { 'bureau.contexts.get': () => CONTEXT, 'bureau.reviews.list': () => ({ reviews: [] }) },
    (url) => {
      if (url.endsWith('/messages'))
        return Response.json({ threadId: 'session-1', messages: THREAD });
      if (url.includes('/threads/')) {
        return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
      }
      return undefined;
    },
  ).restore;
  landAt('/chats/session-1');
  const view = render(ChatToasts, {
    props: {
      page: ChatConversation,
      pageProps: { sessionId: 'session-1', title: 'Plan the week', agentName: 'assistant' },
    },
  } as never);
  const row = await waitFor(() => {
    const found = view.container.querySelector<HTMLElement>(
      '[data-cinder-tool-call-row="call-missing"]',
    );
    expect(found).not.toBeNull();
    return found as HTMLElement;
  });
  return { ...view, row };
}

describe('a failed call’s side panel', () => {
  test('opens on the chosen row with what the call was given and what went wrong, and chosen again puts it away', async () => {
    const { container, row } = await opened();
    expect(container.querySelector('.ib-chat-panel')).toBeNull();

    await fireEvent.click(row);
    await waitFor(() => expect(container.querySelector('.ib-chat-panel')).not.toBeNull());
    const panel = container.querySelector('.ib-chat-panel');
    expect(panel?.textContent).toContain('Send email');
    expect(panel?.textContent).toContain('maya@example.com');
    expect(panel?.textContent).toContain('No reply from mail.example.com after 10s');
    expect(row.getAttribute('aria-pressed')).toBe('true');
    // The panel says where the call stands among the turn’s calls.
    expect(panel?.textContent).toContain('call 2 of 2');

    await fireEvent.click(row);
    await waitFor(() => expect(container.querySelector('.ib-chat-panel') === null).toBe(true));
  });

  test('closing it hands focus back to the row that opened it', async () => {
    const { container, row } = await opened();

    await fireEvent.click(row);
    await waitFor(() => expect(container.querySelector('.ib-chat-panel')).not.toBeNull());
    // Narrow, the panel is a drawer; docked, it is an aside with its own close button.
    const close = document.querySelector<HTMLElement>(
      '.cinder-drawer__close, [aria-label="Close panel"]',
    );
    if (close === null) throw new Error('The panel has no close button.');
    await fireEvent.click(close);

    await waitFor(() => expect(container.querySelector('.ib-chat-panel') === null).toBe(true));
    await waitFor(() => expect(document.activeElement === row).toBe(true));
  });

  test('an ordinary step opens its payload in its own row, not in the panel', async () => {
    const { container } = await opened();
    const lookup = container.querySelector<HTMLElement>(
      '[data-cinder-tool-call-row="call-lookup"]',
    )!;

    await fireEvent.click(lookup);
    await waitFor(() => expect(lookup.getAttribute('aria-expanded')).toBe('true'));
    expect(container.querySelector('.ib-chat-panel')).toBeNull();
  });
});
