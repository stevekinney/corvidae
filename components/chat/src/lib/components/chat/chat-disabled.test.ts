/**
 * `disabled` stops the composer while the host cannot take a message (the server is unreachable or
 * the chat is disconnected): typed text stays readable, Send and Enter do nothing, and the rest of
 * the chat is still usable.
 */

/// <reference lib="dom" />
import { afterAll, afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import { appendUserMessage, createConversationHistory } from './builders.ts';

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
const { tick } = await import('svelte');
const { default: Chat } = await import('./chat.svelte');
const { composerEditor } = await import('./input/rich-composer-test-support.ts');
const { pressKey, typeInto } = await import('@lostgradient/testing/content-editable');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

/** Whether the editor takes typing: a paused one is read-only and keeps its focus. */
function readOnly(composer: HTMLElement): boolean {
  return composer.getAttribute('contenteditable') === 'false';
}

describe('Chat disabled', () => {
  test('disables the composer, keeps the typed text, and sends nothing', async () => {
    const sent: unknown[] = [];
    const conversation = appendUserMessage(createConversationHistory({ id: 'off' }), 'hello');
    const { container, rerender } = render(Chat, {
      id: 'off',
      conversation,
      onSubmit: (event: unknown) => sent.push(event),
    });
    const composer = await composerEditor(container);
    expect(readOnly(composer)).toBe(false);

    composer.focus();
    await typeInto(composer, 'draft text');
    await rerender({ disabled: true });
    await tick();

    expect(readOnly(composer)).toBe(true);
    expect(document.activeElement).toBe(composer);
    expect(composer.textContent).toBe('draft text');
    await pressKey(composer, 'Enter');
    const send = container.querySelector<HTMLButtonElement>('button.chat-input-send');
    if (send !== null) {
      expect(send.disabled).toBe(true);
      await fireEvent.click(send);
    }
    await tick();
    expect(sent).toEqual([]);
    expect(composer.textContent).toBe('draft text');
    expect(document.activeElement).toBe(composer);

    await rerender({ disabled: false });
    await tick();
    expect(readOnly(composer)).toBe(false);
    expect(document.activeElement).toBe(composer);
    await pressKey(composer, 'Enter');
    await tick();
    expect(sent).toHaveLength(1);
  });

  test('says why beside Send while paused, names it on Send, and drops it when the pause ends', async () => {
    const conversation = appendUserMessage(createConversationHistory({ id: 'why' }), 'hello');
    const { container, rerender } = render(Chat, {
      id: 'why',
      conversation,
      pausedReason: 'Off until it’s back',
    });
    await tick();
    // Not paused: nothing to explain, so the reason stays hidden even though the host passed one.
    expect(container.querySelector('.chat-input-paused-reason')).toBeNull();

    await rerender({ disabled: true });
    await tick();
    const reason = container.querySelector<HTMLElement>('.chat-input-paused-reason');
    expect(reason?.textContent).toBe('Off until it’s back');
    const send = container.querySelector<HTMLButtonElement>('button.chat-input-send')!;
    expect(send.disabled).toBe(true);
    expect(send.getAttribute('aria-describedby')?.split(' ')).toContain(reason!.id);

    await rerender({ disabled: false });
    await tick();
    expect(container.querySelector('.chat-input-paused-reason')).toBeNull();
    expect(send.getAttribute('aria-describedby')).not.toContain('paused-reason');
  });

  test('paused without a reason shows no reason text', async () => {
    const conversation = appendUserMessage(createConversationHistory({ id: 'quiet' }), 'hello');
    const { container } = render(Chat, { id: 'quiet', conversation, disabled: true });
    await tick();
    expect(container.querySelector('.chat-input-paused-reason')).toBeNull();
  });
});
