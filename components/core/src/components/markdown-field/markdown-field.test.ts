/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { flushSync, tick } from 'svelte';
import { applyMarkdownCommand } from './markdown-editor-commands.ts';
setupHappyDom();
const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: MarkdownEditor } = await import('./markdown-editor.svelte');
const { default: FormFieldHarness } = await import('./markdown-editor-form-field.fixture.svelte');
afterEach(cleanup);

function textarea(container: HTMLElement): HTMLTextAreaElement {
  const element = container.querySelector('textarea');
  if (!element) throw new Error('textarea missing');
  return element;
}

describe('applyMarkdownCommand', () => {
  test('bold wraps the selection and unwraps it again', () => {
    const wrapped = applyMarkdownCommand('bold', {
      value: 'make this loud',
      selectionStart: 5,
      selectionEnd: 9,
    });
    expect(wrapped.value).toBe('make **this** loud');
    expect(wrapped.value.slice(wrapped.selectionStart, wrapped.selectionEnd)).toBe('this');
    expect(applyMarkdownCommand('bold', wrapped).value).toBe('make this loud');
  });

  test('italic with no selection inserts a selected placeholder', () => {
    const result = applyMarkdownCommand('italic', {
      value: '',
      selectionStart: 0,
      selectionEnd: 0,
    });
    expect(result.value).toBe('_italic text_');
    expect(result.value.slice(result.selectionStart, result.selectionEnd)).toBe('italic text');
  });

  test('link wraps the selection and selects the placeholder address', () => {
    const result = applyMarkdownCommand('link', {
      value: 'see docs',
      selectionStart: 4,
      selectionEnd: 8,
    });
    expect(result.value).toBe('see [docs](https://)');
    expect(result.value.slice(result.selectionStart, result.selectionEnd)).toBe('https://');
  });

  test('list prefixes every line in the selection and removes the prefix on a second pass', () => {
    const listed = applyMarkdownCommand('list', {
      value: 'one\ntwo\nthree',
      selectionStart: 0,
      selectionEnd: 7,
    });
    expect(listed.value).toBe('- one\n- two\nthree');
    expect(applyMarkdownCommand('list', listed).value).toBe('one\ntwo\nthree');
  });
});

describe('list command at an exclusive selection end', () => {
  test('leaves the unselected next line alone', () => {
    const result = applyMarkdownCommand('list', {
      value: 'one\ntwo',
      selectionStart: 0,
      selectionEnd: 4,
    });
    expect(result.value).toBe('- one\ntwo');
  });
});

describe('MarkdownEditor', () => {
  test('is a labelled textarea in Write mode with a named formatting toolbar', () => {
    const { container, getByLabelText, getByRole } = render(MarkdownEditor, {
      id: 'notes',
      label: 'Notes',
      value: 'hello',
    });
    expect(getByLabelText('Notes')).toBe(textarea(container));
    expect(textarea(container).hidden).toBe(false);
    expect(getByRole('toolbar', { name: 'Formatting' })).toBeTruthy();
    for (const name of ['Bold', 'Italic', 'Link', 'Bulleted list']) {
      expect(getByRole('button', { name })).toBeTruthy();
    }
  });

  test('switching to Preview renders the Markdown and hides the toolbar, keeping the textarea', async () => {
    const { container, getByRole, queryByRole } = render(MarkdownEditor, {
      id: 'notes',
      label: 'Notes',
      value: '**bold** text',
    });
    await fireEvent.click(getByRole('radio', { name: 'Preview' }));
    await tick();
    const preview = getByRole('region', { name: 'Preview' });
    expect(preview.querySelector('strong')?.textContent).toBe('bold');
    expect(queryByRole('toolbar')).toBeNull();
    // Still in the document so the value submits with a form.
    expect(textarea(container).hidden).toBe(true);
    expect(textarea(container).value).toBe('**bold** text');
    await fireEvent.click(getByRole('radio', { name: 'Write' }));
    await tick();
    expect(textarea(container).hidden).toBe(false);
    expect(queryByRole('region', { name: 'Preview' })).toBeNull();
  });

  test('a toolbar command edits the selection and updates the value', async () => {
    const { container, getByRole } = render(MarkdownEditor, {
      id: 'notes',
      label: 'Notes',
      value: 'make this loud',
    });
    const element = textarea(container);
    element.setSelectionRange(5, 9);
    await fireEvent.click(getByRole('button', { name: 'Bold' }));
    await tick();
    expect(element.value).toBe('make **this** loud');
  });

  test('a disabled editor disables the textarea and the toolbar', () => {
    const { container, getByRole } = render(MarkdownEditor, {
      id: 'notes',
      label: 'Notes',
      disabled: true,
    });
    expect(textarea(container).disabled).toBe(true);
    expect((getByRole('button', { name: 'Bold' }) as HTMLButtonElement).disabled).toBe(true);
  });

  test('value binds in both directions inside a form-field', async () => {
    const { container, getByLabelText, getByTestId } = render(FormFieldHarness, {
      initial: 'first',
    });
    expect(getByLabelText('Body')).toBe(textarea(container));
    expect(getByTestId('bound-value').textContent).toBe('first');
    await fireEvent.input(textarea(container), { target: { value: 'typed' } });
    flushSync();
    expect(getByTestId('bound-value').textContent).toBe('typed');
    await fireEvent.click(getByTestId('reset'));
    flushSync();
    expect(textarea(container).value).toBe('reset');
  });

  test('a read-only editor disables the formatting commands and ignores them', async () => {
    const { container, getByRole } = render(MarkdownEditor, {
      id: 'notes',
      label: 'Notes',
      value: 'make this loud',
      readonly: true,
    });
    expect(textarea(container).readOnly).toBe(true);
    const bold = getByRole('button', { name: 'Bold' }) as HTMLButtonElement;
    expect(bold.disabled).toBe(true);
    textarea(container).setSelectionRange(5, 9);
    await fireEvent.click(bold);
    await tick();
    expect(textarea(container).value).toBe('make this loud');
    // Preview stays available.
    expect((getByRole('radio', { name: 'Preview' }) as HTMLInputElement).disabled).toBe(false);
  });

  test('failed validation while in Preview returns to Write mode', async () => {
    const { container, getByRole, queryByRole } = render(MarkdownEditor, {
      id: 'notes',
      label: 'Notes',
      required: true,
      mode: 'preview',
    });
    expect(textarea(container).hidden).toBe(true);
    await fireEvent(textarea(container), new Event('invalid'));
    await tick();
    expect(textarea(container).hidden).toBe(false);
    expect(queryByRole('region', { name: 'Preview' })).toBeNull();
    expect(getByRole('toolbar', { name: 'Formatting' })).toBeTruthy();
  });
});
