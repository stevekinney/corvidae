/**
 * The transcript presentation of one message: plain replies, one muted line of time and actions, a
 * red icon and "Not sent" for a message that was not delivered, a dashed Queued bubble, and a run's
 * notes outside the bubble.
 */

/// <reference lib="dom" />
import { afterEach, describe, expect, mock, setSystemTime, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRawSnippet } from 'svelte';

import { keepMeridiemAttached } from '@lostgradient/cinder';
import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { fireEvent, render, cleanup } = await import('@testing-library/svelte');
const { default: ChatMessage } = await import('./chat-message.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const SENT_AT = '2026-11-02T16:45:00.000Z';

function message(overrides: Record<string, unknown> = {}) {
  return {
    id: 'm1',
    role: 'user',
    content: 'Also look up order 4398, the same carrier.',
    createdAt: SENT_AT,
    metadata: {},
    hidden: false,
    ...overrides,
  };
}

function mount(props: Record<string, unknown>) {
  return render(ChatMessage, {
    props: { presentation: 'transcript', message: message(), ...props },
  } as never);
}

describe('transcript presentation', () => {
  test('a message written in the same minute as the next draws no time, so the time is said once', () => {
    const shared = mount({ timeShared: true });
    expect(shared.container.querySelector('time')).toBeNull();
    // Its actions stay: only the repeated time goes.
    expect(shared.container.querySelector('.chat-message-line-actions')).not.toBeNull();
    cleanup();
    expect(mount({}).container.querySelector('time')).not.toBeNull();
  });

  test('passes message label overrides through to source controls', () => {
    const { getByRole } = mount({
      message: message({ role: 'assistant', content: 'See the policy.' }),
      sources: [{ label: 'Policy', url: 'https://example.com/policy' }],
      labels: {
        sources: 'Quellen',
        sourcesCount: (count: number) => `${count} Quellen`,
      },
    });

    expect(getByRole('button', { name: '1 Quellen' })).toBeTruthy();
  });

  test('a sent message puts its time next to named icon-only Copy and Quote actions', () => {
    const { container, getByRole } = mount({
      message: message({ role: 'assistant', content: 'Order 4398 is $27.25.' }),
      onQuote: () => undefined,
    });
    const line = container.querySelector('.chat-message-line');
    expect(line?.getAttribute('data-state')).toBe('sent');
    expect(line?.querySelector('time')).not.toBeNull();
    expect(getByRole('button', { name: 'Copy' }).textContent?.trim()).toBe('');
    expect(getByRole('button', { name: 'Quote message' }).textContent?.trim()).toBe('');
    // A reply is not a card: the role label is read but not drawn.
    expect(
      container.querySelector('[data-presentation="transcript"][data-role="assistant"]'),
    ).not.toBeNull();
  });

  test('an image-only message offers no Copy, in either presentation', () => {
    const imageOnly = message({
      content: [{ type: 'image', source: { kind: 'remote-url', url: 'chart.png' }, alt: 'Chart' }],
    });
    const transcript = mount({ message: imageOnly });
    expect(transcript.container.querySelector('.message-attachment')).not.toBeNull();
    expect(transcript.container.querySelector('.chat-message-copy')).toBeNull();
    cleanup();

    const bubble = mount({ message: imageOnly, presentation: 'default' });
    expect(bubble.container.querySelector('.message-attachment')).not.toBeNull();
    expect(bubble.container.querySelector('.chat-message-copy')).toBeNull();
    cleanup();

    // A message with text still copies.
    const withText = mount({
      message: message({
        content: [
          { type: 'text', text: 'Here is the chart.' },
          { type: 'image', source: { kind: 'remote-url', url: 'chart.png' }, alt: 'Chart' },
        ],
      }),
    });
    expect(withText.container.querySelector('.chat-message-copy')).not.toBeNull();
  });

  test('a message written today is stamped with its time of day, and one from another day with its date too', () => {
    setSystemTime(new Date('2026-11-02T17:00:00.000Z'));
    try {
      const today = mount({ message: message({ createdAt: SENT_AT }) });
      const todayText = today.container.querySelector('time')?.textContent ?? '';
      // One no-break space keeps the time and its AM or PM on one line.
      expect(todayText).toBe(
        keepMeridiemAttached(
          new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(
            new Date(SENT_AT),
          ),
        ),
      );
      expect(todayText).toMatch(/\d\u00a0[AP]M$/);
      cleanup();
      const earlier = '2026-10-29T16:04:00.000Z';
      const older = mount({ message: message({ createdAt: earlier }) });
      expect(older.container.querySelector('time')?.textContent).toBe(
        keepMeridiemAttached(
          new Intl.DateTimeFormat(undefined, {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
          }).format(new Date(earlier)),
        ),
      );
      expect(older.container.querySelector('time')?.getAttribute('datetime')).toBe(earlier);
    } finally {
      setSystemTime();
    }
  });

  test("a person's own message offers Copy and no Quote", () => {
    const { queryByRole } = mount({ onQuote: () => undefined });
    expect(queryByRole('button', { name: 'Copy' })).not.toBeNull();
    expect(queryByRole('button', { name: 'Quote message' })).toBeNull();
  });

  test('the line reads Copy, then the host model and Reply details, then Quote and Regenerate (16k)', () => {
    const { container } = mount({
      message: message({ role: 'assistant', content: 'Order 4398 is $27.25.' }),
      onQuote: () => undefined,
      onRegenerate: () => undefined,
      actions: createRawSnippet(() => ({
        render: () =>
          '<span><span class="model">Claude Sonnet 5.5</span><button type="button">Reply details</button></span>',
      })),
    });
    const labels = Array.from(
      container.querySelectorAll(
        '.chat-message-line-actions button, .chat-message-line-actions .model',
      ),
      (node) => node.getAttribute('aria-label') ?? node.textContent?.trim(),
    ).filter((text) => text);
    expect(labels).toEqual([
      'Copy',
      'Claude Sonnet 5.5',
      'Reply details',
      'Quote message',
      'Regenerate',
    ]);
  });

  test('a host Branch is ordered after Quote and Regenerate by its class', () => {
    const source = readFileSync(new URL('./chat-message.svelte', import.meta.url), 'utf8');
    expect(source).toMatch(
      /\.chat-message-line-actions\s*> :global\(\.cinder-tooltip-wrapper:has\(> \.cinder-chat-branch-action\)\) \{\s*order: 1;/,
    );
  });

  test('the host actions sit in the line between Copy and the other built-in ones', () => {
    const { container } = mount({
      message: message({ role: 'assistant', content: 'Order 4398 is $27.25.' }),
      onQuote: () => undefined,
      onRegenerate: () => undefined,
      actions: createRawSnippet(() => ({ render: () => '<button type="button">Branch</button>' })),
    });
    // Copy brings a hidden live region that says nothing until something is copied; leave it out.
    const labels = Array.from(
      container.querySelectorAll('.chat-message-line-actions button'),
      (node) => node.getAttribute('aria-label') ?? node.textContent?.trim(),
    ).filter((text) => text);
    // In the markup the host's snippet sits between Copy and the rest; its Branch is moved after
    // them by `order` (the previous test).
    expect(labels).toEqual(['Copy', 'Branch', 'Quote message', 'Regenerate']);
  });

  test('the line orders the time and three named icon-only actions with tooltips', () => {
    const { container } = mount({
      message: message({ role: 'assistant', content: 'Order 4398 is $27.25.' }),
      onQuote: () => undefined,
      onRegenerate: () => undefined,
    });
    const line = container.querySelector('.chat-message-line')!;
    // The time comes first, then the actions.
    expect(line.firstElementChild?.tagName).toBe('TIME');
    expect(line.lastElementChild?.classList.contains('chat-message-line-actions')).toBe(true);
    const buttons = Array.from(line.querySelectorAll<HTMLElement>('.chat-message-action-button'));
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['', '', '']);
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Copy',
      'Quote message',
      'Regenerate',
    ]);
    expect(buttons.every((button) => button.closest('.cinder-tooltip-wrapper') !== null)).toBe(
      true,
    );
    for (const button of buttons) {
      // An icon before the word, drawn for the eye only.
      expect(button.querySelector('svg')).not.toBeNull();
      expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    }
  });

  test('message action names come from the host labels', () => {
    const { getByRole } = mount({
      message: message({ role: 'assistant', content: 'Order 4398 is $27.25.' }),
      onQuote: () => undefined,
      onRegenerate: () => undefined,
      labels: {
        copy: 'Copy reply',
        copyMessage: 'Copy reply message',
        copied: 'Reply copied',
        quoteMessage: 'Cite reply',
        regenerate: 'Run again',
        regenerateResponse: 'Run response again',
      },
    });

    expect(getByRole('button', { name: 'Cite reply' })).not.toBeNull();
    expect(getByRole('button', { name: 'Run again' })).not.toBeNull();
    expect(getByRole('button', { name: 'Copy reply' })).not.toBeNull();
  });

  test('Regenerate shows only for a finished assistant answer when the host supplies the callback', async () => {
    const regenerate = mock((_id: string) => undefined);
    const answer = message({ id: 'a1', role: 'assistant', content: 'Order 4398 is $27.25.' });

    const without = mount({ message: answer });
    expect(without.queryByRole('button', { name: 'Regenerate' })).toBeNull();
    cleanup();

    const user = mount({ onRegenerate: regenerate });
    expect(user.queryByRole('button', { name: 'Regenerate' })).toBeNull();
    cleanup();

    const streaming = mount({ message: answer, onRegenerate: regenerate, streaming: true });
    expect(streaming.container.querySelector('.chat-message-regenerate-button')).toBeNull();
    cleanup();

    const finished = mount({ message: answer, onRegenerate: regenerate });
    await fireEvent.click(finished.getByRole('button', { name: 'Regenerate' }));
    expect(regenerate).toHaveBeenCalledTimes(1);
    expect(regenerate).toHaveBeenCalledWith('a1');
  });

  test('the bubble presentation offers Regenerate as an icon button with its own name', async () => {
    const regenerate = mock((_id: string) => undefined);
    const { getByRole } = mount({
      presentation: 'default',
      message: message({ id: 'a2', role: 'assistant', content: 'Order 4398 is $27.25.' }),
      onRegenerate: regenerate,
    });
    await fireEvent.click(getByRole('button', { name: 'Regenerate response' }));
    expect(regenerate).toHaveBeenCalledWith('a2');
  });

  test('a message that was not sent keeps its bubble, shows a focusable red icon, its time and Not sent, and Copy', () => {
    const { container, getByRole, getByText } = mount({
      message: message({ metadata: { _deliveryStatus: 'failed' } }),
      onRetry: () => undefined,
    });
    const icon = getByRole('button', { name: 'Not sent: details' });
    expect(icon.tabIndex).toBeGreaterThanOrEqual(0);
    expect(getByText('Not sent')).not.toBeNull();
    expect(container.querySelector('.chat-message-line time')).not.toBeNull();
    expect(container.querySelector('.chat-message-line button[aria-label="Copy"]')).not.toBeNull();
    expect(container.querySelector('.chat-message')?.textContent).toContain('order 4398');
    // The old inline label and icon-only retry are gone.
    expect(container.querySelector('.chat-message-failed-actions')).toBeNull();
  });

  test('the icon opens the popover with the host words and an enabled Retry', async () => {
    const retry = mock((_id: string) => undefined);
    const { getByRole, findByText } = mount({
      message: message({ metadata: { _deliveryStatus: 'failed' } }),
      onRetry: retry,
      notSent: {
        summary: 'Not sent. Interborough couldn’t deliver this message. Your message is kept.',
      },
    });
    await fireEvent.click(getByRole('button', { name: 'Not sent: details' }));
    expect(await findByText(/couldn’t deliver this message/)).not.toBeNull();
    const button = getByRole('button', { name: 'Retry', hidden: true }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    await fireEvent.click(button);
    expect(retry).toHaveBeenCalledWith('m1');
  });

  test('while the server cannot be reached Retry is inert and says when it will retry', async () => {
    const retry = mock((_id: string) => undefined);
    const { getByRole, findByText } = mount({
      message: message({ metadata: { _deliveryStatus: 'failed' } }),
      onRetry: retry,
      notSentOpen: true,
      notSent: {
        summary: 'Not sent. Interborough can’t be reached. Your message is kept.',
        retryDisabled: true,
        retryNote: 'Retries when you’re back online.',
      },
    });
    expect(await findByText('Retries when you’re back online.')).not.toBeNull();
    const button = getByRole('button', { name: 'Retry', hidden: true }) as HTMLButtonElement;
    // Inert, but not natively disabled: it keeps focus and is described by the note beside it.
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    button.focus();
    expect(document.activeElement).toBe(button);
    const note = await findByText('Retries when you’re back online.');
    expect(button.getAttribute('aria-describedby')).toBe(note.id);
    await fireEvent.click(button);
    expect(retry).not.toHaveBeenCalled();
  });

  test('a follow-up the run has not taken is a dashed Queued bubble with Remove only when the host can take it back', async () => {
    const remove = mock((_id: string) => undefined);
    const queued = message({ metadata: { _deliveryStatus: 'sending' } });
    const without = mount({ message: queued });
    expect(without.container.querySelector('.chat-message-queued-label')?.textContent).toContain(
      'Queued until the run is ready',
    );
    expect(without.container.querySelector('[data-pending]')).not.toBeNull();
    expect(without.queryByRole('button', { name: 'Remove' })).toBeNull();
    // A queued message has no Copy yet: it has not been sent.
    expect(without.container.querySelector('.chat-message-copy')).toBeNull();
    cleanup();
    const withRemove = mount({ message: queued, onRemoveQueued: remove });
    await fireEvent.click(withRemove.getByRole('button', { name: 'Remove' }));
    expect(remove).toHaveBeenCalledWith('m1');
  });

  test('Remove on a queued follow-up is Cinder’s accent text action, the one thing on the bubble’s line the person can do', () => {
    const { getByRole } = mount({
      message: message({ metadata: { _deliveryStatus: 'sending' } }),
      onRemoveQueued: () => undefined,
    });

    expect(
      getByRole('button', { name: 'Remove' }).classList.contains('button-variant-ghost-accent'),
    ).toBe(true);
  });

  test('a reply that is still streaming has no line under it, and ends in a caret drawn after its last text', async () => {
    const { container } = mount({
      message: message({ role: 'assistant', content: 'Looking up order 4398…' }),
      streaming: true,
    });
    expect(container.querySelector('.chat-message-line')).toBeNull();
    expect(container.querySelector('time')).toBeNull();

    // The caret is a pseudo-element on the last block of text (or the raw tail), so it shares that
    // line instead of wrapping onto a line of its own.
    const source = await Bun.file(new URL('./chat-message.svelte', import.meta.url)).text();
    expect(source).toMatch(/\.message-content-preview\s+> :last-child::after/u);
    expect(source).toContain('.message-content-tail::after');
    expect(source).not.toMatch(/chat-message-streaming-progress\)::after/u);
  });

  test('a reply whose stream dropped has no line under it either, though nothing is streaming now', () => {
    const { container } = mount({
      message: message({
        role: 'assistant',
        content: 'Order 4471 is $42.00.',
        metadata: { __streaming: true },
      }),
      streaming: false,
    });

    expect(container.querySelector('.chat-message-line')).toBeNull();
    // Its text is at full contrast with no caret: only a reply streaming now is shimmering.
    expect(container.querySelector('.message-content-streaming')).toBeNull();
  });

  test('a run’s notes are outside the bubble, and a failed run’s stop note takes the host action', () => {
    const { container, getByRole } = mount({
      message: message({ role: 'assistant', content: 'Order 4398 is' }),
      notes: [
        {
          kind: 'stopped',
          id: 'stopped',
          failed: true,
          reason: 'The reply stopped partway: the model provider dropped the connection.',
        },
      ],
      noteAction: createRawSnippet(() => ({
        render: () => '<button type="button">Retry</button>',
      })),
    });
    const note = container.querySelector('.chat-note[data-kind="stopped"]');
    expect(note).not.toBeNull();
    expect(note?.hasAttribute('data-failed')).toBe(true);
    expect(note?.closest('.chat-message')).toBeNull();
    expect(note?.closest('.chat-message-notes')).not.toBeNull();
    expect(note?.textContent).toContain('The reply stopped partway');
    expect(getByRole('button', { name: 'Retry' })).not.toBeNull();
  });

  test('the agent’s instructions are muted text folded to one line until shown', async () => {
    const { container } = mount({
      message: message({ role: 'system', content: 'You are a refund helper. Be brief.' }),
    });
    const toggle = container.querySelector('summary')!;
    expect(toggle.textContent?.trim()).toBe('Instructions');
    expect(toggle.closest('details')?.open).toBe(false);
    // COR-2438: Cinder's disclosure, a chevron and the one word, never "Instructions" and "Show"
    // joined by a middle dot.
    expect(toggle.closest('.cinder-collapsible')).not.toBeNull();
    expect(toggle.querySelector('.cinder-collapsible__chevron')).not.toBeNull();
    expect(container.textContent).not.toContain(String.fromCodePoint(0xb7));
    expect(container.textContent).not.toMatch(/\bShow\b/);
    expect(container.querySelector('.chat-message-body')).toBeNull();
    // No time, Copy or other line: the instructions are not a message anyone sent.
    expect(container.querySelector('.chat-message-line')).toBeNull();
    await fireEvent.click(toggle);
    expect(toggle.closest('details')?.open).toBe(true);
    // The toggle names what it opens; its state is the element's own open and the chevron, not a word.
    expect(toggle.textContent?.trim()).toBe('Instructions');
    const body = container.querySelector('.chat-message-body');
    expect(body?.textContent).toContain('You are a refund helper');
    expect(toggle.getAttribute('aria-controls')).toBe(body?.closest('[role="region"]')?.id ?? null);
  });

  test('the default presentation is unchanged: no line, and notes stay in the bubble', () => {
    const { container } = render(ChatMessage, {
      props: { message: message({ role: 'assistant' }) },
    } as never);
    expect(container.querySelector('.chat-message-line')).toBeNull();
  });
});
