/// <reference lib="dom" />
import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';

import { undo } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { requiredInstance, setupHappyDom } from '@lostgradient/testing';
import { quietFor } from '@lostgradient/testing/wait-until';

import { codeEditorLoaders, languageLoaders } from './code-editor-loaders.ts';
import type { CodeEditorLanguage, CodeEditorProps } from './code-editor.types.ts';

setupHappyDom();

const { cleanup, fireEvent, render, waitFor } = await import('@testing-library/svelte');
const { default: CodeEditor } = await import('./code-editor.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

type Rendered = { container: HTMLElement };

const base = { id: 'source', label: 'Source', name: 'source' } satisfies CodeEditorProps;

function textareaOf(view: Rendered): HTMLTextAreaElement {
  return requiredInstance(view.container.querySelector('textarea'), HTMLTextAreaElement);
}

async function mountedView(view: Rendered): Promise<EditorView> {
  await waitFor(() => expect(view.container.querySelector('.cm-editor')).not.toBeNull());
  const editor = EditorView.findFromDOM(
    requiredInstance(view.container.querySelector('.cm-editor'), HTMLElement),
  );
  if (editor === null) throw new Error('The CodeMirror view was not found.');
  return editor;
}

/** An edit as a person makes it, at the given offsets. */
function type(editor: EditorView, insert: string, from = editor.state.doc.length, to = from): void {
  editor.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + insert.length },
    userEvent: 'input.type',
  });
}

/** A form holding one CodeEditor, and the entries it would submit. */
function renderInForm(props: Partial<CodeEditorProps>) {
  const form = document.createElement('form');
  form.id = 'source-form';
  document.body.append(form);
  const view = render(CodeEditor, { ...base, form: form.id, ...props });
  form.append(view.container);
  return { form, view, entries: () => new FormData(form).getAll('source') };
}

function keydown(target: Element, keyCode: number, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  // CodeMirror resolves keys from the legacy key code, which the event initializer omits.
  Object.defineProperty(event, 'keyCode', { value: keyCode });
  target.dispatchEvent(event);
  return event;
}

describe('CodeEditor — the textarea is the form control', () => {
  test('submits an edit made before the editor loads, and keeps it when it does', async () => {
    const onValueChange = mock();
    const { view, entries } = renderInForm({ value: 'one', onValueChange });
    const textarea = textareaOf(view);
    expect(view.container.querySelector('.cm-editor')).toBeNull();

    await fireEvent.input(textarea, { target: { value: 'one two' } });
    expect(entries()).toEqual(['one two']);
    expect(onValueChange).toHaveBeenCalledWith('one two');

    const editor = await mountedView(view);
    expect(editor.state.doc.toString()).toBe('one two');
    expect(entries()).toEqual(['one two']);
  });

  test('after the editor loads the same textarea submits the current value, once', async () => {
    const { view, entries } = renderInForm({ value: 'one' });
    const textarea = textareaOf(view);
    const editor = await mountedView(view);

    type(editor, ' two');
    await waitFor(() => expect(entries()).toEqual(['one two']));
    expect(textareaOf(view)).toBe(textarea);
    expect(view.container.querySelectorAll('textarea, input')).toHaveLength(1);
    expect(textarea.hidden).toBe(true);
    expect(textarea.id).toBe('source-textarea');
    expect(editor.contentDOM.id).toBe('source');
  });

  test('a form reset restores the first value in the textarea and the editor', async () => {
    const { form, view, entries } = renderInForm({ value: 'first' });
    const editor = await mountedView(view);
    type(editor, ' edited');
    await waitFor(() => expect(entries()).toEqual(['first edited']));

    form.reset();

    await waitFor(() => expect(editor.state.doc.toString()).toBe('first'));
    expect(entries()).toEqual(['first']);
  });

  test('a form reset before the editor loads restores the first value', async () => {
    const { form, view, entries } = renderInForm({ value: 'first' });
    await fireEvent.input(textareaOf(view), { target: { value: 'typed' } });

    form.reset();

    await waitFor(() => expect(entries()).toEqual(['first']));
    const editor = await mountedView(view);
    await waitFor(() => expect(editor.state.doc.toString()).toBe('first'));
  });

  // happy-dom's FormData does not leave out a disabled textarea, so the browser spec checks the
  // submission; what decides it is the textarea staying disabled.
  test('a disabled editor keeps its textarea disabled, before and after it loads', async () => {
    const { view } = renderInForm({ value: 'one', disabled: true });
    expect(textareaOf(view).disabled).toBe(true);

    const editor = await mountedView(view);
    expect(textareaOf(view).disabled).toBe(true);
    expect(editor.state.readOnly).toBe(true);
    expect(editor.contentDOM.getAttribute('aria-disabled')).toBe('true');
    expect(editor.contentDOM.hasAttribute('tabindex')).toBe(false);
  });

  test('a read-only editor submits its value and refuses edits, before and after it loads', async () => {
    const { view, entries } = renderInForm({ value: 'one', readonly: true });
    expect(textareaOf(view).readOnly).toBe(true);
    expect(entries()).toEqual(['one']);

    const editor = await mountedView(view);
    expect(entries()).toEqual(['one']);
    expect(editor.state.readOnly).toBe(true);
    expect(editor.contentDOM.getAttribute('aria-readonly')).toBe('true');
    expect(editor.contentDOM.getAttribute('tabindex')).toBe('0');
  });

  test.each(['runtime', 'language'])(
    'a %s that fails to load leaves a named textarea that submits what is typed',
    async (failure) => {
      const spy =
        failure === 'runtime'
          ? spyOn(codeEditorLoaders, 'runtime').mockImplementation(() =>
              Promise.reject(new Error('chunk')),
            )
          : spyOn(languageLoaders, 'yaml').mockImplementation(() =>
              Promise.reject(new Error('chunk')),
            );
      try {
        const { view, entries } = renderInForm({ value: 'a: 1', language: 'yaml' });
        await waitFor(() => expect(spy).toHaveBeenCalled());
        await quietFor(50);

        const textarea = textareaOf(view);
        expect(view.container.querySelector('.cm-editor')).toBeNull();
        expect(textarea.hidden).toBe(false);
        expect(textarea.id).toBe('source');
        expect(textarea.name).toBe('source');
        await fireEvent.input(textarea, { target: { value: 'a: 2' } });
        expect(entries()).toEqual(['a: 2']);
      } finally {
        spy.mockRestore();
      }
    },
  );
});

