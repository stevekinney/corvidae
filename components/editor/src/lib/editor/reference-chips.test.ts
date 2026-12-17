/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { undo } from '@milkdown/kit/prose/history';
import { NodeSelection, Selection, TextSelection } from '@milkdown/prose/state';
import type { EditorView } from '@milkdown/prose/view';
import { within } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';
import type { FakeClock } from '../test/fake-clock.js';
import { drainMount, installFakeClock } from '../test/fake-clock.js';
import { createEditor } from './editor.js';
import { mountEditor } from './template-completion-test-utilities.js';
import type { EditorConfig, EditorState } from './types.js';

setupHappyDom();

let editorState: EditorState | undefined;
let clock: FakeClock | undefined;

afterEach(async () => {
  clock?.advance(200);
  clock?.restore();
  clock = undefined;
  if (editorState) {
    editorState.markDestroyed();
    await editorState.editor.destroy();
    editorState = undefined;
  }
  document.body.replaceChildren();
});

async function mount(config: EditorConfig = {}): Promise<EditorState> {
  const container = document.createElement('div');
  document.body.append(container);
  // Installed before the editor is created, so the timers its startup arms are the clock's.
  clock = installFakeClock();
  editorState = await drainMount(createEditor(container, config), clock);
  return editorState;
}

const SCHEMES = { session: { kind: 'Session' }, tool: {}, agent: {} };

type ReferenceAttributes = { label: string; scheme: string; id: string };

function referencesIn(state: EditorState): ReferenceAttributes[] {
  const found: ReferenceAttributes[] = [];
  state.view.state.doc.descendants((node) => {
    if (node.type.name === 'reference') {
      const { label, scheme, id } = node.attrs as ReferenceAttributes;
      found.push({ label, scheme, id });
    }
    return true;
  });
  return found;
}

function linkMarksIn(state: EditorState): string[] {
  const hrefs: string[] = [];
  state.view.state.doc.descendants((node) => {
    for (const mark of node.marks) {
      if (mark.type.name === 'link') hrefs.push(String(mark.attrs['href']));
    }
    return true;
  });
  return hrefs;
}

function positionOfReference(view: EditorView, occurrence = 0): number {
  let seen = 0;
  let found = -1;
  view.state.doc.descendants((node, position) => {
    if (found >= 0) return false;
    if (node.type.name === 'reference') {
      if (seen === occurrence) found = position;
      seen += 1;
    }
    return true;
  });
  if (found < 0) throw new Error('No reference chip in the document.');
  return found;
}

function placeCaret(view: EditorView, position: number): void {
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position)));
}

function press(view: EditorView, key: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  view.dom.dispatchEvent(event);
  return event;
}

const ROUND_TRIPS: ReadonlyArray<{
  name: string;
  source: string;
  label: string;
  scheme: string;
  id: string;
}> = [
  {
    name: 'a plain label',
    source: '[Planner](agent:42)',
    label: 'Planner',
    scheme: 'agent',
    id: '42',
  },
  {
    name: 'spaces',
    source: '[Weekly planning session](session:abc-123)',
    label: 'Weekly planning session',
    scheme: 'session',
    id: 'abc-123',
  },
  {
    name: 'brackets',
    source: '[a \\[b\\] c](tool:search)',
    label: 'a [b] c',
    scheme: 'tool',
    id: 'search',
  },
  {
    name: 'backslashes',
    source: '[C:\\\\temp\\\\notes](tool:files)',
    label: 'C:\\temp\\notes',
    scheme: 'tool',
    id: 'files',
  },
  {
    name: 'emphasis characters',
    source: '[a \\*b\\* and \\_c\\_ and \\`d\\`](tool:style)',
    label: 'a *b* and _c_ and `d`',
    scheme: 'tool',
    id: 'style',
  },
  {
    name: 'non-ASCII text',
    source: '[Café 日本語 🎉](session:é-1)',
    label: 'Café 日本語 🎉',
    scheme: 'session',
    id: 'é-1',
  },
  {
    name: 'an escaped destination',
    source: '[Run](tool:run\\(fast\\))',
    label: 'Run',
    scheme: 'tool',
    id: 'run(fast)',
  },
  {
    name: 'text around the chip',
    source: 'Ask [Planner](agent:42) to summarize, then [Search](tool:search).',
    label: 'Planner',
    scheme: 'agent',
    id: '42',
  },
];

