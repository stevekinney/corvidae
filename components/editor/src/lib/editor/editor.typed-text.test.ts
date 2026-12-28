/// <reference lib="dom" />
/**
 * Text typed as plain characters comes back as the characters typed: the serializer escapes a
 * character only where leaving it bare would change how the Markdown parses, and a delimiter typed
 * with whitespace on its inner side does not start a formatting run.
 */
import { renderMarkdown } from '@lostgradient/markdown';
import { setupHappyDom } from '@lostgradient/testing';
import { commandModifier, pasteInto, pressKey } from '@lostgradient/testing/content-editable';
import type { EditorView } from '@milkdown/prose/view';
import { afterEach, describe, expect, test } from 'bun:test';
import { TextSelection } from 'prosemirror-state';
import { createEditor } from './editor.ts';
import { createRichComposer } from './rich-composer.ts';
import type { EditorConfig, EditorState } from './types.ts';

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

async function editorWith(
  initialContent = '',
  config: Omit<EditorConfig, 'initialContent'> = {},
): Promise<EditorState> {
  const container = document.createElement('div');
  document.body.append(container);
  const state = await createEditor(container, { ...config, initialContent });
  editors.push(state);
  return state;
}

/** The engine as the message composer (`createRichComposer`) configures it. */
const COMPOSER: EditorConfig = { bareAddressesAsText: true };

describe('a bare address', () => {
  test('loads as a link in an editor with the default configuration, as on main', async () => {
    const state = await editorWith();
    state.setMarkdown('see https://example.com/a_b now');
    expect(state.view.dom.querySelector('a')?.getAttribute('href')).toBe('https://example.com/a_b');
  });

  test('is gone on with after its last character once the composer is focused at its end (COR-3265)', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const composer = await createRichComposer(container, {
      markdown: '',
      label: 'Message',
      readonly: false,
      onChange: () => {},
      onKeyDown: () => false,
      onPaste: () => false,
    });
    try {
      // Text put back inside the draft leaves the caret there, and a plain focus keeps it.
      composer.setMarkdown('See https://example.com');
      composer.holdPosition('inside');
      composer.restoreAt('no such place', '/a');
      composer.restoreAt('inside', '/b');
      composer.focus();
      composer.holdPosition('kept');
      const more = (id: string) => composer.markdownWith([{ id, text: '!' }]);
      expect(more('kept')).toBe('See https://example.com/b!/a');

      composer.focus('end');
      expect(document.activeElement).toBe(composer.element);
      composer.holdPosition('end');
      expect(more('end')).toBe('See https://example.com/b/a!');
    } finally {
      await composer.destroy();
    }
  });

  test('stays text in the composer, which sends it as written', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const composer = await createRichComposer(container, {
      markdown: '',
      label: 'Message',
      readonly: false,
      onChange: () => {},
      onKeyDown: () => false,
      onPaste: () => false,
    });
    try {
      composer.setMarkdown('see https://example.com/a_b now');
      expect(composer.element.querySelector('a')).toBeNull();
      expect(composer.getMarkdown()).toBe('see https://example.com/a_b now');
    } finally {
      await composer.destroy();
    }
  });
});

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