describe('CodeEditor — props', () => {
  test('value: an outside change reaches both, and is not reported as an edit', async () => {
    const onValueChange = mock();
    const view = render(CodeEditor, { ...base, value: 'one', onValueChange });
    const editor = await mountedView(view);

    await view.rerender({ ...base, value: 'two', onValueChange });

    await waitFor(() => expect(editor.state.doc.toString()).toBe('two'));
    expect(textareaOf(view).value).toBe('two');
    expect(onValueChange).not.toHaveBeenCalled();
  });

  test('value: bind:value carries an edit back to the parent', async () => {
    let held = 'one';
    const view = render(CodeEditor, {
      ...base,
      get value() {
        return held;
      },
      set value(next: string) {
        held = next;
      },
    });
    const editor = await mountedView(view);

    type(editor, ' two');

    expect(held).toBe('one two');
  });

  test('label: names the editable area and forwards a click to it', async () => {
    const view = render(CodeEditor, { ...base, value: '' });
    const editor = await mountedView(view);
    const label = requiredInstance(view.container.querySelector('#source-label'), HTMLElement);

    expect(label.textContent?.trim()).toBe('Source');
    expect(editor.contentDOM.getAttribute('aria-labelledby')).toBe('source-label');
    const focus = mock();
    editor.contentDOM.focus = focus;
    await fireEvent.click(label);
    expect(focus).toHaveBeenCalled();
  });

  test('name: names the textarea', () => {
    const view = render(CodeEditor, { ...base, name: 'workflow' });
    expect(textareaOf(view).name).toBe('workflow');
  });

  test('rows: sets the textarea rows and the editor height variable', async () => {
    const view = render(CodeEditor, { ...base, rows: 4 });
    await mountedView(view);

    expect(textareaOf(view).getAttribute('rows')).toBe('4');
    const frame = requiredInstance(
      view.container.querySelector('.cinder-code-editor__input'),
      HTMLElement,
    );
    expect(frame.style.getPropertyValue('--_cinder-code-editor-rows')).toBe('4');
  });

  test.each([
    ['soft', true],
    ['off', false],
  ] as const)('wrap="%s" wraps lines: %s', async (wrap, wraps) => {
    const view = render(CodeEditor, { ...base, wrap });
    expect(textareaOf(view).getAttribute('wrap')).toBe(wraps ? 'soft' : 'off');
    const editor = await mountedView(view);
    expect(editor.contentDOM.classList.contains('cm-lineWrapping')).toBe(wraps);
  });

  test('readonly and disabled changes reach a mounted editor', async () => {
    const view = render(CodeEditor, { ...base, value: 'one' });
    const editor = await mountedView(view);

    await view.rerender({ ...base, value: 'one', readonly: true });
    await waitFor(() => expect(editor.state.readOnly).toBe(true));

    await view.rerender({ ...base, value: 'one', disabled: true });
    await waitFor(() => expect(editor.contentDOM.getAttribute('aria-disabled')).toBe('true'));
    expect(textareaOf(view).disabled).toBe(true);
  });

  test('diagnostics: marks each line in its severity, lists them, and marks only an error invalid', async () => {
    const warning = { line: 2, message: 'Unused.', severity: 'warning' } as const;
    const view = render(CodeEditor, { ...base, value: 'a\nb\nc', diagnostics: [warning] });
    const editor = await mountedView(view);

    expect(view.container.querySelector('.cinder-code-editor__line--warning')?.textContent).toBe(
      'b',
    );
    expect(view.container.querySelector('.cinder-code-editor__problem--warning')?.textContent).toBe(
      'Unused.',
    );
    expect(view.container.querySelector('.cinder-code-editor__line--problem')).toBeNull();
    expect(editor.contentDOM.hasAttribute('aria-invalid')).toBe(false);
    expect(view.getByRole('status').textContent).toContain('Line 2, warning: Unused.');

    await view.rerender({
      ...base,
      value: 'a\nb\nc',
      diagnostics: [warning, { line: 3, message: 'Broken.', severity: 'error' }],
    });

    await waitFor(() =>
      expect(view.container.querySelector('.cinder-code-editor__line--problem')?.textContent).toBe(
        'c',
      ),
    );
    expect(editor.contentDOM.getAttribute('aria-invalid')).toBe('true');
    expect(editor.contentDOM.getAttribute('aria-describedby')).toContain('source-diagnostics');
  });

  test('diagnostics: are listed beside the textarea before the editor loads', () => {
    const view = render(CodeEditor, {
      ...base,
      diagnostics: [{ line: 1, message: 'Broken.', severity: 'error' }],
    });

    expect(textareaOf(view).getAttribute('aria-invalid')).toBe('true');
    expect(view.getByRole('status').classList.contains('cinder-sr-only')).toBe(false);
    expect(view.getByRole('status').textContent).toContain('Line 1, error: Broken.');
  });

  test('description and aria-describedby are both announced', () => {
    const view = render(CodeEditor, {
      ...base,
      description: 'The handler.',
      'aria-describedby': 'outside',
    });
    expect(textareaOf(view).getAttribute('aria-describedby')).toBe('source-description outside');
  });
});