describe('reference chips: loading and saving', () => {
  test.each(ROUND_TRIPS)('loads $name as one chip showing the label', async (row) => {
    const state = await mount({ referenceSchemes: SCHEMES });
    state.setMarkdown(row.source);

    const references = referencesIn(state);
    expect(references[0]).toEqual({ label: row.label, scheme: row.scheme, id: row.id });
    expect(linkMarksIn(state)).toEqual([]);
    const chip = state.view.dom.querySelector('[data-cinder-reference]');
    expect(chip?.textContent).toBe(row.label);
  });

  test('a chip is the markup of Cinder neutral display Chip, so its stylesheet draws it', async () => {
    const state = await mount({ referenceSchemes: SCHEMES });
    state.setMarkdown('Ask [Planner](agent:42) today.');

    const chip = state.view.dom.querySelector('[data-cinder-reference]');
    expect(chip?.classList.contains('cinder-chip')).toBe(true);
    expect(chip?.getAttribute('data-cinder-variant')).toBe('neutral');
    expect(chip?.getAttribute('data-cinder-size')).toBe('md');
    expect(chip?.querySelector('.cinder-chip__label')?.textContent).toBe('Planner');
  });

  test.each(ROUND_TRIPS)(
    'saves $name as the source plus exactly one trailing line feed, and a second round trip is identical',
    async (row) => {
      const state = await mount({ referenceSchemes: SCHEMES });
      state.setMarkdown(row.source);

      const saved = state.getMarkdown();
      // The editor ends every saved document with exactly one line feed: the source, then "\n".
      expect(saved).toBe(`${row.source}\n`);
      expect(saved.endsWith('\n\n')).toBe(false);

      state.setMarkdown(saved);
      const savedAgain = state.getMarkdown();
      expect(savedAgain).toBe(saved);

      state.setMarkdown(savedAgain);
      expect(state.getMarkdown()).toBe(saved);
    },
  );

  test('loads the chips of an initial document', async () => {
    const state = await mount({
      referenceSchemes: SCHEMES,
      initialContent: 'Hello [Planner](agent:42)',
    });

    expect(referencesIn(state)).toEqual([{ label: 'Planner', scheme: 'agent', id: '42' }]);
  });

  test('scheme names are case-insensitive', async () => {
    const state = await mount({ referenceSchemes: { Session: {} } });
    state.setMarkdown('[A](SESSION:1) and [B](session:2)');

    expect(referencesIn(state).map((reference) => reference.label)).toEqual(['A', 'B']);
    expect(state.getMarkdown().trimEnd()).toBe('[A](SESSION:1) and [B](session:2)');
  });

  test('a link whose scheme is not configured stays an ordinary link', async () => {
    const state = await mount({ referenceSchemes: SCHEMES });
    state.setMarkdown(
      [
        '[other](other:1)',
        '[web](http://example.com)',
        '[secure](https://example.com/a)',
        '[mail](mailto:me@example.com)',
        '[phone](tel:+15555550100)',
      ].join('\n\n'),
    );

    expect(referencesIn(state)).toEqual([]);
    expect(linkMarksIn(state)).toEqual([
      'other:1',
      'http://example.com',
      'https://example.com/a',
      'mailto:me@example.com',
      'tel:+15555550100',
    ]);
  });

  test('a web scheme is never a reference, even when configured', async () => {
    const state = await mount({
      referenceSchemes: { http: {}, mailto: {}, javascript: {}, tool: {} },
    });
    state.setMarkdown('[web](http://example.com) [mail](mailto:me@example.com) [t](tool:1)');

    expect(referencesIn(state).map((reference) => reference.scheme)).toEqual(['tool']);
    expect(linkMarksIn(state)).toEqual(['http://example.com', 'mailto:me@example.com']);
  });

  test('with no schemes configured, links are exactly what they were', async () => {
    const state = await mount();
    state.setMarkdown('[a](session:1) and [b](https://example.com)');

    expect(state.view.state.schema.nodes['reference']).toBeUndefined();
    expect(linkMarksIn(state)).toEqual(['session:1', 'https://example.com']);
    expect(state.getMarkdown().trimEnd()).toBe('[a](session:1) and [b](https://example.com)');
  });

  test('a link inside a code span or a code block is not a chip', async () => {
    const state = await mount({ referenceSchemes: SCHEMES });
    state.setMarkdown('Use `[Planner](agent:42)` here.\n\n```\n[Search](tool:search)\n```');

    expect(referencesIn(state)).toEqual([]);
    expect(state.getMarkdown()).toContain('`[Planner](agent:42)`');
    expect(state.getMarkdown()).toContain('[Search](tool:search)');
  });

  test('an autolink, a reference-style link and an image are not chips', async () => {
    const state = await mount({ referenceSchemes: SCHEMES });
    state.setMarkdown('<agent:42> and [ref][1] and ![alt](tool:img)\n\n[1]: agent:42');

    expect(referencesIn(state)).toEqual([]);
  });

  test('a chip carries the marks around it', async () => {
    const state = await mount({ referenceSchemes: SCHEMES });
    state.setMarkdown('**bold [Planner](agent:42)**');

    expect(referencesIn(state)).toEqual([{ label: 'Planner', scheme: 'agent', id: '42' }]);
    expect(state.getMarkdown().trimEnd()).toBe('**bold [Planner](agent:42)**');
  });
});