test('concurrent composers handle typed links and Markdown paste on the first edit', async () => {
  const [typing, pasting] = await Promise.all([editorWith('', COMPOSER), editorWith('', COMPOSER)]);
  type(typing.view, '[Review](https://example.org) now');
  await pasteInto(pasting.view.dom, { text: '**Approved**' });
  const link = typing.view.dom.querySelector('a');
  expect(link?.getAttribute('href')).toBe('https://example.org');
  expect(link?.textContent).toBe('Review');
  expect(typing.view.state.doc.textContent).toBe('Review now');
  expect(pasting.view.dom.querySelector('strong')?.textContent).toBe('Approved');
});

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

  test('asterisks format inside a word, as CommonMark has them; underscores do not', async () => {
    const state = await editorWith();
    type(state.view, 'foo**bar** and snake__case__name');
    expect(state.getMarkdown()).toBe('foo**bar** and snake__case__name\n');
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

/** The formatting the editor draws for what it holds. */
function drawn(view: EditorView): string[] {
  return ['strong', 'em', 'code', 'a'].filter((tag) => view.dom.querySelector(tag) !== null);
}

const FORMATTED_PIECE =
  'Check **the photo** and *this* with `code` and [a link](https://example.com/a_b)';

/** How text reaches the editor in one piece: committed through its text input, or pasted. */
const ARRIVALS: [string, (view: EditorView, text: string) => Promise<void> | void][] = [
  ['filled', commit],
  [
    'pasted',
    async (view, text) => {
      await pasteInto(view.dom, { text });
    },
  ],
];

describe.each(ARRIVALS)('Markdown %s in one piece shows as if typed', (_how, arrive) => {
  test('its formatting closed mid-text shows formatted and is sent as it arrived', async () => {
    const state = await editorWith();
    await arrive(state.view, FORMATTED_PIECE);
    expect(drawn(state.view)).toEqual(['strong', 'em', 'code', 'a']);
    expect(state.getMarkdown()).toBe(`${FORMATTED_PIECE}\n`);
  });

  test('two runs of the same format both show', async () => {
    const state = await editorWith();
    await arrive(state.view, '**a** and **b**');
    expect(state.view.dom.querySelectorAll('strong')).toHaveLength(2);
    expect(state.getMarkdown()).toBe('**a** and **b**\n');
  });

  test.each([
    'snake_case_name',
    '2 * 3 * 4',
    'https://example.com/a_b_c?x=1&y=2',
    'src/lib/chat_input.ts:12',
    'a & b',
    '50% (roughly)',
  ])('%p comes back with no backslash and draws nothing', async (text) => {
    const state = await editorWith('', COMPOSER);
    await arrive(state.view, text);
    expect(state.getMarkdown()).toBe(`${text}\n`);
    expect(drawn(state.view)).toEqual([]);
  });

  test.each(['see <https://x.y> now', 'see [https://x.y](https://x.y) now'])(
    '%p, an address written as a link, stays a link',
    async (text) => {
      const state = await editorWith();
      await arrive(state.view, text);
      expect(state.view.dom.querySelector('a')?.getAttribute('href')).toBe('https://x.y');
    },
  );

  test('its spaces at either end stay', async () => {
    const state = await editorWith();
    type(state.view, 'Say');
    await arrive(state.view, ' **hi** ');
    type(state.view, 'there');
    expect(state.getMarkdown()).toBe('Say **hi** there\n');
  });

  test('inside inline code it stays as it arrived', async () => {
    const state = await editorWith('a `bc` d\n');
    const { view } = state;
    const inside = view.state.doc.textContent.indexOf('c') + 1;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, inside)));
    await arrive(view, '**x**');
    expect(view.dom.querySelector('strong')).toBeNull();
    expect(view.dom.querySelector('code')?.textContent).toBe('b**x**c');
  });

  test('into a code block it stays as it arrived', async () => {
    const state = await editorWith('```\nx\n```\n');
    const { view } = state;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
    await arrive(view, '**not bold** and *not this*');
    expect(view.dom.querySelector('strong, em')).toBeNull();
    expect(state.getMarkdown()).toBe('```\n**not bold** and *not this*x\n```\n');
  });
});

describe('a plain-text paste', () => {
  test('gives the document the same text filled in one piece gives', async () => {
    const filled = await editorWith();
    commit(filled.view, FORMATTED_PIECE);
    const pasted = await editorWith();
    await pasteInto(pasted.view.dom, { text: FORMATTED_PIECE });
    // Each editor builds its own schema, so the documents are compared as data.
    expect(pasted.view.state.doc.toJSON()).toEqual(filled.view.state.doc.toJSON());
  });

  // Round 2 made each line a paragraph; the text is Markdown source now (round 3), where a single
  // line break stays a line break in its paragraph, as `setMarkdown` reads it.
  test('of several lines reads them as Markdown, each line formatted', async () => {
    const state = await editorWith();
    await pasteInto(state.view.dom, { text: 'first **one**\nsecond *two*\nthird' });
    expect(state.getMarkdown()).toBe('first **one**\nsecond *two*\nthird\n');
  });

  // Command or Control, Shift and V: the platform's paste as plain text.
  test.each([
    ['as text', { text: '**x** and *y*' }],
    ['as unformatted HTML', { text: '**x** and *y*', html: '<p>**x** and *y*</p>' }],
  ])('with Shift held stays as it was pasted, %s', async (_how, data) => {
    const formatted = await editorWith();
    await pasteInto(formatted.view.dom, data);
    expect(drawn(formatted.view)).toEqual(['strong', 'em']);

    const state = await editorWith();
    await pressKey(state.view.dom, 'v', { ...commandModifier(), shiftKey: true });
    await pasteInto(state.view.dom, data);
    expect(drawn(state.view)).toEqual([]);
    expect(state.view.state.doc.textContent).toBe('**x** and *y*');
  });
});

