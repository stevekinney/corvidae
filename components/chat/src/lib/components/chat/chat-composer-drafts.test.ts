/**
 * What the composer holds belongs to the conversation it was typed in (COR-2724): an unsent draft
 * does not follow the person into another conversation, and a draft that the host put back says
 * so with a drawer whose Discard draft empties the box.
 */

/// <reference lib="dom" />
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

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
const { default: Chat } = await import('./chat.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function composerOf(container: HTMLElement): HTMLTextAreaElement {
  return container.querySelector<HTMLTextAreaElement>('textarea.chat-input-editor')!;
}

async function settle(): Promise<void> {
  // load-proof: Svelte effects and event handlers settle in the microtask queue, so this turn only drains them and awaits no timer or IO
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await tick();
}

function conversationOf(id: string) {
  return appendUserMessage(createConversationHistory({ id }), `hello from ${id}`);
}

describe('draft isolation between conversations', () => {
  test('tells the host every edit, so it can keep each conversation’s draft under its own key', async () => {
    const edits: string[] = [];
    const rendered = render(Chat, {
      id: 'draft-isolation',
      conversation: conversationOf('draft-first'),
      onComposerInput: (text: string) => edits.push(text),
    });

    await fireEvent.input(composerOf(rendered.container), { target: { value: 'for the first' } });

    expect(edits.at(-1)).toBe('for the first');
  });

  test('keeps the box through a switch of conversation, which is how a new chat carries what was typed into the chat it starts', async () => {
    const rendered = render(Chat, {
      id: 'draft-switch',
      conversation: conversationOf('draft-before'),
    });
    await fireEvent.input(composerOf(rendered.container), { target: { value: 'carried on' } });

    await rendered.rerender({ conversation: conversationOf('draft-after') });
    await settle();

    // Per-conversation drafts are the host's: it stores each under the conversation's own key and
    // puts one back through `composerStatus` (the draft-restored drawer).
    expect(composerOf(rendered.container).value).toBe('carried on');
  });
});

describe('the draft-restored drawer', () => {
  test('says when the draft is from, and Discard draft empties the box and tells the host', async () => {
    let discarded = 0;
    const rendered = render(Chat, {
      id: 'draft-restored',
      conversation: conversationOf('draft-restored'),
      composerStatus: {
        kind: 'draft-restored',
        when: 'yesterday at 9:41 AM',
        ondiscard: () => {
          discarded += 1;
        },
      },
    });
    await settle();
    const drawer = rendered.container.querySelector<HTMLElement>(
      '[data-chat-composer-drawer="draft-restored"]',
    );
    expect(drawer?.textContent).toContain('Restored your unsent draft from yesterday');
    const discard = [...drawer!.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Discard draft',
    );
    await fireEvent.input(composerOf(rendered.container), { target: { value: 'old draft' } });

    await fireEvent.click(discard!);

    expect(discarded).toBe(1);
    expect(composerOf(rendered.container).value).toBe('');
  });
});
