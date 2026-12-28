/**
 * The blocked composer: one compact row in place of the text box and the controls, saying why
 * sending is off, with an optional button and an optional quiet link; and the control row of the
 * live composer around it.
 */

/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { createRawSnippet, tick } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';
import { quietFor } from '@lostgradient/testing/wait-until';

setupHappyDom();

const { render, fireEvent, cleanup } = await import('@testing-library/svelte');
const { default: ChatInput } = await import('./input/chat-input.svelte');
const { composerEditor, composerText } = await import('./input/rich-composer-test-support.ts');
const { typeInto } = await import('@lostgradient/testing/content-editable');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const BLOCKED_REASON = 'Connect a model provider to chat';

describe('a blocked composer', () => {
  test('keeps the glyph with its reason, so only the actions leave for a line of their own on a narrow card', () => {
    const { container } = render(ChatInput, {
      id: 'blocked-unit',
      status: {
        kind: 'blocked',
        reason: BLOCKED_REASON,
        action: { label: 'Connect a provider', onclick: () => undefined },
      },
    });

    const message = container.querySelector('.chat-input-blocked-message')!;
    expect(message.querySelector('svg.lucide-triangle-alert')).not.toBeNull();
    expect(message.querySelector('.chat-input-blocked-reason')?.textContent).toBe(BLOCKED_REASON);
    const actions = container.querySelector('.chat-input-blocked-actions')!;
    expect(actions.parentElement).toBe(message.parentElement);
    expect(message.contains(actions)).toBe(false);
  });

  test('on a tablet pane the reason shrinks to six rem before the action leaves its line', async () => {
    const source = await Bun.file(new URL('./input/chat-input.svelte', import.meta.url)).text();
    const message = /\.chat-input-blocked-message \{([^}]*)\}/u.exec(source)?.[1];

    // A 307px pane holds the glyph, a reason and the 144px action on one line only when the reason
    // may shrink to 6rem; a wider basis wrapped the action under the reason at 768px (row 06n).
    expect(message).toContain('flex: 1 1 6rem;');
  });

  test('two actions wrap under the reason before they squeeze it to a few words a line', async () => {
    const source = await Bun.file(new URL('./input/chat-input.svelte', import.meta.url)).text();
    expect(source).toMatch(
      /\.chat-input-blocked:has\(\.chat-input-blocked-actions > :global\(:nth-child\(2\)\)\)\s*> \.chat-input-blocked-message \{\s*flex-basis: 14rem;/u,
    );
  });

  test('on a phone-width composer the actions take a line of their own that ends at the trailing edge, compact', async () => {
    const source = await Bun.file(new URL('./input/chat-input.svelte', import.meta.url)).text();
    const rest = source.slice(source.indexOf('.chat-input-blocked-actions {'));
    const base = /\n {2}\.chat-input-blocked-actions \{([^}]*)\}/u.exec(source)?.[1];
    const narrow = /@media \(max-width: 639\.98px\) \{([\s\S]*?)\n  \}\n/u.exec(rest)?.[1];

    // The row ends at the trailing edge on every line it occupies, the primary last.
    expect(base).toContain('justify-content: flex-end;');
    expect(base).toContain('margin-inline-start: auto;');
    expect(narrow).toContain('flex: 1 0 100%;');
    // A Button keeps its compact painted width and height; its 44px hit area is its own
    // pseudo-element. Never equal or full width.
    expect(narrow).toMatch(/\.cinder-button\) \{[^}]*flex: 0 0 auto;/u);
    expect(narrow).not.toContain('flex: 1 1 auto');
    expect(narrow).not.toContain('min-block-size');
  });

  test('draws one row with the reason, and no text box, controls or Send', () => {
    const { container } = render(ChatInput, {
      id: 'blocked',
      status: { kind: 'blocked', reason: BLOCKED_REASON },
    });

    const row = container.querySelector('[data-chat-composer-status="blocked"]')!;
    expect(row.textContent).toContain(BLOCKED_REASON);
    expect(row.querySelector('svg.lucide-triangle-alert')).not.toBeNull();
    expect(container.querySelector('.chat-input-editor')).toBeNull();
    expect(container.querySelector('button[aria-label="Attach file"]')).toBeNull();
    expect(container.querySelector('[data-chat-send]')).toBeNull();
    expect(container.querySelector('.chat-input-hint')).toBeNull();
    // With no action, there is nothing to press.
    expect(row.querySelector('button, a')).toBeNull();
  });

  test('an informational reason has the info icon and no warning', () => {
    const { container } = render(ChatInput, {
      id: 'blocked-info',
      status: { kind: 'blocked', reason: BLOCKED_REASON, tone: 'info' },
    });

    const row = container.querySelector('[data-chat-composer-status="blocked"]')!;
    expect(row.textContent).toContain(BLOCKED_REASON);
    expect(row.querySelector('svg.lucide-info')).not.toBeNull();
    expect(row.querySelector('svg.lucide-triangle-alert')).toBeNull();
  });

  test('the action is a secondary button that calls onclick; the link is a quiet ghost beside it', async () => {
    const calls: string[] = [];
    const { container } = render(ChatInput, {
      id: 'blocked-actions',
      status: {
        kind: 'blocked',
        reason: BLOCKED_REASON,
        action: { label: 'Connect a provider', onclick: () => calls.push('connect') },
        link: { label: 'Use Assistant', onclick: () => calls.push('assistant') },
      },
    });

    const buttons = [
      ...container.querySelectorAll<HTMLButtonElement>('.chat-input-blocked button'),
    ];
    // The quiet link leads and the action ends the row, at the trailing edge.
    expect(buttons.map((button) => button.textContent?.trim())).toEqual([
      'Use Assistant',
      'Connect a provider',
    ]);
    expect(buttons[0]!.classList.contains('button-variant-ghost')).toBe(true);
    expect(buttons[1]!.classList.contains('button-variant-secondary')).toBe(true);

    await fireEvent.click(buttons[1]!);
    await fireEvent.click(buttons[0]!);
    expect(calls).toEqual(['connect', 'assistant']);
  });

  test('an action with an href is a link to that address', () => {
    const { container } = render(ChatInput, {
      id: 'blocked-href',
      status: {
        kind: 'blocked',
        reason: BLOCKED_REASON,
        action: { label: 'Connect a provider', href: '/settings/models' },
      },
    });

    const anchor = container.querySelector<HTMLAnchorElement>('.chat-input-blocked a')!;
    expect(anchor.getAttribute('href')).toBe('/settings/models');
    expect(anchor.textContent?.trim()).toBe('Connect a provider');
  });

  test('keeps the typed draft and the attached files across a blocked stretch', async () => {
    const view = render(ChatInput, { id: 'blocked-draft', value: 'half a thought' });
    await view.rerender({ status: { kind: 'blocked', reason: BLOCKED_REASON } });
    expect(view.container.querySelector('.chat-input-editor')).toBeNull();

    await view.rerender({ status: undefined });
    expect(await composerText(view.container)).toBe('half a thought');
  });

  const ACTION = { label: 'Open model settings', href: '/settings/models' };
  const LINK = { label: 'New chat', href: '/chats/new' };

  test.each([
    { row: 'with buttons', status: { action: ACTION, link: LINK } },
    { row: 'with none', status: {} },
  ])(
    'takes the focus the text box held to its reason, $row, and leaves focus held elsewhere',
    async ({ status }) => {
      const view = render(ChatInput, { id: 'blocked-focus' });
      const blocked = { kind: 'blocked' as const, reason: BLOCKED_REASON, ...status };
      const editor = await composerEditor(view.container);
      editor.focus();
      expect(document.activeElement).toBe(editor);
      await view.rerender({ status: blocked });
      await tick();
      const reason = view.container.querySelector('.chat-input-blocked-reason')!;
      expect(document.activeElement).toBe(reason);
      // What the person goes on typing is no shortcut of the page's, and scrolls nothing.
      for (const key of ['c', '/', ' ', 'Enter'])
        expect(await fireEvent.keyDown(reason, { key })).toBe(false);
      for (const init of [{ key: 'Tab' }, { key: 'k', metaKey: true }, { key: 'c', ctrlKey: true }])
        expect(await fireEvent.keyDown(reason, init)).toBe(true);

      await view.rerender({ status: undefined });
      await composerEditor(view.container);
      const elsewhere = document.body.appendChild(document.createElement('button'));
      elsewhere.focus();
      await view.rerender({ status: blocked });
      await tick();
      expect(document.activeElement).toBe(elsewhere);
    },
  );
});

