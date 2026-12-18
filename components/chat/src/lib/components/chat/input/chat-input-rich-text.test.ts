/// <reference lib="dom" />
/**
 * The composer is a rich text editor that sends Markdown: what is typed shows formatted, text
 * typed as plain characters is sent as typed, Enter sends or goes on by where the caret is, and a
 * large paste goes back where it was pasted.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { flushSync, tick } from 'svelte';

import { renderMarkdown } from '@lostgradient/markdown';
import { setupHappyDom } from '@lostgradient/testing';
import {
  commandModifier,
  commitText,
  pasteInto,
  pressKey,
  selectAllIn,
  typeInto,
} from '@lostgradient/testing/content-editable';
import type { MessageInput } from '../conversation-model.ts';

setupHappyDom();

const { render, cleanup, fireEvent } = await import('@testing-library/svelte');
const { default: ChatInput } = await import('./chat-input.svelte');
const { composerEditor } = await import('./rich-composer-test-support.ts');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

type ChatInputInstance = {
  setValue(markdown: string): void;
  focus(): void;
  getValue(): string;
};

function renderComposer(props: Record<string, unknown> = {}) {
  const sent: MessageInput[] = [];
  const result = render(ChatInput, {
    id: 'rich',
    onsubmit: (message: MessageInput) => sent.push(message),
    ...props,
  });
  return { ...result, sent, instance: result.component as unknown as ChatInputInstance };
}

/** The text a sent message carries; the composer sends text, never parts. */
function textOf(message: MessageInput | undefined): string {
  const content = message?.content ?? '';
  if (typeof content !== 'string') throw new Error('The composer sent content parts');
  return content;
}

async function send(editor: HTMLElement): Promise<void> {
  await pressKey(editor, 'Enter', commandModifier());
}

/** The text a rendered fragment shows, and whether it drew any formatting. */
function rendered(markdown: string): { text: string; formatted: boolean } {
  const host = document.createElement('div');
  host.innerHTML = renderMarkdown(markdown).html;
  return {
    text: (host.textContent ?? '').trim(),
    formatted: host.querySelector('em, strong, code, a, h1, h2, h3, ul, ol, blockquote') !== null,
  };
}

describe('typing Markdown shows it formatted and sends it as Markdown', () => {
  test.each([
    ['bold', 'a **b** c', 'strong', 'a **b** c'],
    ['italic', 'a *b* c', 'em', 'a *b* c'],
    ['inline code', 'a `b` c', 'code', 'a `b` c'],
    ['a link', 'see [docs](https://example.com) now', 'a', 'see [docs](https://example.com) now'],
    // The editor writes a bullet as `*`, which renders the same list.
    ['a list', '- one', 'ul > li', '* one'],
    ['a block quote', '> quoted', 'blockquote', '> quoted'],
  ])('%s', async (_name, typed, selector, markdown) => {
    const { container, sent } = renderComposer();
    const editor = await composerEditor(container);
    await typeInto(editor, typed);

    expect(editor.querySelector(selector)).not.toBeNull();
    await send(editor);
    expect(sent.map((message) => message.content)).toEqual([markdown]);
    // The transcript draws the same formatting from what was sent.
    const host = document.createElement('div');
    host.innerHTML = renderMarkdown(markdown).html;
    expect(host.querySelector(selector)).not.toBeNull();
  });

  test('a fenced code block keeps its content byte for byte', async () => {
    const { container, sent } = renderComposer();
    const editor = await composerEditor(container);
    await typeInto(editor, '```ts ');
    expect(editor.querySelector('pre')).not.toBeNull();
    await typeInto(editor, 'const a_b = 2 * 3; // <x> & "y"');
    await pressKey(editor, 'Enter');
    await typeInto(editor, '  return `**not bold**`;');
    await send(editor);

    expect(sent.map((message) => message.content)).toEqual([
      '```ts\nconst a_b = 2 * 3; // <x> & "y"\n  return `**not bold**`;\n```',
    ]);
  });

  // An input method's commit, dictation or a browser test's fill delivers its text in one piece.
  // One ending in a link's Markdown was dropped by the editor, which left Send disabled.
  test('text that arrives in one piece is kept and sent by Send, its link a link', async () => {
    const text = 'shared chat evidence [source](https://example.com/evidence)';
    const { container, sent } = renderComposer();
    const editor = await composerEditor(container);
    await commitText(editor, text);
    await tick();
    expect(editor.querySelector('a[href="https://example.com/evidence"]')?.textContent).toBe(
      'source',
    );
    const sendButton = container.querySelector<HTMLButtonElement>('button[data-chat-send]')!;
    expect(sendButton.disabled).toBe(false);
    await fireEvent.click(sendButton);
    expect(sent.map((message) => message.content)).toEqual([text]);
  });

  // Formatting closed mid-text was sent through the escapes, with its asterisks shown literally.
  test.each([
    ['filled in one piece', commitText],
    ['pasted as plain text', (editor: HTMLElement, text: string) => pasteInto(editor, { text })],
  ])('Markdown %s shows formatted and is sent as it arrived', async (_how, arrive) => {
    const text = 'Check **the photo** and *this* with `code` and [a link](https://example.com/a_b)';
    const { container, sent } = renderComposer();
    const editor = await composerEditor(container);
    await arrive(editor, text);
    await tick();
    expect(['strong', 'em', 'code', 'a'].map((tag) => editor.querySelector(tag) !== null)).toEqual([
      true,
      true,
      true,
      true,
    ]);
    await send(editor);
    expect(sent.map((message) => message.content)).toEqual([text]);
  });

  test('two paragraphs are sent with one blank line between them', async () => {
    const { container, sent } = renderComposer();
    const editor = await composerEditor(container);
    await typeInto(editor, 'first\nsecond');
    expect(editor.querySelectorAll('p')).toHaveLength(2);
    await send(editor);
    expect(sent.map((message) => message.content)).toEqual(['first\n\nsecond']);
  });
});