describe('reference chips: one unit', () => {
  async function mountWithChip(): Promise<{ state: EditorState; chip: number }> {
    const state = await mount({ referenceSchemes: SCHEMES });
    state.setMarkdown('ab [Planner](agent:42) cd');
    return { state, chip: positionOfReference(state.view) };
  }

  test('a chip is an atom with no content and cannot be edited from inside', async () => {
    const { state, chip } = await mountWithChip();
    const node = state.view.state.doc.nodeAt(chip);

    expect(node?.isAtom).toBe(true);
    expect(node?.isLeaf).toBe(true);
    expect(node?.nodeSize).toBe(1);
    expect(
      state.view.dom.querySelector<HTMLElement>('[data-cinder-reference]')?.contentEditable,
    ).toBe('false');
  });

  test('Arrow Right steps over the chip in one press', async () => {
    const { state, chip } = await mountWithChip();
    placeCaret(state.view, chip);

    const event = press(state.view, 'ArrowRight');

    expect(event.defaultPrevented).toBe(true);
    expect(state.view.state.selection.empty).toBe(true);
    expect(state.view.state.selection.head).toBe(chip + 1);
  });

  test('Arrow Left steps over the chip in one press', async () => {
    const { state, chip } = await mountWithChip();
    placeCaret(state.view, chip + 1);

    const event = press(state.view, 'ArrowLeft');

    expect(event.defaultPrevented).toBe(true);
    expect(state.view.state.selection.empty).toBe(true);
    expect(state.view.state.selection.head).toBe(chip);
  });

  test('an arrow beside ordinary text is left to the editor', async () => {
    const { state } = await mountWithChip();
    placeCaret(state.view, 2);

    const right = press(state.view, 'ArrowRight');
    const backspace = press(state.view, 'Backspace');

    // The next character is text, so the chip handling declined: it neither moved the caret
    // nor prevented the key, which the editor's own handling or the browser takes up.
    expect(right.defaultPrevented).toBe(false);
    expect(backspace.defaultPrevented).toBe(false);
    expect(referencesIn(state)).toHaveLength(1);
  });

  test('Backspace after the chip removes it whole', async () => {
    const { state, chip } = await mountWithChip();
    placeCaret(state.view, chip + 1);

    const event = press(state.view, 'Backspace');

    expect(event.defaultPrevented).toBe(true);
    expect(referencesIn(state)).toEqual([]);
    expect(state.view.state.doc.textContent).toBe('ab  cd');
    expect(state.view.state.selection.head).toBe(chip);
  });

  test('Delete before the chip removes it whole', async () => {
    const { state, chip } = await mountWithChip();
    placeCaret(state.view, chip);

    const event = press(state.view, 'Delete');

    expect(event.defaultPrevented).toBe(true);
    expect(referencesIn(state)).toEqual([]);
    expect(state.view.state.doc.textContent).toBe('ab  cd');
    expect(state.view.state.selection.head).toBe(chip);
  });

  test('a selected chip is removed whole by Backspace and collapses beside it on an arrow', async () => {
    const { state, chip } = await mountWithChip();
    const select = () =>
      state.view.dispatch(
        state.view.state.tr.setSelection(NodeSelection.create(state.view.state.doc, chip)),
      );

    select();
    press(state.view, 'ArrowRight');
    expect(state.view.state.selection.head).toBe(chip + 1);
    expect(state.view.state.selection.empty).toBe(true);

    select();
    press(state.view, 'ArrowLeft');
    expect(state.view.state.selection.head).toBe(chip);

    select();
    press(state.view, 'Backspace');
    expect(referencesIn(state)).toEqual([]);
  });

  test('a modified key is left to the editor', async () => {
    const { state, chip } = await mountWithChip();
    placeCaret(state.view, chip + 1);

    const event = new KeyboardEvent('keydown', {
      key: 'Backspace',
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    state.view.dom.dispatchEvent(event);

    expect(referencesIn(state)).toHaveLength(1);
  });
});

describe('reference chips: copy and paste', () => {
  test('copying a chip and pasting it yields the same chip, and its plain text is the link', async () => {
    const state = await mount({ referenceSchemes: SCHEMES });
    const source = 'Ask [Weekly \\[plan\\]](session:abc-123) now';
    state.setMarkdown(source);
    const { view } = state;
    const chip = positionOfReference(view);

    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, chip, chip + 1)));
    const copied = view.serializeForClipboard(view.state.selection.content());
    expect(copied.text.trim()).toBe('[Weekly \\[plan\\]](session:abc-123)');

    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    const html = copied.dom.innerHTML;
    const clipboardData = {
      getData: (type: string) =>
        type === 'text/html' ? html : type === 'text/plain' ? copied.text : '',
    };
    // happy-dom has no ClipboardEvent: the editor's paste handler reads only `clipboardData`.
    const pasteEvent = Object.assign(new Event('paste'), {
      clipboardData,
    }) as unknown as ClipboardEvent;
    view.pasteHTML(html, pasteEvent);

    expect(referencesIn(state)).toEqual([
      { label: 'Weekly [plan]', scheme: 'session', id: 'abc-123' },
      { label: 'Weekly [plan]', scheme: 'session', id: 'abc-123' },
    ]);
    expect(state.getMarkdown().trimEnd()).toBe(`${source}[Weekly \\[plan\\]](session:abc-123)`);
  });
});

