/**
 * What a host tells Chat about its tool calls and approvals (COR-2723): the status and words it
 * reads a call at, the clock its time ran on, a link to its answer, a panel under a finished call,
 * the card props it sets on an approval, and the groups a host's `row` leaves to Chat.
 */

/// <reference lib="dom" />
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { createRawSnippet, tick } from 'svelte';

import { setupHappyDom, stubPrototypeMethod } from '@lostgradient/testing';
import type { ChatAdapter } from './adapter/chat-adapter.ts';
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
const restoreScrollIntoView = stubPrototypeMethod(
  HTMLElement.prototype,
  'scrollIntoView',
  () => undefined,
);
afterAll(() => {
  globalThis.ResizeObserver = originalResizeObserver;
  globalThis.IntersectionObserver = originalIntersectionObserver;
  restoreScrollIntoView();
});

const { render, fireEvent, cleanup, getByRole, queryByRole } =
  await import('@testing-library/svelte');
const { default: Chat } = await import('./chat.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const textOf = (element: Element | null | undefined): string =>
  element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

const quiet: ChatAdapter = { sendMessage: async () => undefined };

function answered(id: string, callId = 'call-1'): ConversationHistory {
  return appendToolResult(
    appendToolCall(appendUserMessage(createConversationHistory({ id }), 'go'), {
      id: callId,
      name: 'create_workflow',
      arguments: { name: 'Morning briefing' },
    }),
    { callId, outcome: 'success', content: { id: 'morning' } },
  );
}

function waiting(id: string): ConversationHistory {
  return appendToolResult(
    appendToolCall(appendUserMessage(createConversationHistory({ id }), 'refund it'), {
      id: 'call-1',
      name: 'issue-refund',
      arguments: { orderId: '4471' },
    }),
    {
      callId: 'call-1',
      outcome: 'action_required',
      content: null,
      action: {
        type: 'approval',
        message: 'Refund order 4471?',
        risk: 'high',
        operation: { kind: 'command', command: 'refund --order 4471' },
        policyVersion: 'test-policy',
        idempotencyKey: 'approval-1',
      },
    },
  );
}

describe('Chat — what the host says of a call', () => {
  test('a host’s status, words, time and link replace what the messages alone say', async () => {
    const { container } = render(Chat, {
      id: 'host-facts',
      conversation: answered('host-facts'),
      adapter: quiet,
      toolCallHost: {
        facts: (callId) =>
          callId === 'call-1'
            ? {
                status: 'interrupted',
                resultLine: 'Interrupted, may have run',
                durationMilliseconds: 2_400,
                resultHref: '/workflows/morning',
              }
            : undefined,
      },
    });
    await tick();
    const item = container.querySelector('.chat-tool-call-item');

    expect(item?.getAttribute('data-cinder-tool-call-status')).toBe('interrupted');
    expect(textOf(item?.querySelector('.chat-tool-call-status'))).toBe('Interrupted');
    expect(textOf(item?.querySelector('.chat-tool-call-duration'))).toMatch(/^2(?:\.4)?s$/);
    // The call's answer is a page: the line is a link there, beside the row's own button.
    const link = item?.querySelector<HTMLAnchorElement>('a.chat-tool-call-result-link');
    expect(link?.getAttribute('href')).toBe('/workflows/morning');
    expect(textOf(link)).toBe('Interrupted, may have run');
  });

  test('the group’s time is the host’s when it reads the clock better than the sum', async () => {
    const { container } = render(Chat, {
      id: 'host-group-time',
      conversation: answered('host-group-time'),
      adapter: quiet,
      toolCallHost: {
        facts: () => ({ durationMilliseconds: 3_000 }),
        groupDuration: () => 1_000,
      },
    });
    await tick();

    expect(textOf(container.querySelector('.chat-tool-call-summary-duration'))).toBe('1s');
  });

  test('a call the host opens in its own panel hands the host its id, reads as pressed while open, and opens nothing in its row', async () => {
    const inspected: string[] = [];
    const { container, rerender } = render(Chat, {
      id: 'host-inspect',
      conversation: answered('host-inspect'),
      adapter: quiet,
      toolCallHost: {
        facts: () => ({ inspect: true, pinned: true }),
        onInspect: (callId) => inspected.push(callId),
      },
    });
    await tick();
    const row = container.querySelector<HTMLElement>('[data-cinder-tool-call-row="call-1"]')!;

    // A button with no fold of its own: an ordinary row is a fold's `<summary>`.
    expect(row.tagName).toBe('BUTTON');
    expect(row.closest('.chat-tool-call-fold')).toBeNull();
    expect(row.getAttribute('aria-pressed')).toBe('false');
    await fireEvent.click(row);
    expect(inspected).toEqual(['call-1']);
    await rerender({
      toolCallHost: {
        facts: () => ({ inspect: true, pinned: true }),
        onInspect: (callId: string) => inspected.push(callId),
        inspectedId: 'call-1',
      },
    });
    await tick();
    expect(row.getAttribute('aria-pressed')).toBe('true');
  });

  test('the host words every time its own way, on the rows and the group’s header', async () => {
    const { container } = render(Chat, {
      id: 'host-durations',
      conversation: answered('host-durations'),
      adapter: quiet,
      toolCallHost: {
        facts: () => ({ durationMilliseconds: 1_200 }),
        formatDuration: (milliseconds) => `${(milliseconds / 1000).toFixed(1)}s`,
      },
    });
    await tick();

    expect(textOf(container.querySelector('.chat-tool-call-duration'))).toBe('1.2s');
    expect(textOf(container.querySelector('.chat-tool-call-summary-duration'))).toBe('1.2s');
  });

  test('the host’s review control stands at the inline end of the card’s decision controls, with the call, a commit and whether controls are off', async () => {
    const seen: string[] = [];
    const review = createRawSnippet(
      (
        callId: () => string,
        commit: () => (decision: 'approve' | 'deny') => void,
        disabled: () => boolean,
      ) => ({
        render: () => {
          seen.push(`${callId()}:${String(disabled())}:${typeof commit()}`);
          return '<button type="button" data-testid="host-review">Review in deck</button>';
        },
      }),
    );
    const { container } = render(Chat, {
      id: 'host-review',
      conversation: waiting('host-review'),
      adapter: { ...quiet, resolveToolApproval: async () => undefined },
      toolCallHost: { decisionReview: review as never },
    });
    await tick();

    expect(
      container.querySelector('.cinder-approval-card [data-testid="host-review"]'),
    ).not.toBeNull();
    expect(seen[0]).toBe('call-1:false:function');
  });

  test('a panel the host draws under a finished call stands under its step', async () => {
    const panel = createRawSnippet(() => ({
      render: () => '<div data-testid="host-panel">Plugin result</div>',
    }));
    const { container } = render(Chat, {
      id: 'host-panel',
      conversation: answered('host-panel'),
      adapter: quiet,
      toolCallHost: { panel },
    });
    await tick();

    expect(textOf(container.querySelector('.chat-tool-call-item [data-testid="host-panel"]'))).toBe(
      'Plugin result',
    );
  });

  test('a call the host pins, or links to its answer, opens its group, so what is under its row is in view', async () => {
    const panel = createRawSnippet(() => ({
      render: () => '<div data-testid="pinned-panel">Plugin result</div>',
    }));
    const pinned = render(Chat, {
      id: 'host-pinned',
      conversation: answered('host-pinned'),
      adapter: quiet,
      toolCallHost: { panel, facts: () => ({ pinned: true }) },
    });
    await tick();
    const shown = pinned.container.querySelector('[data-testid="pinned-panel"]');
    expect(shown).not.toBeNull();
    expect(shown?.closest('[hidden]')).toBeNull();
    pinned.unmount();

    // Without it the group is closed, and what stands under a row is not drawn.
    const closed = render(Chat, {
      id: 'host-unpinned',
      conversation: answered('host-unpinned'),
      adapter: quiet,
      toolCallHost: { panel },
    });
    await tick();
    expect(
      closed.container.querySelector('[data-testid="pinned-panel"]')?.closest('[hidden]'),
    ).not.toBeNull();
  });

  test('Retry this step shows on a failed call unless the host says it cannot be retried', async () => {
    let conversation = appendUserMessage(createConversationHistory({ id: 'host-retry' }), 'go');
    conversation = appendToolResult(
      appendToolCall(conversation, { id: 'call-1', name: 'send_email', arguments: {} }),
      {
        callId: 'call-1',
        outcome: 'error',
        content: null,
        error: { message: 'No reply', code: 'timeout', category: 'timeout', retryable: true },
      },
    );
    const retried: string[] = [];
    const retryable = render(Chat, {
      id: 'host-retry-yes',
      conversation,
      adapter: quiet,
      onRetryStep: (callId) => retried.push(callId),
      toolCallHost: { facts: () => ({ retry: true }) },
    });
    await tick();
    await fireEvent.click(getByRole(retryable.container, 'button', { name: 'Retry this step' }));
    expect(retried).toEqual(['call-1']);
    retryable.unmount();

    const stale = render(Chat, {
      id: 'host-retry-no',
      conversation,
      adapter: quiet,
      onRetryStep: (callId) => retried.push(callId),
      toolCallHost: { facts: () => ({ retry: false }) },
    });
    await tick();
    expect(queryByRole(stale.container, 'button', { name: 'Retry this step' })).toBeNull();
    expect(queryByRole(stale.container, 'button', { name: 'Copy error' })).not.toBeNull();
  });
});

describe('Chat — a call that waits on the person', () => {
  test('is drawn with its status even in a group nobody opened: the actionable row is never folded away', async () => {
    const { container } = render(Chat, {
      id: 'waiting-row-visible',
      conversation: waiting('waiting-row-visible'),
      adapter: { ...quiet, resolveToolApproval: async () => undefined },
    });
    await tick();
    const row = container.querySelector<HTMLElement>('.chat-tool-call-row');

    expect(row).not.toBeNull();
    expect(row?.closest('[hidden]')).toBeNull();
    const status = row?.querySelector('.chat-tool-call-status');
    expect(textOf(status)).toBe('Waiting for approval');
    expect(status?.closest('[hidden]')).toBeNull();
  });

  test('a group of calls that all finished is still closed until its header is chosen', async () => {
    const { container } = render(Chat, {
      id: 'finished-group-closed',
      conversation: answered('finished-group-closed'),
      adapter: quiet,
    });
    await tick();

    expect(
      container.querySelector('.chat-tool-call-row')?.closest('[hidden]') ?? null,
    ).not.toBeNull();
  });
});

describe('Chat — what the host sets on an approval', () => {
  test('the grant it offers, the note under the card and a reason decisions are off are the card’s', async () => {
    const { container } = render(Chat, {
      id: 'host-approval',
      conversation: waiting('host-approval'),
      adapter: { ...quiet, resolveToolApproval: async () => undefined },
      toolCallHost: {
        approval: () => ({
          rememberScope: 'the rest of this chat',
          footnote: 'Tool runner continues once a provider is connected.',
          disabledReason: 'Approving is off until Interborough is reachable',
        }),
      },
    });
    await tick();
    const card = container.querySelector<HTMLElement>('.cinder-approval-card')!;

    expect(textOf(card)).toContain('Allow issue-refund for the rest of this chat');
    expect(textOf(card.querySelector('.cinder-approval-card__footnote'))).toBe(
      'Tool runner continues once a provider is connected.',
    );
    expect(textOf(card)).toContain('Approving is off until Interborough is reachable');
    expect(card.hasAttribute('data-chat-approval-open')).toBe(true);
  });

  test('the grant names the tool as a person does, never by its connector name (COR-2723 R7)', async () => {
    const { container } = render(Chat, {
      id: 'host-tool-label',
      conversation: waiting('host-tool-label'),
      adapter: { ...quiet, resolveToolApproval: async () => undefined },
      toolCallHost: {
        approval: () => ({ rememberScope: 'the rest of this chat', toolLabel: 'Issue refund' }),
      },
    });
    await tick();
    const card = container.querySelector<HTMLElement>('.cinder-approval-card')!;

    expect(textOf(card)).toContain('Allow Issue refund for the rest of this chat');
    expect(textOf(card)).not.toContain('Allow issue-refund');
  });

  test('an approval the host says nobody can answer reads Unavailable with its reason and no decision', async () => {
    const { container } = render(Chat, {
      id: 'host-unavailable',
      conversation: waiting('host-unavailable'),
      adapter: { ...quiet, resolveToolApproval: async () => undefined },
      toolCallHost: {
        approval: () => ({
          unavailable: true,
          unavailableReason: 'Smoke tester is unavailable, so this can’t be answered now.',
        }),
      },
    });
    await tick();
    const card = container.querySelector<HTMLElement>('.cinder-approval-card')!;

    expect(card.getAttribute('data-cinder-state')).toBe('unavailable');
    expect(textOf(card)).toContain('can’t be answered now');
    expect(queryByRole(card, 'button', { name: 'Approve' })).toBeNull();
    expect(queryByRole(card, 'button', { name: 'Deny' })).toBeNull();
  });

  test('an approval the host hides draws no card, waiting or decided', async () => {
    const { container } = render(Chat, {
      id: 'host-hidden',
      conversation: waiting('host-hidden'),
      adapter: { ...quiet, resolveToolApproval: async () => undefined },
      toolCallHost: { approval: () => ({ hidden: true }) },
    });
    await tick();

    expect(container.querySelector('.cinder-approval-card')).toBeNull();
    expect(container.querySelector('.chat-tool-call-item')).not.toBeNull();
  });

  test('a place the host names a decision was made is the receipt’s, with its link', async () => {
    const decided = appendToolResult(
      appendToolCall(appendUserMessage(createConversationHistory({ id: 'host-place' }), 'go'), {
        id: 'call-1',
        name: 'issue-refund',
        arguments: {},
      }),
      { callId: 'call-1', outcome: 'success', content: 'Refunded.' },
      {
        metadata: {
          approvalDecision: {
            decision: 'approve',
            decidedBy: 'owner',
            decidedAt: '2026-11-17T10:46:00.000Z',
          },
        },
      },
    );
    const { container } = render(Chat, {
      id: 'host-place',
      conversation: decided,
      adapter: quiet,
      currentPrincipal: 'owner',
      toolCallHost: {
        approval: () => ({ decidedIn: 'Reviews', decidedInHref: '/reviews?review=1' }),
      },
    });
    await tick();
    const link = container.querySelector<HTMLAnchorElement>('.cinder-approval-card a[href]');

    expect(link?.getAttribute('href')).toBe('/reviews?review=1');
    expect(textOf(container.querySelector('.cinder-approval-card'))).toContain(
      'Approved by you in Reviews',
    );
  });
});

describe('Chat — a host’s row and the groups of tool calls', () => {
  const row = createRawSnippet(() => ({ render: () => '<div data-testid="host-row"></div>' }));

  test('a row override ungroups the calls unless the host keeps the groups', async () => {
    const ungrouped = render(Chat, {
      id: 'row-ungrouped',
      conversation: answered('row-ungrouped'),
      adapter: quiet,
      row: createRawSnippet(() => ({ render: () => '<div data-testid="host-row">row</div>' })),
    });
    await tick();
    expect(ungrouped.container.querySelector('.chat-tool-call-timeline')).toBeNull();
    ungrouped.unmount();

    const grouped = render(Chat, {
      id: 'row-grouped',
      conversation: answered('row-grouped'),
      adapter: quiet,
      row,
      keepToolCallGroups: true,
    });
    await tick();
    expect(grouped.container.querySelector('.chat-tool-call-timeline')).not.toBeNull();
  });

  test('a call the host names as carrying its own content keeps its own row, which the host’s row sees', async () => {
    const { container } = render(Chat, {
      id: 'row-own-content',
      conversation: answered('row-own-content'),
      adapter: quiet,
      row,
      keepToolCallGroups: true,
      toolCallOwnContent: (message) => message.toolCall?.id === 'call-1',
    });
    await tick();

    // The call is no step of a group: it is a row of its own, which the host's row draws.
    expect(container.querySelector('.chat-tool-call-timeline')).toBeNull();
    expect(container.querySelector('[data-testid="host-row"]')).not.toBeNull();
  });
});

describe('Chat — a restrained host draws the timeline for a reader (COR-2723)', () => {
  test('a waiting step names the tool once: no connector slug, and its status is a badge', async () => {
    const { container } = render(Chat, {
      id: 'restrained-waiting',
      conversation: waiting('restrained-waiting'),
      adapter: {
        ...quiet,
        resolveToolApproval: async () => undefined,
        describeToolCall: () => ({ verb: 'Using', detail: 'Issue refund 4471', tense: 'present' }),
      },
      toolCallHost: { restrained: true },
    });
    await tick();
    const row = container.querySelector<HTMLElement>('.chat-tool-call-row');

    // The connector's name stays in the row's text, never drawn and never read: it is hidden
    // from the accessible name, which is the human sentence alone.
    expect(row?.querySelector('code.chat-tool-call-name')?.getAttribute('aria-hidden')).toBe(
      'true',
    );
    expect(
      row?.querySelector('code.chat-tool-call-name')?.classList.contains('cinder-sr-only'),
    ).toBe(true);
    expect(row?.querySelector('.chat-tool-call-status .cinder-badge')).not.toBeNull();
    expect(textOf(row?.querySelector('.chat-tool-call-status'))).toBe('Waiting for approval');
  });

  test('an open one-step group says its step once: the header holds the count and time, the row the words', async () => {
    const { container } = render(Chat, {
      id: 'restrained-open',
      conversation: answered('restrained-open'),
      adapter: quiet,
      toolCallHost: {
        restrained: true,
        facts: () => ({ durationMilliseconds: 800, pinned: true }),
      },
    });
    await tick();
    const header = textOf(container.querySelector('.chat-tool-call-toggle'));
    const row = container.querySelector<HTMLElement>('.chat-tool-call-row');

    expect(container.querySelector('.chat-tool-call-list')?.hasAttribute('hidden')).toBe(false);
    expect(header).toContain('1 step');
    expect(header).toContain('800ms');
    expect(textOf(row)).not.toContain('800ms');
    expect(row?.querySelector('.chat-tool-call-duration')).toBeNull();
  });

  test('a folded one-step group keeps what the step found on its header line', async () => {
    const { container } = render(Chat, {
      id: 'restrained-folded',
      conversation: answered('restrained-folded'),
      adapter: quiet,
      toolCallHost: {
        restrained: true,
        facts: () => ({ resultLine: '$42.00, delivered Monday' }),
      },
    });
    await tick();

    expect(container.querySelector('.chat-tool-call-list')?.hasAttribute('hidden')).toBe(true);
    expect(textOf(container.querySelector('.chat-tool-call-summary-result'))).toBe(
      '→ $42.00, delivered Monday',
    );
  });

  test('a failed call the host opens in a panel keeps only what went wrong in its row: no input, no second retry', async () => {
    const failed = appendToolResult(
      appendToolCall(
        appendUserMessage(createConversationHistory({ id: 'restrained-failed' }), 'go'),
        {
          id: 'call-1',
          name: 'send_email',
          arguments: { to: 'maya@example.com' },
        },
      ),
      {
        callId: 'call-1',
        outcome: 'error',
        content: 'No reply after 10s',
        error: {
          message: 'No reply after 10s',
          code: 'timeout',
          category: 'timeout',
          retryable: true,
        },
      },
    );
    const { container } = render(Chat, {
      id: 'restrained-failed',
      conversation: failed,
      adapter: quiet,
      onRetryStep: () => undefined,
      toolCallHost: {
        restrained: true,
        onInspect: () => undefined,
        facts: () => ({ inspect: true, retry: true }),
      },
    });
    await tick();

    expect(container.querySelector('.chat-tool-call-failure-summary')?.textContent).toContain(
      'No reply after 10s',
    );
    expect(container.querySelector('.chat-tool-call-payload')).toBeNull();
    expect(
      container.querySelector('.chat-tool-call-failure button[aria-label="Retry this step"]'),
    ).toBeNull();
  });

  test('a lone waiting step is said by its row while open and by its header once folded, and claims no time (COR-2978)', async () => {
    const { container } = render(Chat, {
      id: 'restrained-waiting-header',
      conversation: waiting('restrained-waiting-header'),
      adapter: { ...quiet, resolveToolApproval: async () => undefined },
      toolCallHost: { restrained: true, facts: () => ({ durationMilliseconds: 0 }) },
    });
    await tick();
    const header = container.querySelector('.chat-tool-call-summary');

    expect(textOf(header?.querySelector('.chat-tool-call-summary-count'))).toBe('1 step');
    expect(header?.querySelector('[data-problem]')).toBeNull();
    expect(header?.querySelector('.chat-tool-call-summary-duration')).toBeNull();
    // The row's badge says the status; the row states no time for a step that has run for none.
    expect(textOf(container.querySelector('.chat-tool-call-status'))).toBe('Waiting for approval');
    expect(container.querySelector('.chat-tool-call-row .chat-tool-call-duration')).toBeNull();

    // Folded, the row is out of view, so the header says it, in muted words.
    await fireEvent.click(container.querySelector('.chat-tool-call-toggle')!);
    const outcome = header?.querySelector('[data-problem]');
    expect(textOf(outcome)).toBe('1 waiting for approval');
    expect(outcome?.getAttribute('data-tone')).toBe('muted');
  });

  test('a finished step beside a waiting one: the header has the count, the outcome and the finished time (COR-2978)', async () => {
    const mixed = appendToolResult(
      appendToolCall(answered('restrained-mixed', 'call-0'), {
        id: 'call-1',
        name: 'issue-refund',
        arguments: { orderId: '4471' },
      }),
      {
        callId: 'call-1',
        outcome: 'action_required',
        content: null,
        action: {
          type: 'approval',
          message: 'Refund order 4471?',
          risk: 'high',
          operation: { kind: 'command', command: 'refund --order 4471' },
          policyVersion: 'test-policy',
          idempotencyKey: 'approval-mixed',
        },
      },
    );
    const { container } = render(Chat, {
      id: 'restrained-mixed',
      conversation: mixed,
      adapter: { ...quiet, resolveToolApproval: async () => undefined },
      toolCallHost: {
        restrained: true,
        facts: (callId) => ({ durationMilliseconds: callId === 'call-0' ? 800 : 0 }),
      },
    });
    await tick();
    const header = container.querySelector('.chat-tool-call-summary');

    expect(textOf(header?.querySelector('.chat-tool-call-summary-count'))).toBe('2 steps');
    expect(header?.querySelector('[data-problem]')).toBeNull();
    expect(textOf(header?.querySelector('.chat-tool-call-summary-duration'))).toBe('800ms');
    // The finished step is the only timed one, so the open group says its time once.
    expect(container.querySelector('.chat-tool-call-list')?.hasAttribute('hidden')).toBe(false);
    expect(container.querySelector('.chat-tool-call-row .chat-tool-call-duration')).toBeNull();
    // The approval card in the turn says it waits too; the folded header still counts it.
    await fireEvent.click(container.querySelector('.chat-tool-call-toggle')!);
    expect(textOf(header?.querySelector('[data-problem]'))).toBe('1 waiting for approval');
    expect(textOf(header?.querySelector('.chat-tool-call-summary-duration'))).toBe('800ms');
  });

  test('a present-tense row never reads Pending, whether or not anything is live (COR-2978)', async () => {
    const { container } = render(Chat, {
      id: 'restrained-not-live',
      conversation: appendToolCall(
        appendUserMessage(createConversationHistory({ id: 'restrained-not-live' }), 'go'),
        { id: 'call-1', name: 'lookup_order', arguments: { orderId: '4471' } },
      ),
      adapter: {
        ...quiet,
        describeToolCall: () => ({ verb: 'Using', detail: 'Lookup order 4471', tense: 'present' }),
      },
      toolCallHost: { restrained: true },
    });
    await tick();

    expect(container.querySelector('.chat-tool-call-row')).not.toBeNull();
    expect(container.querySelector('.chat-tool-call-row .chat-tool-call-status')).toBeNull();
  });

  test('a call approved elsewhere whose run resumes turns, with how long it has run (COR-2978)', async () => {
    const { container } = render(Chat, {
      id: 'restrained-resuming',
      conversation: waiting('restrained-resuming'),
      adapter: {
        ...quiet,
        describeToolCall: () => ({ verb: 'Using', detail: 'Issue refund 4471', tense: 'present' }),
      },
      streaming: true,
      toolCallHost: {
        restrained: true,
        facts: () => ({ status: 'approved', startedAt: Date.now() - 3_000 }),
      },
    });
    await tick();
    // The group is closed, so its header line is what says the step is under way.
    const header = container.querySelector('.chat-tool-call-summary');

    expect(header?.querySelector('.chat-tool-call-spinner')).not.toBeNull();
    expect(textOf(header?.querySelector('.chat-tool-call-summary-count'))).toBe('1 step');
    expect(textOf(header?.querySelector('[data-problem]'))).toBe('1 approved, resuming');
    expect(header?.querySelector('[data-elapsed]')).not.toBeNull();
    expect(container.querySelector('.chat-tool-call-row-spinner')).not.toBeNull();
  });

  test('a finished step keeps its time while the header counts a running one (COR-2978)', async () => {
    const running = appendToolCall(answered('restrained-two', 'call-0'), {
      id: 'call-1',
      name: 'lookup_order',
      arguments: { orderId: '4471' },
    });
    const { container } = render(Chat, {
      id: 'restrained-two',
      conversation: running,
      adapter: {
        ...quiet,
        describeToolCall: (call) =>
          call.id === 'call-1'
            ? { verb: 'Using', detail: 'Lookup order 4471', tense: 'present' }
            : { verb: 'Created', detail: 'workflow Morning briefing', tense: 'past' },
      },
      streaming: true,
      toolCallHost: {
        restrained: true,
        facts: (callId) =>
          callId === 'call-0'
            ? { durationMilliseconds: 800 }
            : { startedAt: Date.now() - 3_000, durationMilliseconds: 3_000 },
      },
    });
    await tick();

    expect(container.querySelector('.chat-tool-call-summary [data-elapsed]')).not.toBeNull();
    expect(
      textOf(
        container.querySelector('[data-cinder-tool-call-id="call-0"] .chat-tool-call-duration'),
      ),
    ).toBe('800ms');
    expect(
      container.querySelector('[data-cinder-tool-call-id="call-1"] .chat-tool-call-duration'),
    ).toBeNull();
  });

  test('a step that failed still opens its restrained group (COR-2978)', async () => {
    const { container } = render(Chat, {
      id: 'restrained-failed',
      conversation: answered('restrained-failed'),
      adapter: quiet,
      toolCallHost: { restrained: true, facts: () => ({ status: 'failed' }) },
    });
    await tick();

    expect(container.querySelector('.chat-tool-call-list')?.hasAttribute('hidden')).toBe(false);
  });

  test('a denial the host draws as a receipt keeps its group closed until opened (COR-2978)', async () => {
    const { container } = render(Chat, {
      id: 'restrained-denied',
      conversation: waiting('restrained-denied'),
      adapter: quiet,
      toolCallHost: {
        restrained: true,
        facts: () => ({
          status: 'denied',
          statusLabel: 'Denied by you 10:40 AM',
          resultLine: 'nothing refunded',
          durationMilliseconds: 100,
        }),
      },
    });
    await tick();

    expect(container.querySelector('.chat-tool-call-list')?.hasAttribute('hidden')).toBe(true);
    await fireEvent.click(container.querySelector('.chat-tool-call-toggle')!);
    expect(container.querySelector('.chat-tool-call-list')?.hasAttribute('hidden')).toBe(false);
    expect(textOf(container.querySelector('.chat-tool-call-item'))).toContain(
      'Denied by you 10:40 AM',
    );
    expect(textOf(container.querySelector('.chat-tool-call-item'))).toContain('nothing refunded');
    // One step: the header says its time, the row does not.
    expect(textOf(container.querySelector('.chat-tool-call-summary-duration'))).toBe('100ms');
    expect(container.querySelector('.chat-tool-call-duration')).toBeNull();
  });

  test('a denied approval has the neutral prohibition glyph, its action and only its recorded duration', async () => {
    const { container } = render(Chat, {
      id: 'denied-approval-row',
      conversation: waiting('denied-approval-row'),
      adapter: {
        ...quiet,
        describeToolCall: () => ({
          verb: 'Asked to use',
          detail: 'Issue refund 4471',
          tense: 'past',
        }),
      },
      toolCallHost: {
        restrained: true,
        facts: () => ({
          status: 'denied',
          statusLabel: 'Denied by you 10:40 AM',
          durationMilliseconds: 1_200,
        }),
        formatDuration: (milliseconds) => `${(milliseconds / 1_000).toFixed(1)}s`,
      },
    });
    await tick();

    const row = container.querySelector<HTMLElement>('[data-cinder-tool-call-status="denied"]');
    expect(row?.querySelector('.lucide-ban')).not.toBeNull();
    expect(row?.querySelector('.lucide-x')).toBeNull();
    expect(textOf(row)).toContain('Asked to use Issue refund 4471');
    expect(textOf(row)).toContain('Denied by you 10:40 AM');
    // One step: the recorded duration is said once, on the header.
    expect(textOf(container.querySelector('.chat-tool-call-summary-duration'))).toBe('1.2s');
    expect(row?.querySelector('.chat-tool-call-duration')).toBeNull();
    expect(
      row
        ?.querySelector('.chat-tool-call-status .cinder-badge')
        ?.getAttribute('data-cinder-variant'),
    ).toBe('neutral');
  });

  test('a step the host words as no longer waiting carries that as its badge, folded or open (R12)', async () => {
    const { container } = render(Chat, {
      id: 'restrained-lapsed',
      conversation: answered('restrained-lapsed'),
      adapter: quiet,
      toolCallHost: {
        restrained: true,
        facts: () => ({ status: 'expired', statusLabel: 'No longer waiting', resultLine: '' }),
      },
    });
    await tick();

    expect(textOf(container.querySelector('.chat-tool-call-status .cinder-badge'))).toBe(
      'No longer waiting',
    );
    expect(textOf(container.querySelector('.chat-tool-call-toggle'))).toContain(
      'No longer waiting',
    );
  });

  test('a step under way turns, with no Pending badge beside it saying the opposite (R4)', async () => {
    const running = appendToolCall(
      appendUserMessage(createConversationHistory({ id: 'restrained-running' }), 'go'),
      { id: 'call-1', name: 'lookup_order', arguments: { orderId: '4471' } },
    );
    const { container } = render(Chat, {
      id: 'restrained-running',
      conversation: running,
      adapter: {
        ...quiet,
        describeToolCall: () => ({ verb: 'Using', detail: 'Lookup order 4471', tense: 'present' }),
      },
      streaming: true,
      toolCallHost: { restrained: true, facts: () => ({ startedAt: Date.now() - 3_000 }) },
    });
    await tick();

    expect(container.querySelector('.chat-tool-call-row-spinner')).not.toBeNull();
    expect(container.querySelector('.chat-tool-call-row .chat-tool-call-status')).toBeNull();
  });

  test('a host that says a question waits keeps its group open until the person answers', async () => {
    const { container } = render(Chat, {
      id: 'restrained-question',
      conversation: answered('restrained-question'),
      adapter: quiet,
      toolCallHost: { restrained: true, facts: () => ({ status: 'waiting-input' }) },
    });
    await tick();

    expect(container.querySelector('.chat-tool-call-list')?.hasAttribute('hidden')).toBe(false);
    expect(textOf(container.querySelector('.chat-tool-call-status'))).toBe('Waiting for input');
  });
});
