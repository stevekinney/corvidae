/// <reference lib="dom" />
/**
 * Text typed as plain characters comes back as the characters typed: the serializer escapes a
 * character only where leaving it bare would change how the Markdown parses, and a delimiter typed
 * with whitespace on its inner side does not start a formatting run.
 */
import { renderMarkdown } from '@lostgradient/markdown';
import { setupHappyDom } from '@lostgradient/testing';
import type { EditorView } from '@milkdown/prose/view';
import { afterEach, describe, expect, test } from 'bun:test';
import { createEditor } from './editor.ts';
import type { EditorState } from './types.ts';

setupHappyDom();

const editors: EditorState[] = [];

afterEach(async () => {
  for (const state of editors.splice(0)) {
    state.markDestroyed();
    state.clearPendingTimers();
    await state.editor.destroy();
  }
  document.body.replaceChildren();
});

async function editorWith(initialContent = ''): Promise<EditorState> {
  const container = document.createElement('div');
  document.body.append(container);
  const state = await createEditor(container, { initialContent });
  editors.push(state);
  return state;
}

/** Types `text` one character at a time through the editor's text input, so input rules run. */
function type(view: EditorView, text: string): void {
  for (const character of text) {
    const { from, to } = view.state.selection;
    const insert = () => view.state.tr.insertText(character, from, to);
    const handled = view.someProp('handleTextInput', (handler) =>
      handler(view, from, to, character, insert),
    );
    if (!handled) view.dispatch(insert());
  }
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

describe('typed text serializes as typed', () => {
  test.each([
    'snake_case_name',
    '2 * 3 * 4',
    'https://example.com/a_b_c?x=1&y=2',
    'src/lib/chat_input.ts:12',
    'a & b',
    '50% (roughly)',
  ])('%p typed through input rules comes back with no backslash', async (typed) => {
    const state = await editorWith();
    type(state.view, typed);
    expect(state.getMarkdown()).toBe(`${typed}\n`);
  });

  test.each(['Array<T>', '__init__', '*not emphasis*', '# not a heading', '[not a link](x)'])(
    '%p inserted past the input rules renders as the same plain text',
    async (typed) => {
      const state = await editorWith();
      state.view.dispatch(state.view.state.tr.insertText(typed));
      const markdown = state.getMarkdown();
      expect(markdown).toContain('\\');
      expect(rendered(markdown)).toEqual({ text: typed, formatted: false });
    },
  );

  test('a delimiter with text on its inner side still formats what is typed', async () => {
    const state = await editorWith();
    type(state.view, 'a *b* and **c** and ~d~');
    expect(state.getMarkdown()).toBe('a *b* and **c** and ~~d~~\n');
  });

  test('text typed after a typed link is not part of the link', async () => {
    const state = await editorWith();
    type(state.view, 'see [docs](https://example.com) now');
    expect(state.getMarkdown()).toBe('see [docs](https://example.com) now\n');
  });

  test('a delimiter with whitespace on its inner side stays a character', async () => {
    const state = await editorWith();
    type(state.view, 'x ** y ** and ~ z ~');
    expect(state.getMarkdown()).toBe('x ** y ** and ~ z ~\n');
  });

  test('loaded Markdown comes back byte for byte, its own needed escape included', async () => {
    // One escape is enough to keep `*stars*` literal; code keeps its backslashes as written.
    const source = 'Use snake_case, *emphasis* and *stars\\*.\n\n```ts\nconst a_b = "\\\\";\n```\n';
    const state = await editorWith(source);
    expect(state.getMarkdown()).toBe(source);
  });

  test('an escape the source did not need is dropped, and the text reads the same', async () => {
    const state = await editorWith('\\*stars\\* and snake\\_case\n');
    const markdown = state.getMarkdown();
    expect(markdown).toBe('*stars\\* and snake_case\n');
    expect(rendered(markdown)).toEqual({ text: '*stars* and snake_case', formatted: false });
  });
});

/**
 * Delivers `text` through the editor's text input in one piece, as an input method's commit,
 * dictation or a browser test's fill does: one text input for all of it.
 */
function commit(view: EditorView, text: string): void {
  const { from, to } = view.state.selection;
  const insert = () => view.state.tr.insertText(text, from, to);
  const handled = view.someProp('handleTextInput', (handler) =>
    handler(view, from, to, text, insert),
  );
  if (!handled) view.dispatch(insert());
}

describe('text that arrives in one piece', () => {
  // Each ended with an input rule's match shorter than the text, which threw and dropped the text.
  test.each([
    ['plain text', 'plain words here', false],
    ['a link', 'shared chat evidence [source](https://example.com/evidence)', true],
    ['bold', 'see **this**', true],
    ['inline code', 'use `npm i`', true],
  ])('%s is kept, and formats as it would typed', async (_name, text, formatted) => {
    const state = await editorWith();
    commit(state.view, text);
    const markdown = state.getMarkdown();
    expect(markdown).toBe(`${text}\n`);
    expect(rendered(markdown).formatted).toBe(formatted);
  });

  test('a format waiting for the next character covers all of it', async () => {
    const state = await editorWith();
    const { view } = state;
    const strong = view.state.schema.marks['strong']!;
    view.dispatch(view.state.tr.addStoredMark(strong.create()));
    commit(view, 'bold words');
    expect(state.getMarkdown()).toBe('**bold words**\n');
  });
});