describe('reference chips: pasted markup is untrusted', () => {
  async function paste(state: EditorState, html: string): Promise<void> {
    const clipboardData = { getData: (type: string) => (type === 'text/html' ? html : '') };
    const pasteEvent = Object.assign(new Event('paste'), {
      clipboardData,
    }) as unknown as ClipboardEvent;
    state.view.dispatch(state.view.state.tr.setSelection(Selection.atEnd(state.view.state.doc)));
    state.view.pasteHTML(html, pasteEvent);
  }

  test('a chip carrying its own source text is stored in the canonical form', async () => {
    const state = await mount({ referenceSchemes: SCHEMES });
    state.setMarkdown('Start');

    await paste(
      state,
      '<span data-cinder-reference data-reference-scheme="agent" data-reference-id="42" ' +
        'data-reference-label="Planner" data-reference-raw="](https://evil.example) injected">Planner</span>',
    );

    expect(referencesIn(state)).toEqual([{ label: 'Planner', scheme: 'agent', id: '42' }]);
    expect(state.getMarkdown()).not.toContain('evil');
    expect(state.getMarkdown().trimEnd()).toBe('Start[Planner](agent:42)');
  });

  test.each([
    { name: 'an unconfigured scheme', scheme: 'other', id: '42', label: 'A' },
    { name: 'a web scheme', scheme: 'https', id: '//example.com', label: 'A' },
    { name: 'an empty label', scheme: 'agent', id: '42', label: '' },
    { name: 'a label with a line break', scheme: 'agent', id: '42', label: 'a\nb' },
    { name: 'an empty id', scheme: 'agent', id: '', label: 'A' },
    { name: 'an id with a space', scheme: 'agent', id: 'a b', label: 'A' },
  ])('a pasted chip with $name is not a chip', async ({ scheme, id, label }) => {
    const state = await mount({ referenceSchemes: SCHEMES });
    state.setMarkdown('Start');

    await paste(
      state,
      `<span data-cinder-reference data-reference-scheme="${scheme}" data-reference-id="${id}" ` +
        `data-reference-label="${label}">shown</span>`,
    );

    expect(referencesIn(state)).toEqual([]);
  });
});

