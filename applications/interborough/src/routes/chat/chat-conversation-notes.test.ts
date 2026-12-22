/**
 * The lines a run leaves under a chat's messages, on the conversation page: what a reloaded chat
 * says of its last run, what it stored, and what a live run announced, with a link that opens its
 * page inside the application.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import { bureau, CONTEXT, landAt, typeInComposer } from '~/src/lib/route-component.test-support.ts';
import ChatConversation from './chat-conversation.svelte';

let restore: (() => void) | undefined;
afterEach(() => {
  cleanup();
  restore?.();
  restore = undefined;
});

const mount = (props: Record<string, unknown>) =>
  render(QueryPage, { props: { page: ChatConversation, pageProps: props } } as never);

const sse = (events: readonly unknown[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });

const task = {
  id: 'task-1',
  contextId: 'session-1',
  agentName: 'assistant',
  owner: 'owner',
  actor: null,
  kind: 'chat',
  origin: { kind: 'chat' },
  status: 'failed',
  finishReason: 'budget-exceeded',
  statusMessage: 'Budget exceeded: max calls 1',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:01.000Z',
  cleanup: null,
  openWaits: [],
};

describe('a chat opened again', () => {
  const messages = [
    { id: 'u1', role: 'user', content: 'Remember my name' },
    {
      id: 'a1',
      role: 'assistant',
      content: 'Saving it.',
      toolCalls: [
        { id: 'call-1', type: 'function', function: { name: 'memory_store', arguments: '{}' } },
      ],
    },
    {
      id: 'tool-1',
      role: 'tool',
      toolCallId: 'call-1',
      content: JSON.stringify({
        stored: true,
        id: 'rec-1',
        collection: 'preferences',
        memoryClass: 'semantic',
      }),
    },
    { id: 'a2', role: 'assistant', content: 'Saved.' },
  ];

  function open(ended: Partial<typeof task> = {}) {
    restore = bureau(
      {
        'bureau.contexts.get': () => CONTEXT,
        'bureau.tasks.list': () => ({ tasks: [{ ...task, ...ended }], nextPageToken: null }),
      },
      (url) => {
        if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages });
        if (url.includes('/threads/')) {
          return sse([{ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' }]);
        }
        return undefined;
      },
    ).restore;
    landAt('/chats/session-1');
    return mount({ sessionId: 'session-1', title: 'Plan the week', agentName: 'assistant' });
  }

  test('says why its last run failed and offers its recovery', async () => {
    const { findByRole, findByText } = open();

    // The current turn owns a failed outcome and its recovery; historical stop notes remain
    // separate transcript records.
    const reason = await findByText(/budget exceeded: max calls 1/i);
    const line = reason.closest('.chat-turn-outcome[data-kind="failed"]');
    expect(line).not.toBeNull();
    expect(line?.textContent).toContain('The reply stopped partway');
    expect(await findByRole('button', { name: 'Retry' })).not.toBeNull();
  });

  test('offers Retry, and no new sign-in, when the plan could only not be checked just then', async () => {
    const message = 'Your ChatGPT plan could not be checked just now. Try again.';
    const { container } = open({ finishReason: 'error', statusMessage: message });
    const buttons = () =>
      Array.from(container.querySelectorAll('button'), (button) => button.textContent.trim());
    // The DOM is read directly: a failed query prints the whole document, which takes minutes here.
    await waitUntil(() => container.textContent.includes(message));

    expect(buttons()).toContain('Retry');
    expect(buttons()).not.toContain('Sign in again');
  });

  test('says what the agent remembered, and the link opens its memory without leaving the app', async () => {
    const { findByText, container } = open();

    await findByText('Remembered');
    const link = container.querySelector<HTMLAnchorElement>('a[data-chat-note-link]');
    expect(link?.getAttribute('href')).toBe('/agents/assistant/memory');

    await fireEvent.click(link!);

    expect(window.location.pathname).toBe('/agents/assistant/memory');
  });
});

describe('a live run that only called a tool', () => {
  test('says when it will continue, with the tools it used', async () => {
    restore = bureau(
      {
        'bureau.agents.list': () => ({ agents: [] }),
        'bureau.contexts.get': () => ({ ...CONTEXT, id: 'thread-1' }),
      },
      (url, init) => {
        if (!url.includes('/ag-ui/agents/')) return undefined;
        const body = typeof init?.body === 'string' ? init.body : '{}';
        const input: { threadId: string; runId: string } = JSON.parse(body);
        return sse([
          { type: 'RUN_STARTED', threadId: input.threadId, runId: input.runId },
          {
            type: 'TOOL_CALL_START',
            toolCallId: 'c1',
            toolCallName: 'wait',
            parentMessageId: 's1',
          },
          { type: 'TOOL_CALL_ARGS', toolCallId: 'c1', delta: '{}' },
          { type: 'TOOL_CALL_END', toolCallId: 'c1' },
          {
            type: 'TOOL_CALL_RESULT',
            messageId: 'r1',
            toolCallId: 'c1',
            content: 'parked',
            role: 'tool',
          },
          {
            type: 'CUSTOM',
            name: 'bureau.wakeup-scheduled',
            value: {
              runId: 'native',
              duration: '6h',
              note: 'check the deploy',
              wakeAt: 1_900_000_000_000,
            },
          },
          {
            type: 'CUSTOM',
            name: 'bureau.child-run-started',
            value: { parentRunId: 'native', childRunId: 'child-1', childAgentName: 'researcher' },
          },
          {
            type: 'RUN_FINISHED',
            threadId: input.threadId,
            runId: input.runId,
            outcome: { type: 'success' },
          },
        ]);
      },
    ).restore;
    landAt('/chats/new');
    const { container, findByText } = mount({
      sessionId: 'thread-1',
      title: null,
      agentName: 'assistant',
      isNew: true,
    });
    const box = await typeInComposer(container, 'Wait for the deploy');
    await fireEvent.keyDown(box, { key: 'Enter' });

    await findByText('Will continue at');
    expect(container.textContent).toContain('check the deploy');
    expect(container.querySelector('[data-kind="child-run"]')?.textContent).toContain('researcher');
  });
});