/** The names of the nodes the editor's parser found. */
function nodeNames(editor: EditorView): string[] {
  const names: string[] = [];
  syntaxTree(editor.state).iterate({
    enter: (node) => {
      names.push(node.name);
    },
  });
  return names;
}

describe('CodeEditor — languages', () => {
  const samples: [CodeEditorLanguage, string, string][] = [
    ['javascript', 'const a = 1;', 'VariableDeclaration'],
    ['typescript', 'const a: number = 1;', 'TypeAnnotation'],
    ['markdown', '# Title', 'ATXHeading1'],
    ['yaml', 'a: 1', 'BlockMapping'],
    ['json', '{"a": 1}', 'Object'],
  ];

  test.each(samples)('parses %s', async (language, value, node) => {
    const view = render(CodeEditor, { ...base, language, value });
    const editor = await mountedView(view);

    await waitFor(() => expect(nodeNames(editor)).toContain(node));
  });

  test('text parses nothing', async () => {
    const view = render(CodeEditor, { ...base, value: 'const a = 1;' });
    const editor = await mountedView(view);

    expect(syntaxTree(editor.state).length).toBe(0);
  });

  test('changing the language keeps the editor and its history', async () => {
    const view = render(CodeEditor, { ...base, language: 'javascript', value: '# Title' });
    const editor = await mountedView(view);
    type(editor, '!');

    await view.rerender({ ...base, language: 'markdown', value: '# Title!' });

    await waitFor(() => expect(nodeNames(editor)).toContain('ATXHeading1'));
    expect(undo(editor)).toBe(true);
    expect(editor.state.doc.toString()).toBe('# Title');
  });
});