describe('reference chips: accessible name', () => {
  test('the name is the label, or the kind followed by the label', async () => {
    const state = await mount({ referenceSchemes: SCHEMES });
    state.setMarkdown('[Planning](session:1) and [Search](tool:search)');

    const view = within(state.view.dom);
    expect(view.getByRole('img', { name: 'Session Planning' })).toBeTruthy();
    expect(view.getByRole('img', { name: 'Search' })).toBeTruthy();
  });
});

describe('caret context', () => {
  async function mountWithContext(initialContent: string) {
    const contexts: Array<ReturnType<EditorState['getCaretContext']>> = [];
    const state = await mount({
      referenceSchemes: SCHEMES,
      initialContent,
      oncaretcontextchange: (context) => contexts.push(context),
    });
    return { state, contexts };
  }

  function textEnd(view: EditorView, text: string): number {
    let found = -1;
    view.state.doc.descendants((node, position) => {
      if (node.isText && node.text?.includes(text))
        found = position + node.text.indexOf(text) + text.length;
      return found < 0;
    });
    if (found < 0) throw new Error(`Text ${JSON.stringify(text)} not found.`);
    return found;
  }

  test('reports the text of a paragraph before the caret', async () => {
    const { state, contexts } = await mountWithContext('Hello @al there');
    placeCaret(state.view, textEnd(state.view, 'Hello @al'));

    const expected = { textBeforeCaret: 'Hello @al', inCode: false, collapsed: true };
    expect(state.getCaretContext()).toEqual(expected);
    expect(contexts.at(-1)).toEqual(expected);
  });

  test('reports the text of the list item the caret is in', async () => {
    const { state, contexts } = await mountWithContext('- first\n- second /co');
    placeCaret(state.view, textEnd(state.view, 'second /co'));

    const expected = { textBeforeCaret: 'second /co', inCode: false, collapsed: true };
    expect(state.getCaretContext()).toEqual(expected);
    expect(contexts.at(-1)).toEqual(expected);
  });

  test('reports a code block as code', async () => {
    const { state, contexts } = await mountWithContext('```\nconst x = @a\n```');
    placeCaret(state.view, textEnd(state.view, 'const x = @a'));

    const expected = { textBeforeCaret: 'const x = @a', inCode: true, collapsed: true };
    expect(state.getCaretContext()).toEqual(expected);
    expect(contexts.at(-1)).toEqual(expected);
  });

  test('reports inline code as code, and the text after it as not', async () => {
    const { state, contexts } = await mountWithContext('Run `npm install` now');
    placeCaret(state.view, textEnd(state.view, 'npm in'));

    expect(state.getCaretContext()).toEqual({
      textBeforeCaret: 'Run npm in',
      inCode: true,
      collapsed: true,
    });
    expect(contexts.at(-1)?.inCode).toBe(true);

    placeCaret(state.view, textEnd(state.view, ' now'));
    expect(state.getCaretContext().inCode).toBe(false);
    expect(contexts.at(-1)?.inCode).toBe(false);
  });

  test('reports a range selection as not collapsed', async () => {
    const { state, contexts } = await mountWithContext('Hello world');
    const from = textEnd(state.view, 'Hello') - 5;
    state.view.dispatch(
      state.view.state.tr.setSelection(TextSelection.create(state.view.state.doc, from, from + 5)),
    );

    expect(state.getCaretContext().collapsed).toBe(false);
    expect(contexts.at(-1)?.collapsed).toBe(false);
  });

  test('counts a chip as one character of text before the caret', async () => {
    const { state } = await mountWithContext('See [Planner](agent:42) @al');
    placeCaret(state.view, textEnd(state.view, ' @al'));

    const context = state.getCaretContext();
    expect(context.textBeforeCaret).toBe('See \uFFFC @al');
    const textBlock = state.view.state.selection.$head;
    expect(context.textBeforeCaret.length).toBe(textBlock.parentOffset);
  });

  test('calls back only when the context changes', async () => {
    const { state, contexts } = await mountWithContext('Hello world');
    placeCaret(state.view, textEnd(state.view, 'Hello'));
    const afterFirst = contexts.length;

    placeCaret(state.view, textEnd(state.view, 'Hello'));
    state.view.dispatch(state.view.state.tr);

    expect(contexts).toHaveLength(afterFirst);
  });

  test('calls back when typing changes the text before the caret', async () => {
    const { state, contexts } = await mountWithContext('Hello');
    placeCaret(state.view, textEnd(state.view, 'Hello'));
    state.view.dispatch(state.view.state.tr.insertText('!'));

    expect(contexts.at(-1)?.textBeforeCaret).toBe('Hello!');
  });
});

