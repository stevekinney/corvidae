/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';
import {
  commandModifier,
  pressKey,
  selectAllIn,
  typeInto,
} from '@lostgradient/testing/content-editable';

setupHappyDom();

const { render, cleanup } = await import('@testing-library/svelte');
const { default: ChatInput } = await import('./chat-input.svelte');
const { composerEditor } = await import('./rich-composer-test-support.ts');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

type Instance = { getValue: () => string };

describe('ChatInput — formatting', () => {
  test('the shortcut pressed again on the bolded selection unwraps it', async () => {
    const { container, component } = render(ChatInput, { id: 'markdown-unwrap' });
    const editor = await composerEditor(container);
    await typeInto(editor, 'hi');
    await selectAllIn(editor);
    await pressKey(editor, 'b', commandModifier());
    expect((component as unknown as Instance).getValue()).toBe('**hi**');
    await pressKey(editor, 'b', commandModifier());

    expect((component as unknown as Instance).getValue()).toBe('hi');
  });

  test('a host keydown handler that prevents default keeps the shortcut', async () => {
    const { container, component } = render(ChatInput, {
      id: 'markdown-host-first',
      value: 'hi',
      onComposerKeyDown: (event: KeyboardEvent) => {
        if (event.key === 'b') event.preventDefault();
      },
    });
    const editor = await composerEditor(container);
    await selectAllIn(editor);
    await pressKey(editor, 'b', commandModifier());

    expect((component as unknown as Instance).getValue()).toBe('hi');
  });

  test('the formatting toolbar names its commands', () => {
    const { getByRole } = render(ChatInput, { id: 'markdown-toolbar', formattingToolbar: true });
    const toolbar = getByRole('toolbar', { name: 'Formatting' });
    const labels = Array.from(toolbar.querySelectorAll('button'), (button) =>
      button.getAttribute('aria-label'),
    );
    expect(labels).toEqual(['Bold', 'Italic', 'Code', 'Link', 'List']);
  });

  test('a toolbar snippet receives the format command', async () => {
    const { createRawSnippet } = await import('svelte');
    let format: ((value: 'bold') => void) | undefined;
    const toolbar = createRawSnippet((context: () => { format: (value: 'bold') => void }) => ({
      render: () => '<span data-testid="custom-toolbar"></span>',
      setup: () => {
        format = context().format;
      },
    }));
    const { container, component, getByTestId } = render(ChatInput, {
      id: 'markdown-slot',
      toolbar,
    });
    const editor = await composerEditor(container);
    await typeInto(editor, 'hi');
    await selectAllIn(editor);

    expect(getByTestId('custom-toolbar')).not.toBeNull();
    format?.('bold');
    await tick();
    expect((component as unknown as Instance).getValue()).toBe('**hi**');
  });
});

describe('ChatInput — status line', () => {
  test('shows waiting, reconnecting with its attempt, and queued', async () => {
    const { container, rerender } = render(ChatInput, {
      id: 'status-line',
      status: { kind: 'waiting', queues: true },
    });
    const line = () => container.querySelector('.chat-input-status');

    expect(line()?.textContent).toBe(
      'Waiting for your approval. Anything you send now queues until you decide.',
    );
    expect(line()?.getAttribute('data-chat-composer-status')).toBe('waiting');

    await rerender({ id: 'status-line', status: { kind: 'reconnecting', attempt: 3 } });
    expect(line()).toBeNull();
    const notice = container.querySelector('[data-chat-composer-drawer="reconnecting"]');
    expect(notice?.textContent).toContain('Reconnecting… attempt 3');
    expect(notice?.classList.contains('cinder-callout')).toBe(true);
    expect(notice?.querySelector('.cinder-spinner')).not.toBeNull();

    await rerender({ id: 'status-line', status: { kind: 'queued', count: 2 } });
    expect(line()?.textContent).toBe('2 follow-ups queued until the run is ready');

    await rerender({ id: 'status-line', status: undefined });
    expect(line()).toBeNull();
  });
});