describe('text typed as plain characters is sent as typed', () => {
  test.each([
    'snake_case_name',
    '2 * 3 * 4',
    'https://example.com/a_b_c?x=1&y=2',
    'src/lib/chat_input.ts:12',
    'a & b',
    '50% (roughly)',
  ])('%s', async (typed) => {
    const { container, sent } = renderComposer();
    const editor = await composerEditor(container);
    await typeInto(editor, typed);
    await send(editor);

    expect(sent.map((message) => message.content)).toEqual([typed]);
    expect(sent[0]?.content).not.toContain('\\');
  });

  // Text pasted as plain text (Command or Control, Shift and V) goes in as its characters, with no
  // input rule and no Markdown read, as typing with the rules bypassed does: what is sent renders
  // as those characters, never as formatting. (A plain paste is Markdown source; see below.)
  test.each(['Array<T>', '__init__', '*not emphasis*', '# not a heading', '[not a link](x)'])(
    '%s, entered without input rules, renders as its characters',
    async (typed) => {
      const { container, sent } = renderComposer();
      const editor = await composerEditor(container);
      await pressKey(editor, 'v', { ...commandModifier(), shiftKey: true });
      await pasteInto(editor, { text: typed });
      expect(editor.textContent).toBe(typed);
      await send(editor);

      expect(rendered(textOf(sent[0]))).toEqual({ text: typed, formatted: false });
    },
  );
});

/**
 * One oracle for text that arrives in one piece (COR-3205 round 3): filling it, pasting it as plain
 * text and setting it with `setValue` (Chat's `setComposerValue`) send the same Markdown, which set
 * again sends again; text typed as plain characters is sent as typed.
 */
describe('fill, paste and setComposerValue send the same Markdown', () => {
  const TYPED = [
    'snake_case_name',
    '2 * 3 * 4',
    'https://example.com/a_b_c?x=1&y=2',
    'src/lib/chat_input.ts:12',
    'a & b',
    '50% (roughly)',
  ];
  const CORPUS = [
    ...TYPED,
    // `applications/interborough/tests/e2e/chat-new-workflows.spec.ts` fills this.
    'Please refund order 4471, it arrived damaged. The carrier flagged it. **Check the photo** first.',
    'Check **the photo** and *this* with `code` and [a link](https://example.com/a_b)',
    '**a** and **b**',
    '- **x** y',
    '# **x** y',
    '1. a',
    '> q',
    '```\nconst a_b = 1;\nreturn a_b;\n```',
    '![i](u) **b**',
    '**a** <b>c</b>',
    '**a** &amp; b',
    'one\ntwo',
    'one\n\ntwo',
  ];

  type Arrive = (editor: HTMLElement, instance: ChatInputInstance, text: string) => Promise<void>;
  const set: Arrive = async (_editor, instance, text) => flushSync(() => instance.setValue(text));
  const pasted: Arrive = async (editor, _instance, text) =>
    void (await pasteInto(editor, { text }));

  async function sentAfter(arrive: Arrive, text: string): Promise<string> {
    const { container, sent, instance, unmount } = renderComposer();
    const editor = await composerEditor(container);
    await arrive(editor, instance, text);
    await tick();
    await send(editor);
    unmount();
    return textOf(sent[0]);
  }

  test.each(CORPUS)('%p', async (text) => {
    const expected = await sentAfter(set, text);
    expect(await sentAfter(pasted, text)).toBe(expected);
    // What is sent, set again, is sent again.
    expect(await sentAfter(set, expected)).toBe(expected);
    if (TYPED.includes(text)) expect(expected).toBe(text);
  });

  // A fill reaches the editor through its DOM, which carries no line break into a paragraph's
  // text, so it is checked on the rows that hold none; the editor's own tests fill every row.
  test.each(CORPUS.filter((text) => !text.includes('\n')))('%p, filled', async (text) => {
    expect(await sentAfter((editor, _instance, value) => commitText(editor, value), text)).toBe(
      await sentAfter(set, text),
    );
  });
});