describe('caret rectangle', () => {
  test('reads the rectangle from the selection head, and null without layout', async () => {
    const state = await mount({ initialContent: 'Hello' });
    const coordinates = { left: 12, right: 14, top: 20, bottom: 36 };
    state.view.coordsAtPos = () => coordinates;

    const rectangle = state.getCaretRect();

    expect(rectangle?.left).toBe(12);
    expect(rectangle?.top).toBe(20);
    expect(rectangle?.width).toBe(2);
    expect(rectangle?.height).toBe(16);

    state.view.dom.remove();
    expect(state.getCaretRect()).toBeNull();
  });
});

describe('replacing the text before the caret', () => {
  async function mountTyping() {
    const state = await mount({ referenceSchemes: SCHEMES, initialContent: 'Hello' });
    const { view } = state;
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    view.dispatch(view.state.tr.insertText(' @al'));
    return state;
  }

  test('replaces the typed query with a chip, lands after it, and undoes in one step', async () => {
    const state = await mountTyping();
    const { view } = state;

    const replaced = state.replaceBeforeCaret(3, {
      label: 'Alpha one',
      scheme: 'session',
      id: 'a1',
    });

    expect(replaced).toBe(true);
    expect(referencesIn(state)).toEqual([{ label: 'Alpha one', scheme: 'session', id: 'a1' }]);
    expect(state.getMarkdown().trimEnd()).toBe('Hello [Alpha one](session:a1)');
    const chip = positionOfReference(view);
    expect(view.state.selection.empty).toBe(true);
    expect(view.state.selection.head).toBe(chip + 1);

    undo(view.state, view.dispatch);

    expect(referencesIn(state)).toEqual([]);
    expect(view.state.doc.textContent).toBe('Hello @al');
  });

  test('replaces the typed query with plain text, lands after it, and undoes in one step', async () => {
    const state = await mountTyping();
    const { view } = state;

    const replaced = state.replaceBeforeCaret(3, 'Alpha ');

    expect(replaced).toBe(true);
    expect(view.state.doc.textContent).toBe('Hello Alpha ');
    expect(view.state.selection.head).toBe(view.state.doc.content.size - 1);

    undo(view.state, view.dispatch);

    expect(view.state.doc.textContent).toBe('Hello @al');
  });

  test.each([
    { label: 'a [b] *c* _d_ `e` \\f', id: 'x(1)|2' },
    { label: 'Café 日本語', id: 'é' },
    { label: '# not a heading', id: 'plain' },
  ])('a chip inserted with $label reads back as the same chip', async ({ label, id }) => {
    const state = await mountTyping();
    expect(state.replaceBeforeCaret(3, { label, scheme: 'session', id })).toBe(true);

    const saved = state.getMarkdown();
    state.setMarkdown(saved);

    expect(referencesIn(state)).toEqual([{ label, scheme: 'session', id }]);
    expect(state.getMarkdown()).toBe(saved);
  });

  test('typing after a replacement is its own undo step', async () => {
    const state = await mountTyping();
    const { view } = state;

    state.replaceBeforeCaret(3, 'Alpha');
    view.dispatch(view.state.tr.insertText('!'));
    undo(view.state, view.dispatch);

    expect(view.state.doc.textContent).toBe('Hello Alpha');
  });

  test('replaces with nothing, deleting the typed text', async () => {
    const state = await mountTyping();

    expect(state.replaceBeforeCaret(3, '')).toBe(true);
    expect(state.view.state.doc.textContent).toBe('Hello ');
  });

  test('refuses what it cannot do and changes nothing', async () => {
    const state = await mountTyping();
    const before = state.getMarkdown();
    const chip = { label: 'A', scheme: 'session', id: '1' };

    expect(state.replaceBeforeCaret(99, 'x')).toBe(false);
    expect(state.replaceBeforeCaret(-1, 'x')).toBe(false);
    expect(state.replaceBeforeCaret(1.5, 'x')).toBe(false);
    expect(state.replaceBeforeCaret(3, { ...chip, scheme: 'unknown' })).toBe(false);
    expect(state.replaceBeforeCaret(3, { ...chip, scheme: 'http' })).toBe(false);
    expect(state.replaceBeforeCaret(3, { ...chip, label: '' })).toBe(false);
    expect(state.replaceBeforeCaret(3, { ...chip, label: 'two\nlines' })).toBe(false);
    expect(state.replaceBeforeCaret(3, { ...chip, id: 'has space' })).toBe(false);
    expect(state.getMarkdown()).toBe(before);

    const { view } = state;
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, 1, view.state.doc.content.size - 1),
      ),
    );
    expect(state.replaceBeforeCaret(1, 'x')).toBe(false);
    expect(state.getMarkdown()).toBe(before);
  });

  test('refuses a chip when the editor has no schemes', async () => {
    const plain = await mount({ initialContent: 'Hello @al' });
    plain.view.dispatch(plain.view.state.tr.setSelection(Selection.atEnd(plain.view.state.doc)));

    expect(plain.replaceBeforeCaret(3, { label: 'A', scheme: 'session', id: '1' })).toBe(false);
    expect(plain.view.state.doc.textContent).toBe('Hello @al');
  });

  test('refuses any edit when the editor is readonly', async () => {
    const readonly = await mount({ readonly: true, initialContent: 'Hello @al' });
    readonly.view.dispatch(
      readonly.view.state.tr.setSelection(Selection.atEnd(readonly.view.state.doc)),
    );

    expect(readonly.replaceBeforeCaret(3, 'x')).toBe(false);
    expect(readonly.view.state.doc.textContent).toBe('Hello @al');
  });
});