test.each([
  { focus: 'in the text box', announced: [] },
  { focus: 'elsewhere', announced: [BLOCKED_REASON] },
])(
  'the reason is read once with the focus $focus: by the focus, or by the live region (COR-3265)',
  async ({ focus, announced }) => {
    const view = render(ChatInput, { id: 'blocked-announced' });
    const editor = await composerEditor(view.container);
    if (focus === 'in the text box') editor.focus();
    const region = view.container.querySelector('.chat-input-shell > [aria-live="polite"]')!;
    const heard: string[] = [];
    const listening = new MutationObserver(() => {
      const text = region.textContent?.trim();
      if (text) heard.push(text);
    });
    listening.observe(region, { childList: true, characterData: true, subtree: true });

    await view.rerender({ status: { kind: 'blocked', reason: BLOCKED_REASON } });
    await quietFor(200);
    expect(heard).toEqual([...announced]);
    const reads = document.activeElement?.textContent?.trim() === BLOCKED_REASON;
    expect(document.activeElement !== document.body && reads).toBe(focus === 'in the text box');

    // New words in a row that is there already move no focus, so they are announced.
    await view.rerender({ status: { kind: 'blocked', reason: 'Sign in to chat' } });
    await quietFor(200);
    expect(heard).toEqual([...announced, 'Sign in to chat']);
    listening.disconnect();
  },
);

