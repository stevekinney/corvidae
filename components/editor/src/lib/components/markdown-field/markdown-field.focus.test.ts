/// <reference lib="dom" />
/** COR-3744: `focus` puts the caret where the page asks, also when it asks before the editor is ready. */
import { setupHappyDom } from '@lostgradient/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';
import type { EditorView } from '@milkdown/prose/view';
import { afterEach, describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

setupHappyDom();

const [
  { default: MarkdownField },
  { default: MarkdownEditor },
  { default: InFormField },
  { default: FocusEffect },
  { cleanup, render },
] = await Promise.all([
  import('./markdown-field.svelte'),
  import('../markdown-editor/markdown-editor.svelte'),
  import('./markdown-field-in-form-field-harness.svelte'),
  import('./markdown-field-focus-effect.fixture.svelte'),
  import('@testing-library/svelte'),
]);

afterEach(() => cleanup());

const surfaceOf = (container: Element) => container.querySelector<HTMLElement>('.ProseMirror');

async function ready(container: Element): Promise<HTMLElement> {
  await waitUntil(
    () =>
      container.querySelector('.markdown-editor-wrapper')?.getAttribute('data-ready') === 'true',
    { message: 'the editor is ready' },
  );
  await tick();
  const surface = surfaceOf(container);
  if (!surface) throw new Error('The surface is not ready.');
  return surface;
}

/** Whether the element holds the focus. Comparing elements prints the whole document on a failure. */
const isFocused = (element: Element): boolean => document.activeElement === element;

/** The text before the caret in its block, and after it. */
function caretIn(view: EditorView): [string, string] {
  const { $head, empty } = view.state.selection;
  expect(empty).toBe(true);
  const { parent, parentOffset } = $head;
  return [
    parent.textBetween(0, parentOffset),
    parent.textBetween(parentOffset, parent.content.size),
  ];
}

/** `MarkdownEditor` exposes its view, so the caret is read there; `MarkdownField` forwards to it. */
async function mountEditor(props: Record<string, unknown>) {
  const result = render(MarkdownEditor, {
    props: { id: 'editor', label: 'Editor', toolbarEnabled: false, ...props },
  });
  return {
    ...result,
    caret: () => {
      const view = result.component.getView();
      if (!view) throw new Error('The editor has not mounted.');
      return caretIn(view);
    },
  };
}

describe('focus before the editor is ready', () => {
  for (const [name, value, before] of [
    ['a paragraph', 'Ring the plumber', 'Ring the plumber'],
    ['an empty field', '', ''],
    ['a list', 'Buy\n\n- milk\n- bread', 'bread'],
    ['a block of code', 'Run\n\n```\nbun test\n```', 'bun test'],
  ] as const) {
    test(`end is after the last character of ${name}`, async () => {
      const editor = await mountEditor({ value });
      editor.component.focus('end');
      const surface = await ready(editor.container);

      expect(isFocused(surface)).toBe(true);
      expect(editor.caret()).toEqual([before, '']);
    });
  }

  test('start is before the first character', async () => {
    const editor = await mountEditor({ value: 'Ring the plumber' });
    editor.component.focus('start');
    await ready(editor.container);

    expect(editor.caret()).toEqual(['', 'Ring the plumber']);
  });

  test('the last request counts', async () => {
    const editor = await mountEditor({ value: 'Ring the plumber' });
    editor.component.focus('start');
    editor.component.focus('end');
    await ready(editor.container);

    expect(editor.caret()).toEqual(['Ring the plumber', '']);
  });

  test('end is the end of a value that arrived while the editor was loading', async () => {
    const editor = await mountEditor({ value: '' });
    editor.component.focus('end');
    await editor.rerender({ value: 'Ring the plumber' });
    await ready(editor.container);

    expect(editor.caret()).toEqual(['Ring the plumber', '']);
  });

  test('focus the page moves in the same turn, as an opening dialog does, does not end it', async () => {
    const dialog = document.createElement('button');
    document.body.append(dialog);
    const editor = await mountEditor({ value: 'word' });
    editor.component.focus('end');
    dialog.focus();
    const surface = await ready(editor.container);

    expect(isFocused(surface)).toBe(true);
    dialog.remove();
  });

  test('focus the person moves elsewhere in between stays there', async () => {
    const other = document.createElement('input');
    document.body.append(other);
    const editor = await mountEditor({ value: 'word' });
    editor.component.focus('end');
    // A key, not a press: a press alone ends the request (below).
    other.dispatchEvent(new Event('keydown', { bubbles: true }));
    other.focus();
    await ready(editor.container);

    expect(isFocused(other)).toBe(true);
    other.remove();
  });

  test('a request made as the editor reports ready replaces one that still waits', async () => {
    const editor = await mountEditor({
      value: 'Ring the plumber',
      onReady: () => editor.component.focus('end'),
    });
    editor.component.focus('start');
    await ready(editor.container);

    expect(editor.caret()).toEqual(['Ring the plumber', '']);
  });

  test('a press on an empty part of the page in between ends it', async () => {
    const editor = await mountEditor({ value: 'word' });
    editor.component.focus('end');
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    const surface = await ready(editor.container);

    expect(isFocused(surface)).toBe(false);
  });

  test('a press on the place the editor loads in does not', async () => {
    const editor = await mountEditor({ value: 'word' });
    editor.component.focus('end');
    editor.container
      .querySelector('.markdown-editor-surface')!
      .dispatchEvent(new Event('pointerdown', { bubbles: true }));

    expect(isFocused(await ready(editor.container))).toBe(true);
  });

  test('an effect that asks does not ask again once the editor is ready', async () => {
    const { container } = render(FocusEffect);
    const other = container.querySelector<HTMLInputElement>('input[aria-label="Elsewhere"]')!;
    await tick();
    other.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    other.focus();
    await ready(container);

    expect(isFocused(other)).toBe(true);
  });

  test('a switch to the source ends it', async () => {
    const other = document.createElement('input');
    document.body.append(other);
    other.focus();
    const editor = await mountEditor({ value: 'word' });
    editor.component.focus('end');
    await editor.rerender({ mode: 'source' });
    await editor.rerender({ mode: 'wysiwyg' });
    await ready(editor.container);

    expect(isFocused(other)).toBe(true);
    other.remove();
  });
});

describe('focus of a ready editor', () => {
  test('without a place keeps the caret where it was', async () => {
    const editor = await mountEditor({ value: 'Ring the plumber' });
    await ready(editor.container);
    editor.component.focus('end');
    editor.component.focus();

    expect(editor.caret()).toEqual(['Ring the plumber', '']);
  });

  test('puts the caret in the source, too', async () => {
    const editor = await mountEditor({ value: 'word', mode: 'source' });
    const textarea = editor.container.querySelector('textarea')!;
    editor.component.focus('end');

    expect(isFocused(textarea)).toBe(true);
    expect(textarea.selectionStart).toBe(4);
    editor.component.focus('start');
    expect(textarea.selectionStart).toBe(0);
  });
});

describe('MarkdownField', () => {
  test('focuses its editor, asked before it is ready', async () => {
    const field = render(MarkdownField, { props: { id: 'notes', label: 'Notes', value: 'word' } });
    field.component.focus('end');

    expect(isFocused(await ready(field.container))).toBe(true);
  });

  test('takes no focus while disabled', async () => {
    const field = render(MarkdownField, {
      props: { id: 'notes', label: 'Notes', value: 'word', disabled: true },
    });
    field.component.focus('end');
    await ready(field.container);

    expect(isFocused(document.body)).toBe(true);
  });

  test('focuses inside a FormField', async () => {
    const field = render(InFormField);
    field.component.focus('end');

    expect(isFocused(await ready(field.container))).toBe(true);
  });
});