describe('CodeEditor — focusLine', () => {
  const value = 'first\nsecond\nthird';

  type Focusable = { focusLine: (line: number) => void };

  test('moves the cursor to the line, asks to scroll it into view, and focuses the editor', async () => {
    const view = render(CodeEditor, { ...base, value });
    const editor = await mountedView(view);
    const dispatch = spyOn(editor, 'dispatch');

    (view.component as unknown as Focusable).focusLine(3);

    expect(editor.state.doc.lineAt(editor.state.selection.main.head).number).toBe(3);
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({ scrollIntoView: true });
    expect(document.activeElement).toBe(editor.contentDOM);
  });

  test('does the same in the textarea before the editor loads, clamped to the last line', () => {
    const view = render(CodeEditor, { ...base, value });

    (view.component as unknown as Focusable).focusLine(99);

    const textarea = textareaOf(view);
    expect(textarea.selectionStart).toBe(value.indexOf('third'));
    expect(document.activeElement).toBe(textarea);
  });
});

describe('CodeEditor — an outside change (AC6)', () => {
  async function editedEditor() {
    const view = render(CodeEditor, { ...base, value: 'alpha\nomega' });
    const editor = await mountedView(view);
    type(editor, ' typed', 5);
    await waitFor(() => expect(textareaOf(view).value).toBe('alpha typed\nomega'));
    return { view, editor };
  }

  test('after the cursor leaves the offset and undo still reverts the last edit', async () => {
    const { view, editor } = await editedEditor();
    const cursor = editor.state.selection.main.head;

    await view.rerender({ ...base, value: 'alpha typed\nomega and more' });
    await waitFor(() => expect(editor.state.doc.toString()).toBe('alpha typed\nomega and more'));

    expect(editor.state.selection.main.head).toBe(cursor);
    expect(undo(editor)).toBe(true);
    expect(editor.state.doc.toString()).toBe('alpha\nomega and more');
  });

  test('an insertion at the cursor leaves the cursor before it', async () => {
    const { view, editor } = await editedEditor();
    const cursor = editor.state.selection.main.head;

    await view.rerender({ ...base, value: 'alpha typed!\nomega' });
    await waitFor(() => expect(editor.state.doc.toString()).toBe('alpha typed!\nomega'));

    expect(editor.state.selection.main.head).toBe(cursor);
  });

  test('during composition leaves the composed text, the cursor and undo', async () => {
    const view = render(CodeEditor, { ...base, value: 'alpha\nomega' });
    const editor = await mountedView(view);
    const compose = (insert: string, from: number, to = from) =>
      editor.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
        userEvent: 'input.type.compose',
      });
    fireEvent.compositionStart(editor.contentDOM);
    compose('n', 5);

    await view.rerender({ ...base, value: 'alphan\nomega!' });
    await waitFor(() => expect(editor.state.doc.toString()).toBe('alphan\nomega!'));
    expect(editor.state.selection.main.head).toBe(6);

    compose('ñ', 5, 6);
    fireEvent.compositionEnd(editor.contentDOM);
    expect(editor.state.doc.toString()).toBe('alphañ\nomega!');
    expect(undo(editor)).toBe(true);
    expect(editor.state.doc.toString()).toBe('alpha\nomega!');
  });

  test('keeps the cursor in the textarea before the editor loads', async () => {
    const view = render(CodeEditor, { ...base, value: 'alpha omega' });
    const textarea = textareaOf(view);
    textarea.focus();
    textarea.setSelectionRange(3, 3);

    await view.rerender({ ...base, value: 'alpha omega and more' });

    expect(textarea.value).toBe('alpha omega and more');
    expect(textarea.selectionStart).toBe(3);
  });
});

