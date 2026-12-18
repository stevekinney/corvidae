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
const { composerEditor, composerText } = await import('./input/rich-composer-test-support.ts');
const { typeInto } = await import('@lostgradient/testing/content-editable');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

async function typeInComposer(container: HTMLElement, text: string): Promise<void> {
  await typeInto(await composerEditor(container), text);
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

    await typeInComposer(rendered.container, 'for the first');

    expect(edits.at(-1)).toBe('for the first');
  });

  test('an unsent draft stays in the conversation it was typed in', async () => {
    const rendered = render(Chat, {
      id: 'draft-switch',
      conversation: conversationOf('draft-before'),
    });
    await typeInComposer(rendered.container, 'for the first');
    expect(await composerText(rendered.container)).toBe('for the first');

    await rendered.rerender({ conversation: conversationOf('draft-after') });
    await settle();

    expect(await composerText(rendered.container)).toBe('');
  });

  test('the same conversation read again keeps its box', async () => {
    const rendered = render(Chat, {
      id: 'draft-same',
      conversation: conversationOf('draft-same'),
    });
    await typeInComposer(rendered.container, 'still here');

    await rendered.rerender({
      conversation: appendUserMessage(conversationOf('draft-same'), 'one more'),
    });
    await settle();

    expect(await composerText(rendered.container)).toBe('still here');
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
    await typeInComposer(rendered.container, 'old draft');

    await fireEvent.click(discard!);

    expect(discarded).toBe(1);
    expect(await composerText(rendered.container)).toBe('');
  });
});