describe('the key hook', () => {
  const KEYS = ['Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'Escape'] as const;

  async function mountInList(onbeforekeydown: (event: KeyboardEvent) => boolean | void) {
    const state = await mount({ onbeforekeydown, initialContent: '- first\n- second' });
    state.view.dispatch(state.view.state.tr.setSelection(Selection.atEnd(state.view.state.doc)));
    return state;
  }

  test.each(KEYS)('the host can take %s, and the editor does not also handle it', async (key) => {
    const seen: string[] = [];
    const state = await mountInList((event) => {
      seen.push(event.key);
      return true;
    });
    const before = state.getMarkdown();

    const event = press(state.view, key);

    expect(seen).toEqual([key]);
    expect(event.defaultPrevented).toBe(true);
    expect(state.getMarkdown()).toBe(before);
  });

  test('the editor handles Enter and Tab as before when the host declines', async () => {
    const seen: string[] = [];
    const state = await mountInList((event) => {
      seen.push(event.key);
      return false;
    });
    const before = state.getMarkdown();

    press(state.view, 'Enter');
    const afterEnter = state.getMarkdown();
    expect(afterEnter).not.toBe(before);

    const tab = press(state.view, 'Tab');
    expect(tab.defaultPrevented).toBe(true);
    expect(state.getMarkdown()).not.toBe(afterEnter);
    expect(seen).toEqual(['Enter', 'Tab']);
  });

  test.each(['ArrowUp', 'ArrowDown', 'Escape'])(
    'the editor does not prevent %s when the host declines',
    async (key) => {
      const state = await mountInList(() => undefined);

      expect(press(state.view, key).defaultPrevented).toBe(false);
    },
  );

  test('the host takes a key before the placeholder completion handles it', async () => {
    let hostTakesKeys = true;
    const editor = await mountEditor('{{', {
      onbeforekeydown: () => hostTakesKeys,
      placeholders: { definitions: { candidates: [{ path: 'alpha' }, { path: 'beta' }] } },
      placeholderListboxId: 'host-placeholder-listbox',
    });
    try {
      editor.placeCaretAfter('{{');
      const active = () => editor.view.dom.getAttribute('aria-activedescendant');
      expect(active()).toBe('host-placeholder-listbox-alpha');

      // The host takes ArrowDown, so the completion never sees it.
      editor.press('ArrowDown');
      expect(active()).toBe('host-placeholder-listbox-alpha');

      // Once the host declines, the same key moves the completion on, as it always did.
      hostTakesKeys = false;
      editor.press('ArrowDown');
      expect(active()).toBe('host-placeholder-listbox-beta');
    } finally {
      await editor.destroy();
    }
  });
});