describe('Enter sends or goes on by where the caret is', () => {
  type Block = 'paragraph' | 'list' | 'code';
  async function caretIn(editor: HTMLElement, block: Block): Promise<void> {
    if (block === 'list') await typeInto(editor, '- item');
    else if (block === 'code') await typeInto(editor, '```ts x');
    else await typeInto(editor, 'words');
  }

  const cases: [string, Block, boolean][] = [
    ['enter', 'paragraph', true],
    ['enter', 'list', false],
    ['enter', 'code', false],
    ['modifier-enter', 'paragraph', false],
    ['modifier-enter', 'list', false],
    ['modifier-enter', 'code', false],
    ['enter-if-single-line', 'paragraph', true],
    ['enter-if-single-line', 'list', false],
    ['enter-if-single-line', 'code', false],
  ];

  test.each(cases)('%s, caret in a %s: Enter sends is %p', async (submitOn, block, sends) => {
    const { container, sent } = renderComposer({ submitOn });
    const editor = await composerEditor(container);
    await caretIn(editor, block);
    const before = editor.innerHTML;
    await pressKey(editor, 'Enter');

    expect(sent).toHaveLength(sends ? 1 : 0);
    // Where Enter does not send, it goes on: a new list item, a new line of code, or a paragraph.
    if (!sends) expect(editor.innerHTML).not.toBe(before);
  });

  test.each(['enter', 'modifier-enter', 'enter-if-single-line'])(
    '%s: Command or Control and Enter sends from a paragraph, a list item and a block of code',
    async (submitOn) => {
      for (const block of ['paragraph', 'list', 'code'] as const) {
        const { container, sent, unmount } = renderComposer({ submitOn });
        const editor = await composerEditor(container);
        await caretIn(editor, block);
        await send(editor);
        expect({ block, sent: sent.length }).toEqual({ block, sent: 1 });
        unmount();
      }
    },
  );

  test('enter-if-single-line goes on in a paragraph once the message has a second line', async () => {
    const { container, sent } = renderComposer({ submitOn: 'enter-if-single-line' });
    const editor = await composerEditor(container);
    await typeInto(editor, 'one\ntwo');
    await pressKey(editor, 'Enter');
    expect(sent).toHaveLength(0);
    expect(editor.querySelectorAll('p')).toHaveLength(3);
  });

  test('enter-if-single-line goes on after Shift and Enter leaves an empty second paragraph', async () => {
    const { container, sent } = renderComposer({ submitOn: 'enter-if-single-line' });
    const editor = await composerEditor(container);
    await typeInto(editor, 'one');
    await pressKey(editor, 'Enter', { shiftKey: true });
    await pressKey(editor, 'Enter');
    expect(sent).toHaveLength(0);
    expect(editor.querySelectorAll('p')).toHaveLength(3);
  });

  test.each(['enter', 'modifier-enter', 'enter-if-single-line'])(
    '%s: Enter during IME composition never sends',
    async (submitOn) => {
      const { container, sent } = renderComposer({ submitOn });
      const editor = await composerEditor(container);
      await typeInto(editor, 'kanji');
      await fireEvent.compositionStart(editor);
      for (const modifiers of [{}, commandModifier()]) {
        editor.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            isComposing: true,
            bubbles: true,
            cancelable: true,
            ...modifiers,
          }),
        );
        await tick();
      }
      await fireEvent.compositionEnd(editor);
      expect(sent).toHaveLength(0);
    },
  );
});