test('text that arrives while an input method composes stays as it arrived', async () => {
  const state = await editorWith();
  const { view } = state;
  view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  expect(view.composing).toBe(true);
  commit(view, '**x** y');
  expect(drawn(view)).toEqual([]);
  expect(view.state.doc.textContent).toBe('**x** y');
});

/**
 * One oracle for text that arrives in one piece (COR-3205 round 3): filling it, pasting it as plain
 * text, pasting it from a code editor (HTML that wraps it in spans and blocks) and `setMarkdown`
 * give the same document and send the same Markdown, which set again gives the same document. The
 * engine is configured as the composer configures it.
 */
describe('fill, paste and setMarkdown read text as the same Markdown', () => {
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
    FORMATTED_PIECE,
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

  /** A copy from a code editor: each line in a block of styled spans, its text the plain flavor. */
  function codeEditorHtml(text: string): string {
    const escaped = (line: string) =>
      line.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return text
      .split('\n')
      .map((line) => `<div><span style="color: #0451a5">${escaped(line)}</span><br></div>`)
      .join('');
  }

  type Arrive = (state: EditorState, text: string) => Promise<void> | void;
  const set: Arrive = (state, text) => state.setMarkdown(text);
  /** The other ways text arrives, each held to what `set` gives. */
  const ARRIVE: [string, Arrive][] = [
    ['filled', (state, text) => commit(state.view, text)],
    ['pasted', async (state, text) => void (await pasteInto(state.view.dom, { text }))],
    [
      'pasted from a code editor',
      async (state, text) =>
        void (await pasteInto(state.view.dom, { text, html: codeEditorHtml(text) })),
    ],
  ];

  /** The document as data; a heading's id carries its editor's own prefix, so it is left out. */
  function documentOf(state: EditorState): unknown {
    return JSON.parse(
      JSON.stringify(state.view.state.doc.toJSON(), (key, value: unknown) =>
        key === 'id' ? undefined : value,
      ),
    );
  }

  async function arrived(
    arrive: Arrive,
    text: string,
    initialContent = '',
    caret?: number,
  ): Promise<{ document: unknown; markdown: string }> {
    const state = await editorWith(initialContent, COMPOSER);
    if (caret !== undefined) {
      state.view.dispatch(
        state.view.state.tr.setSelection(TextSelection.create(state.view.state.doc, caret)),
      );
    }
    await arrive(state, text);
    return { document: documentOf(state), markdown: state.getMarkdown() };
  }

  test.each(CORPUS)('%p', async (text) => {
    const expected = await arrived(set, text);
    for (const [how, arrive] of ARRIVE) {
      expect({ how, ...(await arrived(arrive, text)) }).toEqual({ how, ...expected });
    }
    // What is sent, set again, gives the same document.
    const again = await arrived(set, expected.markdown);
    expect(again.document).toEqual(expected.document);
    if (TYPED.includes(text)) expect(expected.markdown).toBe(`${text}\n`);
  });

  test.each(ARRIVE)(
    '%s between two words gives what the whole line set gives',
    async (_how, arrive) => {
      const expected = await arrived(set, 'before **mid** after');
      // The caret after `before `: one past the paragraph's start, then seven characters.
      expect(await arrived(arrive, '**mid** ', 'before after\n', 8)).toEqual(expected);
    },
  );
});
