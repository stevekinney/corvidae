/**
 * Composer public API — clearInput(), getComposerValue(), setComposerValue(), submitComposer(),
 * focusInput() and onComposerInput.
 *
 * These let a consumer read the composer's Markdown, replace it, send it and be notified of every
 * change without reaching into the composer's DOM, which is a rich text editor's and not a text
 * control's.
 *
 * Asserts:
 *   1. getComposerValue() reflects what the user has typed.
 *   2. clearInput() empties the composer and getComposerValue() reflects it.
 *   3. setComposerValue() replaces the composer's Markdown through both forwarding layers.
 *   4. submitComposer() sends what the composer holds, as Send does.
 *   5. onComposerInput fires with the current value on every change.
 *   6. Imperative methods are safe no-ops before mount / after unmount, matching the existing
 *      forwarded-method contract.
 */

/// <reference lib="dom" />
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { flushSync, mount, tick, unmount } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';
import { typeInto } from '@lostgradient/testing/content-editable';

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

const { cleanup } = await import('@testing-library/svelte');
const { default: Chat } = await import('./chat.svelte');
const { default: ChatContainer } = await import('./container/chat.svelte');
const { composerEditor } = await import('./input/rich-composer-test-support.ts');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

type TestConversation = import('./conversation-model.ts').ConversationHistory;

let counter = 0;

function createConversation(id?: string): TestConversation {
  const now = new Date().toISOString();
  return {
    schemaVersion: 4,
    id: id ?? `composer-api-test-${++counter}`,
    status: 'active',
    metadata: {},
    ids: [],
    messages: {},
    createdAt: now,
    updatedAt: now,
  };
}

type ComposerApi = {
  clearInput: () => void;
  focusInput: () => void;
  getComposerValue: () => string;
  setComposerValue: (markdown: string) => void;
  submitComposer: () => void;
};

function mountChat(
  target: HTMLElement,
  props: Record<string, unknown> = {},
): { instance: Record<string, unknown>; api: ComposerApi } {
  const conversation = createConversation();
  const instance = mount(Chat, {
    target,
    props: { id: 'chat-composer-api', conversation, ...props },
  }) as Record<string, unknown>;
  return { instance, api: instance as unknown as ComposerApi };
}

describe('Chat — composer API', () => {
  test('exports neither getEditorElement nor insertAtRange', () => {
    const target = document.createElement('div');
    document.body.append(target);
    const { instance } = mountChat(target);

    expect(instance['getEditorElement']).toBeUndefined();
    expect(instance['insertAtRange']).toBeUndefined();

    unmount(instance);
    target.remove();
  });

  test('getComposerValue() reflects text typed into the composer', async () => {
    const target = document.createElement('div');
    document.body.append(target);
    const { instance, api } = mountChat(target);

    await typeInto(await composerEditor(target), '/help');

    expect(api.getComposerValue()).toBe('/help');

    unmount(instance);
    target.remove();
  });

  test('clearInput() empties the composer', async () => {
    const target = document.createElement('div');
    document.body.append(target);
    const { instance, api } = mountChat(target);

    const composer = await composerEditor(target);
    await typeInto(composer, 'draft to clear');
    expect(api.getComposerValue()).toBe('draft to clear');

    api.clearInput();
    flushSync();
    expect(api.getComposerValue()).toBe('');
    expect(composer.textContent).toBe('');

    unmount(instance);
    target.remove();
  });

  test('setComposerValue() writes Markdown through the public Chat wrapper, and focusInput() focuses it', async () => {
    const target = document.createElement('div');
    document.body.append(target);
    const { instance, api } = mountChat(target);
    const composer = await composerEditor(target);

    api.setComposerValue('Ask **@steve** about it');
    api.focusInput();
    await tick();

    expect(api.getComposerValue()).toBe('Ask **@steve** about it');
    expect(composer.querySelector('strong')?.textContent).toBe('@steve');
    expect(document.activeElement).toBe(composer);

    unmount(instance);
    target.remove();
  });

  test('setComposerValue() and submitComposer() are forwarded by the container layer', async () => {
    const sent: string[] = [];
    const target = document.createElement('div');
    document.body.append(target);
    const conversation = createConversation();
    const instance = mount(ChatContainer, {
      target,
      props: {
        id: 'chat-composer-set-container',
        conversation,
        onSubmit: (event: { message: { content: unknown } }) =>
          sent.push(String(event.message.content)),
      },
    }) as Record<string, unknown>;
    const api = instance as unknown as ComposerApi;
    await composerEditor(target);

    api.setComposerValue('/schedule tomorrow');
    expect(api.getComposerValue()).toBe('/schedule tomorrow');
    api.submitComposer();
    await tick();
    expect(sent).toEqual(['/schedule tomorrow']);

    unmount(instance);
    target.remove();
  });

  test('submitComposer() sends nothing from an empty composer', async () => {
    const sent: string[] = [];
    const target = document.createElement('div');
    document.body.append(target);
    const { instance, api } = mountChat(target, {
      onSubmit: (event: { message: { content: unknown } }) =>
        sent.push(String(event.message.content)),
    });
    await composerEditor(target);

    api.submitComposer();
    await tick();
    expect(sent).toEqual([]);
    // The same call sends once the composer holds something, so the empty case is not vacuous.
    api.setComposerValue('now');
    api.submitComposer();
    await tick();
    expect(sent).toEqual(['now']);

    unmount(instance);
    target.remove();
  });

  test('onComposerInput fires with the current value on every change', async () => {
    const values: string[] = [];
    const target = document.createElement('div');
    document.body.append(target);
    const { instance } = mountChat(target, {
      onComposerInput: (value: string) => values.push(value),
    });

    await typeInto(await composerEditor(target), '/sc');

    expect(values).toEqual(['/', '/s', '/sc']);

    unmount(instance);
    target.remove();
  });

  test('getComposerValue() returns an empty string before mount interaction and after unmount', () => {
    const target = document.createElement('div');
    document.body.append(target);
    const { instance, api } = mountChat(target);

    expect(api.getComposerValue()).toBe('');

    unmount(instance);
    target.remove();

    expect(() => api.getComposerValue()).not.toThrow();
    expect(api.getComposerValue()).toBe('');
  });

  test('clearInput(), setComposerValue() and submitComposer() are safe no-ops after unmount', async () => {
    const target = document.createElement('div');
    document.body.append(target);
    const { instance, api } = mountChat(target);

    await typeInto(await composerEditor(target), 'still here');

    unmount(instance);
    target.remove();

    expect(() => api.clearInput()).not.toThrow();
    expect(() => api.setComposerValue('ignored')).not.toThrow();
    expect(() => api.submitComposer()).not.toThrow();
  });
});