describe('CodeEditor — Tab (AC7)', () => {
  const tab = 9;
  const escape = 27;

  test('by default Tab and Shift+Tab are left to the browser', async () => {
    const view = render(CodeEditor, { ...base, value: 'a' });
    const editor = await mountedView(view);

    for (const shiftKey of [false, true]) {
      const event = keydown(editor.contentDOM, tab, { key: 'Tab', shiftKey });
      expect(event.defaultPrevented).toBe(false);
    }
    expect(editor.state.doc.toString()).toBe('a');
  });

  test('with tabIndents, Tab indents and Shift+Tab outdents, and the behavior is announced', async () => {
    const view = render(CodeEditor, { ...base, value: 'a', tabIndents: true });
    const editor = await mountedView(view);

    expect(keydown(editor.contentDOM, tab, { key: 'Tab' }).defaultPrevented).toBe(true);
    expect(editor.state.doc.toString()).toBe('  a');
    keydown(editor.contentDOM, tab, { key: 'Tab', shiftKey: true });
    expect(editor.state.doc.toString()).toBe('a');

    await waitFor(() =>
      expect(editor.contentDOM.getAttribute('aria-describedby')).toContain('source-tab-hint'),
    );
    expect(view.container.querySelector('#source-tab-hint')?.textContent?.trim()).toBe(
      'Tab indents. Press Escape, then Tab, to move focus out.',
    );
  });

  test('with tabIndents, Escape frees Tab, even when Escape also clears a selection', async () => {
    const view = render(CodeEditor, { ...base, value: 'abc', tabIndents: true });
    const editor = await mountedView(view);
    editor.dispatch({ selection: { anchor: 0, head: 2 } });

    keydown(editor.contentDOM, escape, { key: 'Escape' });
    expect(editor.state.selection.main.empty).toBe(true);
    const event = keydown(editor.contentDOM, tab, { key: 'Tab' });

    expect(event.defaultPrevented).toBe(false);
    expect(editor.state.doc.toString()).toBe('abc');
  });

  test('with tabIndents, Escape frees Tab however long the person then waits', async () => {
    const view = render(CodeEditor, { ...base, value: 'abc', tabIndents: true });
    const editor = await mountedView(view);
    const clock = spyOn(Date, 'now');
    try {
      clock.mockReturnValue(1_000_000);
      keydown(editor.contentDOM, escape, { key: 'Escape' });
      clock.mockReturnValue(1_060_000);

      expect(keydown(editor.contentDOM, tab, { key: 'Tab' }).defaultPrevented).toBe(false);
      expect(editor.state.doc.toString()).toBe('abc');
    } finally {
      clock.mockRestore();
    }
  });

  test('typing after Escape gives Tab back to indentation', async () => {
    const view = render(CodeEditor, { ...base, value: 'a', tabIndents: true });
    const editor = await mountedView(view);

    keydown(editor.contentDOM, escape, { key: 'Escape' });
    keydown(editor.contentDOM, 65, { key: 'a' });

    expect(keydown(editor.contentDOM, tab, { key: 'Tab' }).defaultPrevented).toBe(true);
  });

  test('tabIndents can be turned off while mounted', async () => {
    const view = render(CodeEditor, { ...base, value: 'a', tabIndents: true });
    const editor = await mountedView(view);

    await view.rerender({ ...base, value: 'a', tabIndents: false });

    await waitFor(() => {
      const event = new KeyboardEvent('keydown', { key: 'Tab' });
      Object.defineProperty(event, 'keyCode', { value: tab });
      expect(runScopeHandlers(editor, event, 'editor')).toBe(false);
    });
  });
});

describe('the frame and field states', () => {
  const frameOf = (view: Rendered): HTMLElement =>
    requiredInstance(view.container.querySelector('.cinder-code-editor__input'), HTMLElement);

  test('an error marked on any line turns the frame red, and a warning does not', async () => {
    const value = `${'a\n'.repeat(40)}b`;
    const view = render(CodeEditor, {
      ...base,
      value,
      diagnostics: [{ line: 41, message: 'Not defined.', severity: 'warning' }],
    });
    expect(frameOf(view).classList).not.toContain('cinder-code-editor__input--invalid');

    await view.rerender({
      ...base,
      value,
      diagnostics: [{ line: 41, message: 'Not defined.', severity: 'error' }],
    });

    expect(frameOf(view).classList).toContain('cinder-code-editor__input--invalid');
  });

  test('a read-only field is framed as read-only, and a disabled one as disabled only', async () => {
    const view = render(CodeEditor, { ...base, readonly: true });
    expect(frameOf(view).classList).toContain('cinder-code-editor__input--readonly');

    await view.rerender({ ...base, readonly: true, disabled: true });

    expect(frameOf(view).classList).not.toContain('cinder-code-editor__input--readonly');
  });

  test('a disabled field marks its label disabled, and the description follows the control', () => {
    const view = render(CodeEditor, { ...base, disabled: true, description: 'Help.' });
    const label = requiredInstance(view.container.querySelector('label'), HTMLElement);
    const description = requiredInstance(
      view.container.querySelector('.cinder-code-editor__description'),
      HTMLElement,
    );

    expect(label.hasAttribute('data-disabled')).toBe(true);
    expect(
      frameOf(view).compareDocumentPosition(description) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });
});
