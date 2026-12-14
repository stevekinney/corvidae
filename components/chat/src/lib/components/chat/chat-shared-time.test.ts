/**
 * A time is said once only where it stays visible: a reply drops its own when the next reply of the
 * turn says the same minute, and the person's message never gives its time away to narration, which
 * draws none.
 */

/// <reference lib="dom" />
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';
import {
  appendAssistantMessage,
  appendToolCall,
  appendToolResult,
  appendUserMessage,
  createConversationHistory,
} from './builders.ts';

setupHappyDom();

class TestResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
const originalResizeObserver = globalThis.ResizeObserver;
globalThis.ResizeObserver = TestResizeObserver;

class TestIntersectionObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}
const originalIntersectionObserver = globalThis.IntersectionObserver;
globalThis.IntersectionObserver =
  TestIntersectionObserver as unknown as typeof IntersectionObserver;
afterAll(() => {
  globalThis.ResizeObserver = originalResizeObserver;
  globalThis.IntersectionObserver = originalIntersectionObserver;
});

const { render, cleanup } = await import('@testing-library/svelte');
const { default: Chat } = await import('./chat.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

let identifier = 0;
const environment = {
  now: () => '2026-11-02T15:52:00.000Z',
  randomId: () => `shared-time-${(identifier += 1)}`,
};

describe('a time shared by messages of one minute', () => {
  test('stays on the person’s message and on the last reply that draws one', async () => {
    let conversation = createConversationHistory({ id: 'shared-time' }, environment);
    conversation = appendUserMessage(conversation, 'Check the batch.', undefined, environment);
    conversation = appendAssistantMessage(conversation, 'Checking.', undefined, environment);
    conversation = appendToolCall(
      conversation,
      { id: 'call-1', name: 'lookup-order', arguments: {} },
      undefined,
      environment,
    );
    conversation = appendToolResult(
      conversation,
      { callId: 'call-1', outcome: 'success', content: 'Shipped' },
      undefined,
      environment,
    );
    conversation = appendAssistantMessage(conversation, 'It shipped.', undefined, environment);
    conversation = appendAssistantMessage(conversation, 'Nothing else.', undefined, environment);

    const { container } = render(Chat, {
      id: 'shared-time',
      conversation,
      variant: 'transcript',
    });
    await tick();

    const timesIn = (words: string): number =>
      [...container.querySelectorAll('.chat-message-wrapper')]
        .find((message) => message.textContent?.includes(words))!
        .querySelectorAll('time').length;
    expect(timesIn('Check the batch.')).toBe(1);
    expect(timesIn('It shipped.')).toBe(0);
    expect(timesIn('Nothing else.')).toBe(1);
  });
});