describe('formatting the selection', () => {
  async function formatted(
    apply: (editor: HTMLElement, container: HTMLElement) => Promise<void>,
  ): Promise<string> {
    const { container, sent } = renderComposer({ formattingToolbar: true });
    const editor = await composerEditor(container);
    await typeInto(editor, 'word');
    await selectAllIn(editor);
    await apply(editor, container);
    await send(editor);
    return textOf(sent[0]);
  }

  function button(container: HTMLElement, name: string): HTMLButtonElement {
    const found = container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
    if (found === null) throw new Error(`No ${name} button`);
    return found;
  }

  test.each([
    ['Bold', 'b', '**word**'],
    ['Italic', 'i', '*word*'],
    ['Code', 'e', '`word`'],
  ])('%s, by its button and by its shortcut', async (name, key, markdown) => {
    expect(
      await formatted(async (_editor, container) => {
        await fireEvent.click(button(container, name));
      }),
    ).toBe(markdown);
    expect(
      await formatted(async (editor) => {
        await pressKey(editor, key, commandModifier());
      }),
    ).toBe(markdown);
  });

  // A second press at the end of the word just typed ends the format there; it must not take the
  // word back out of it.
  test.each([
    ['Bold', 'b', 'Refund **today** now'],
    ['Italic', 'i', 'Refund *today* now'],
    ['Code', 'e', 'Refund `today` now'],
  ])(
    '%s, by its shortcut with no selection, formats only what is typed until pressed again',
    async (_name, key, markdown) => {
      const { container, sent } = renderComposer();
      const editor = await composerEditor(container);
      await typeInto(editor, 'Refund ');
      await pressKey(editor, key, commandModifier());
      await typeInto(editor, 'today');
      await pressKey(editor, key, commandModifier());
      await typeInto(editor, ' now');
      await send(editor);
      expect(textOf(sent[0])).toBe(markdown);
    },
  );

  test('Code with no selection covers text that arrives in one piece, all of it', async () => {
    const { container, sent } = renderComposer();
    const editor = await composerEditor(container);
    await typeInto(editor, 'Run ');
    await pressKey(editor, 'e', commandModifier());
    await commitText(editor, 'npm install');
    await pressKey(editor, 'e', commandModifier());
    await typeInto(editor, ' first');
    await send(editor);
    expect(textOf(sent[0])).toBe('Run `npm install` first');
  });

  test('List, by its button', async () => {
    expect(
      await formatted(async (_editor, container) => {
        await fireEvent.click(button(container, 'List'));
      }),
    ).toBe('* word');
  });

  test.each([
    [
      'its button',
      (_editor: HTMLElement, container: HTMLElement) => fireEvent.click(button(container, 'Link')),
    ],
    [
      'Command or Control, Shift and K',
      (editor: HTMLElement) => pressKey(editor, 'k', { ...commandModifier(), shiftKey: true }),
    ],
  ])('Link, by %s, through the link popover', async (_how, open) => {
    const markdown = await formatted(async (editor, container) => {
      await open(editor, container);
      await tick();
      const url = document.querySelector<HTMLInputElement>('#rich-link-url');
      expect(url).not.toBeNull();
      await fireEvent.input(url!, { target: { value: 'https://example.com' } });
      await fireEvent.keyDown(url!, { key: 'Enter' });
      await tick();
    });
    expect(markdown).toBe('[word](https://example.com)');
  });

  // The popover moves focus to its address field only once it has been placed and painted, so an
  // Escape pressed as soon as it shows still lands in the composer. It closed nothing there, and
  // the dialog stayed open (Interborough's shell-search spec, 03e).
  test('Escape in the composer closes the link popover and leaves the draft as it was', async () => {
    const { container } = renderComposer();
    const editor = await composerEditor(container);
    await commitText(editor, 'a draft that stays');
    await pressKey(editor, 'k', { ...commandModifier(), shiftKey: true });
    await tick();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();

    const escape = await pressKey(editor, 'Escape');
    await tick();
    expect(escape.defaultPrevented).toBe(true);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(editor.textContent).toBe('a draft that stays');
  });

  test('Command or Control and K alone is left to the host', async () => {
    const { container } = renderComposer({ formattingToolbar: true });
    const editor = await composerEditor(container);
    const down = await pressKey(editor, 'k', commandModifier());
    expect(down.defaultPrevented).toBe(false);
    expect(document.querySelector('#rich-link-url')).toBeNull();
  });
});