describe('the live composer', () => {
  test('shows the hint under the box, hides it for hint false, and a status replaces it', async () => {
    const view = render(ChatInput, { id: 'live-hint' });
    expect(view.container.querySelector('.chat-input-hint')?.textContent).toBe(
      'Enter to send. Shift and Enter for a new line.',
    );

    await view.rerender({ hint: false });
    expect(view.container.querySelector('.chat-input-hint')).toBeNull();

    await view.rerender({ hint: undefined, status: { kind: 'steering' } });
    expect(view.container.querySelector('.chat-input-hint')).toBeNull();
    expect(view.container.querySelector('.chat-input-status')?.textContent).toBe(
      'A message now steers the run.',
    );
  });

  test('marks only its own keyboard hint, which a touch-only device does not draw', async () => {
    const view = render(ChatInput, { id: 'touch-hint' });
    const hint = () => view.container.querySelector('.chat-input-hint');
    // The default names keys, so the touch-only rule in the stylesheet hides it by this mark.
    expect(hint()?.hasAttribute('data-chat-keyboard-hint')).toBe(true);

    await view.rerender({ hint: 'Replies may take a minute.' });
    // A host's own hint is its words, not keys, and stays on every device.
    expect(hint()?.textContent?.trim()).toBe('Replies may take a minute.');
    expect(hint()?.hasAttribute('data-chat-keyboard-hint')).toBe(false);
  });

  test('Send is a secondary button with the send glyph and a word, quiet while the box is empty', async () => {
    const view = render(ChatInput, { id: 'live-send' });
    const send = view.container.querySelector<HTMLButtonElement>('[data-chat-send]')!;

    expect(send.classList.contains('button-variant-secondary')).toBe(true);
    expect(send.textContent?.trim()).toBe('');
    expect(send.querySelector('svg.lucide-send-horizontal')).not.toBeNull();
    expect(send.disabled).toBe(true);

    await typeInto(await composerEditor(view.container), 'hi');
    expect(send.disabled).toBe(false);
  });

  test('answering swaps the word to Answer', () => {
    const { container } = render(ChatInput, { id: 'live-answer', answering: true });
    const button = container.querySelector<HTMLButtonElement>('[data-chat-send]')!;

    expect(button.textContent?.trim()).toBe('Answer');
    expect(button.getAttribute('aria-label')).toBe('Answer');
  });

  test('controls sit right after the attach button, before the meter and Send', () => {
    const controls = createRawSnippet(() => ({
      render: () => '<span data-testid="controls">Model</span>',
    }));
    const actions = createRawSnippet(() => ({
      render: () => '<span data-testid="meter">38%</span>',
    }));
    const { container } = render(ChatInput, { id: 'live-controls', controls, actions });

    const left = container.querySelector('.chat-input-footer-left')!;
    const right = container.querySelector('.chat-input-footer-right')!;
    const names = [...left.children].map(
      (child) => child.getAttribute('data-testid') ?? child.getAttribute('aria-label'),
    );
    expect(names.indexOf('controls')).toBeGreaterThan(-1);
    expect(left.querySelector('button[aria-label="Attach file"]')).not.toBeNull();
    expect(right.querySelector('[data-testid="meter"]')).not.toBeNull();
    expect(right.querySelector('[data-chat-send]')).not.toBeNull();
    expect(right.firstElementChild?.getAttribute('data-testid')).toBe('meter');
  });
});
