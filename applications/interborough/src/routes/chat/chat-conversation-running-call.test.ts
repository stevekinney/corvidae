/**
 * A tool call that is still running (COR-2016, design row 21q): its row says it is running and its
 * clock keeps counting while the call has no answer, so the panel's "Running, 0.0s" moves on.
 */
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, expect, jest, test } from 'bun:test';

import { replaceTextIn } from '@lostgradient/testing/content-editable';
import { settle, until } from '~/src/lib/fake-timers.test-support.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import { bureau, CONTEXT, landAt, loadedComposer } from '~/src/lib/route-component.test-support.ts';
import ChatConversation from './chat-conversation.svelte';

let restore: (() => void) | undefined;
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  restore?.();
  restore = undefined;
});

/** A run that starts a call and never answers it: its stream stays open. */
function slowRun(url: string, init?: RequestInit): Response | undefined {
  if (url.endsWith('/messages')) return Response.json({ threadId: 'session-1', messages: [] });
  if (url.includes('/threads/')) {
    return new Response(
      `data: ${JSON.stringify({ type: 'RUN_ERROR', message: 'none', code: 'RUN_NOT_FOUND' })}\n\n`,
      { headers: { 'content-type': 'text/event-stream' } },
    );
  }
  if (!url.includes('/agents/')) return undefined;
  const input: { runId: string } = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
  const frames = [
    { type: 'RUN_STARTED', threadId: 'session-1', runId: input.runId },
    { type: 'TOOL_CALL_START', toolCallId: 'call-slow', toolCallName: 'lookup-order' },
    { type: 'TOOL_CALL_ARGS', toolCallId: 'call-slow', delta: '{"orderId":"4471"}' },
    { type: 'TOOL_CALL_END', toolCallId: 'call-slow' },
  ];
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const frame of frames) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`));
        }
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

test('a running call’s clock keeps counting while it has no answer', async () => {
  restore = bureau(
    { 'bureau.contexts.get': () => CONTEXT, 'bureau.reviews.list': () => ({ reviews: [] }) },
    slowRun,
  ).restore;
  landAt('/chats/session-1');
  jest.useFakeTimers();
  const { container } = render(QueryPage, {
    props: {
      page: ChatConversation,
      pageProps: { sessionId: 'session-1', title: 'Plan the week', agentName: 'assistant' },
    },
  } as never);
  const box = await loadedComposer(container);
  await replaceTextIn(box, 'Look up 4471');
  await fireEvent.keyDown(box, { key: 'Enter' });
  // R1: the step under way reads in the group's header, in the present tense, with how long it has
  // run, and that time moves on while the call has no answer.
  await until(() =>
    expect(container.querySelector('.chat-tool-call-running')?.textContent).toContain(
      'Using Lookup order 4471',
    ),
  );
  await until(() =>
    expect(container.querySelector('.chat-tool-call-summary [data-elapsed]')).not.toBeNull(),
  );
  const before = container.querySelector('.chat-tool-call-summary [data-elapsed]')?.textContent;

  jest.advanceTimersByTime(5_000);
  await settle(4);

  expect(container.querySelector('.chat-tool-call-summary [data-elapsed]')?.textContent).not.toBe(
    before,
  );
});
