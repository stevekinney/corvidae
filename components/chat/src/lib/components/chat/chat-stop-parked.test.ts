/** The optional parked-approval stop capability keeps a non-streaming run honest in Chat. */

/// <reference lib="dom" />
import { afterAll, afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import {
  appendToolCall,
  appendToolResult,
  appendUserMessage,
  createConversationHistory,
} from './builders.ts';
import type { ConversationHistory } from './conversation-model.ts';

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

const { render, fireEvent, cleanup } = await import('@testing-library/svelte');
const { default: Chat } = await import('./chat.svelte');
const { composerEditor } = await import('./input/rich-composer-test-support.ts');
const { typeInto } = await import('@lostgradient/testing/content-editable');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function approvalConversation(id: string): ConversationHistory {
  return appendToolResult(
    appendToolCall(appendUserMessage(createConversationHistory({ id }), 'refund it'), {
      id: 'call',
      name: 'issue-refund',
      arguments: { orderId: '4471' },
    }),
    {
      callId: 'call',
      outcome: 'action_required',
      content: null,
      action: {
        type: 'approval',
        message: 'Run issue-refund for $42.10?',
        risk: 'medium',
        operation: { kind: 'other', argsPreview: { orderId: '4471' } },
        policyVersion: 'test-policy',
        idempotencyKey: 'test-approval',
      },
    },
  );
}

describe('Chat parked approval stop', () => {
  test('shows Stop and calls the parked-approval callback once without a stream', async () => {
    const stops: string[] = [];
    const { container } = render(Chat, {
      id: 'chat-stop-parked',
      conversation: approvalConversation('stop-parked'),
      onStopParkedApproval: () => {
        stops.push('stopped');
      },
    });

    const stop = container.querySelector<HTMLButtonElement>('button[aria-label="Stop generating"]');
    expect(stop).not.toBeNull();
    expect(container.querySelector('button[aria-label="Send message"]')).toBeNull();

    await fireEvent.click(stop!);

    expect(stops).toEqual(['stopped']);
  });

  test('keeps the approval Queue control when the parked-approval capability is absent', async () => {
    const { container } = render(Chat, {
      id: 'chat-stop-parked-default',
      conversation: approvalConversation('stop-parked-default'),
    });
    await typeInto(await composerEditor(container), 'Add this after approval.');

    expect(container.querySelector('button[aria-label="Stop generating"]')).toBeNull();
    expect(container.querySelector('button[aria-label="Queue message"]')).not.toBeNull();
  });
});