describe('a large paste', () => {
  const large = `${'pasted line\n'.repeat(4)}last line`;

  test('becomes an attachment, and removing it puts the text back where it was pasted', async () => {
    const { container, sent } = renderComposer({ largePasteThreshold: 20 });
    const editor = await composerEditor(container);
    await typeInto(editor, 'Intro ');
    await pasteInto(editor, { text: large });
    await typeInto(editor, 'outro');

    expect(editor.textContent).toBe('Intro outro');
    expect(container.querySelectorAll('[data-attachment-id]')).toHaveLength(1);

    await fireEvent.click(
      container.querySelector<HTMLButtonElement>('.chat-input-attachment-remove')!,
    );
    await tick();
    expect(container.querySelectorAll('[data-attachment-id]')).toHaveLength(0);
    expect(editor.textContent).toContain('Intro pasted line');
    expect(editor.textContent?.endsWith('last lineoutro')).toBe(true);

    await send(editor);
    expect(sent[0]?.content).toContain('Intro pasted line');
  });

  test('is sent inline, exactly as pasted, at the place it was pasted', async () => {
    const { container, sent } = renderComposer({ largePasteThreshold: 20 });
    const editor = await composerEditor(container);
    await typeInto(editor, 'Intro ');
    await pasteInto(editor, { text: large });
    await typeInto(editor, 'outro');
    await send(editor);

    expect(sent.map((message) => message.content)).toEqual([`Intro ${large}outro`]);
  });
});

describe('before the editor is ready', () => {
  test('a value and a focus request made before it loads apply once it has', async () => {
    const { container, instance } = renderComposer();
    flushSync(() => instance.setValue('**early**'));
    instance.focus();

    const editor = await composerEditor(container);
    expect(editor.querySelector('strong')?.textContent).toBe('early');
    expect(document.activeElement).toBe(editor);
    expect(instance.getValue()).toBe('**early**');
  });

  test('a prefilled value shows once it loads', async () => {
    const { container } = renderComposer({ value: 'from *the host*' });
    const editor = await composerEditor(container);
    expect(editor.querySelector('em')?.textContent).toBe('the host');
  });

  test('a prefill that ends in a space keeps it, with the caret after it', async () => {
    const prefill = 'Help me build a workflow that ';
    const { container, instance } = renderComposer({ value: prefill });
    instance.focus();
    const editor = await composerEditor(container);
    await typeInto(editor, 'reports');
    expect(instance.getValue()).toBe(`${prefill}reports`);

    // The same holds for a value the host puts in once the editor is there.
    flushSync(() => instance.setValue(prefill));
    instance.focus();
    await typeInto(editor, 'sends');
    expect(instance.getValue()).toBe(`${prefill}sends`);
  });

  test('the placeholder holds the row until it loads', () => {
    const { container } = renderComposer({ placeholder: 'Ask anything' });
    expect(container.querySelector('.chat-input-placeholder')?.textContent).toBe('Ask anything');
    expect(container.querySelector('.chat-input-editor')).not.toBeNull();
  });
});

describe('the editor as a textbox', () => {
  test('has role textbox, its accessible name, and aria-multiline', async () => {
    const { container } = renderComposer({ composerLabel: 'Message the agent' });
    const editor = await composerEditor(container);
    expect(editor.getAttribute('role')).toBe('textbox');
    expect(editor.getAttribute('aria-label')).toBe('Message the agent');
    expect(editor.getAttribute('aria-multiline')).toBe('true');
    expect(editor.hasAttribute('aria-disabled')).toBe(false);
  });

  test('reports aria-disabled, leaves the tab order and takes no text when disabled', async () => {
    const { container } = renderComposer({ disabled: true });
    const editor = await composerEditor(container);
    expect(editor.getAttribute('aria-disabled')).toBe('true');
    expect(editor.getAttribute('contenteditable')).toBe('false');
    expect(editor.hasAttribute('tabindex')).toBe(false);
  });

  // axe's aria-allowed-attr: a combobox supports neither, open or closed.
  test('a combobox host carries no aria-multiline or aria-placeholder, open or closed', async () => {
    const { container, rerender } = renderComposer({
      composerRole: 'combobox',
      composerAriaExpanded: false,
    });
    const editor = await composerEditor(container);
    expect(editor.getAttribute('role')).toBe('combobox');
    expect(editor.hasAttribute('aria-multiline')).toBe(false);
    expect(editor.hasAttribute('aria-placeholder')).toBe(false);
    await rerender({ composerRole: 'combobox', composerAriaExpanded: true });
    expect(editor.hasAttribute('aria-multiline')).toBe(false);
    expect(editor.hasAttribute('aria-placeholder')).toBe(false);
    await rerender({ composerRole: undefined, composerAriaExpanded: undefined });
    expect(editor.getAttribute('role')).toBe('textbox');
    expect(editor.getAttribute('aria-multiline')).toBe('true');
    expect(editor.getAttribute('aria-placeholder')).toBe('Type a message…');
  });
});
