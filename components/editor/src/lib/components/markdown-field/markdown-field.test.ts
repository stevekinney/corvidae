/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { quietFor, waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, jest, test } from 'bun:test';
import { tick } from 'svelte';

setupHappyDom();

const [{ default: Harness }, { cleanup, fireEvent, render }] = await Promise.all([
  import('./markdown-field-harness.fixture.svelte'),
  import('@testing-library/svelte'),
]);

afterEach(() => cleanup());

const SOURCE =
  '## Title\n\nSome **bold** and _italic_ with a [link](https://example.com).\n\n- first\n- second';

/** Longer than Milkdown's listener debounce and the editor's own, together. */
const SETTLED_MILLISECONDS = 600;

type Props = Record<string, unknown>;

async function ready(container: HTMLElement): Promise<void> {
  await waitUntil(
    () =>
      container.querySelector('.markdown-editor-wrapper')?.getAttribute('data-ready') === 'true',
    { message: 'the editor is ready' },
  );
}

async function mount(props: Props = {}) {
  const result = render(Harness, { props });
  await ready(result.container);
  const form = result.getByTestId('form') as HTMLFormElement;
  const surface = () => {
    const element = result.container.querySelector<HTMLElement>('.ProseMirror');
    if (!element) throw new Error('The surface is not ready.');
    return element;
  };
  const press = async (key: string, modifiers: { shiftKey?: boolean } = {}) => {
    const mac = /Mac|iP(hone|[oa]d)/.test(navigator.platform);
    surface().dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
        ...(mac ? { metaKey: true } : { ctrlKey: true }),
        ...modifiers,
      }),
    );
    await tick();
  };
  return {
    ...result,
    form,
    surface,
    press,
    selectAll: () => press('a'),
    bold: async () => {
      await fireEvent.click(result.getByRole('button', { name: /^Bold/ }));
    },
    submitted: (): string[] =>
      new FormData(form).getAll('notes').map((entry) => {
        if (typeof entry !== 'string') throw new Error('The field submitted a file, not text.');
        return entry;
      }),
  };
}

describe('MarkdownField', () => {
  test('renders Markdown formatted and never draws its syntax', async () => {
    const field = await mount({ initialValue: SOURCE });
    const surface = field.getByRole('textbox', { name: 'Notes' });
    expect(surface.querySelector('h2')?.textContent).toBe('Title');
    expect(surface.querySelector('strong')?.textContent).toBe('bold');
    expect(surface.querySelector('em')?.textContent).toBe('italic');
    expect(surface.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
    expect(surface.querySelectorAll('ul > li')).toHaveLength(2);
    expect(surface.textContent).not.toContain('**');
    expect(surface.textContent).not.toContain('## ');
  });

  test('round-trips bold, italic, a link, a bulleted list and a heading as Markdown', async () => {
    const field = await mount({ initialValue: SOURCE });
    // Quoting everything is an edit that leaves each construct as it was, one level in.
    await field.selectAll();
    await field.press('9', { shiftKey: true });
    // The serializer's own spelling of a bullet is `*`; everything else comes back as written.
    expect(String(field.submitted()[0]).trim()).toBe(
      SOURCE.replace('- first', '* first')
        .replace('- second', '* second')
        .replaceAll('\n', '\n> ')
        .replace(/^/, '> ')
        .replaceAll('> \n', '>\n'),
    );
  });

  test('an edit in the surface writes Markdown to the bound value', async () => {
    const reported: string[] = [];
    const field = await mount({
      initialValue: 'plain',
      onValueChange: (next: string) => reported.push(next),
    });
    await field.selectAll();
    await field.bold();
    await waitUntil(() => field.component.getValue().includes('**'), {
      message: 'the edit reaches the bound value',
    });
    expect(field.component.getValue().trim()).toBe('**plain**');
    expect(reported.at(-1)?.trim()).toBe('**plain**');
  });

  test('an edited value holds no empty block, and no newline at either end', async () => {
    const reported: string[] = [];
    const field = await mount({
      initialValue: '<br />\n\none\n\n<br />\n\ntwo\n\n* <br />\n\n<br />\n',
      onValueChange: (next: string) => reported.push(next),
    });
    await field.selectAll();
    await field.bold();
    const written = '**one**\n\n**two**';
    expect(field.submitted()).toEqual([written]);
    await waitUntil(() => field.component.getValue() === written, {
      message: 'the edit reaches the bound value',
    });
    expect(reported.at(-1)).toBe(written);
  });

  test('a value nobody edited keeps its empty blocks', async () => {
    const value = 'one\n\n<br />\n\ntwo\n';
    const field = await mount({ initialValue: value });
    await quietFor(SETTLED_MILLISECONDS);
    expect(field.component.getValue()).toBe(value);
    expect(field.submitted()).toEqual([value]);
  });

  // A value this field writes differently from how it is stored is the same document.
  for (const stored of [
    'one\n\n<br />\n\ntwo\n',
    'one\n',
    '* one\n',
    '+ one',
    '- one\n\n- two',
    '- one\n\n* two',
    '\n\none',
  ]) {
    test(`loading ${JSON.stringify(stored)} leaves nothing to undo`, async () => {
      const field = await mount({ initialValue: stored });
      // load-proof: Undo must never come on, and a longer wait only gives it more time to.
      await quietFor(SETTLED_MILLISECONDS);
      expect(field.getByRole('button', { name: /^Undo/ }).hasAttribute('disabled')).toBe(true);
      expect(field.component.getValue()).toBe(stored);
      expect(field.submitted()).toEqual([stored]);
    });
  }

  test('a value in another spelling adds nothing to undo, and a new one arrives', async () => {
    const field = await mount({ initialValue: '- a' });
    const undo = () => field.getByRole('button', { name: /^Undo/ });
    // Let both editor debounces finish after every update, including ones that should leave no
    // history entry and therefore have no positive signal to wait for.
    jest.useFakeTimers();
    try {
      for (const spelling of ['* a', '- a\n', '+ a']) {
        field.component.setValue(spelling);
        await tick();
        jest.advanceTimersByTime(SETTLED_MILLISECONDS);
        await tick();
        expect(undo().hasAttribute('disabled')).toBe(true);
        expect(field.submitted()).toEqual([spelling]);
      }
      // A genuinely different document should still be undoable.
      field.component.setValue('something else');
      await tick();
      jest.advanceTimersByTime(SETTLED_MILLISECONDS);
    } finally {
      jest.useRealTimers();
    }
    expect(field.surface().textContent).toBe('something else');
    await field.press('z');
    await waitUntil(() => field.surface().textContent === 'a', { message: 'it is undone' });
    await waitUntil(() => field.component.getValue() === field.submitted()[0], {
      message: 'the bound value and the submitted one agree',
    });
    expect(field.submitted()).toEqual(['* a']);
  });

  test('offers a key to onBeforeKeyDown first, and a key it takes goes no further', async () => {
    const keys: string[] = [];
    const field = await mount({
      initialValue: 'word',
      onBeforeKeyDown: (event: KeyboardEvent) => {
        keys.push(event.key);
        return event.key === 'Enter';
      },
    });
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    field.surface().dispatchEvent(event);
    await tick();
    expect(keys).toEqual(['Enter']);
    expect(event.defaultPrevented).toBe(true);
    expect(field.surface().querySelectorAll('p')).toHaveLength(1);
  });

  test('setting value renders it formatted and keeps it as given', async () => {
    const reported: string[] = [];
    const field = await mount({
      initialValue: '',
      onValueChange: (next: string) => reported.push(next),
    });
    field.component.setValue('- a');
    await waitUntil(() => field.surface().querySelector('li') !== null, {
      message: 'the new value renders',
    });
    await quietFor(SETTLED_MILLISECONDS);
    expect(field.component.getValue()).toBe('- a');
    expect(field.submitted()).toEqual(['- a']);
    expect(reported).toEqual([]);
  });

  test('has no Write or Preview control', async () => {
    const field = await mount();
    expect(field.queryByRole('radio', { name: 'Write' })).toBeNull();
    expect(field.queryByRole('radio', { name: 'Preview' })).toBeNull();
    expect(field.queryByRole('radiogroup')).toBeNull();
  });

  test('names the surface with the label and exposes textbox semantics, description and error', async () => {
    const field = await mount({ description: 'Markdown is supported.', error: 'Too short.' });
    const surface = field.getByRole('textbox', { name: 'Notes' });
    expect(surface.getAttribute('aria-multiline')).toBe('true');
    expect(surface.getAttribute('aria-labelledby')).toBe('field-label');
    expect(surface.getAttribute('aria-invalid')).toBe('true');
    const describedBy = surface.getAttribute('aria-describedby') ?? '';
    expect(describedBy).toContain('field-description');
    expect(describedBy).toContain('field-error');
    expect(field.container.querySelector('#field-label')?.textContent?.trim()).toBe('Notes');
  });

  test('shows no placeholder unless one is given', async () => {
    const placeholder = (field: { container: HTMLElement }) =>
      field.container
        .querySelector<HTMLElement>('.markdown-editor.surface')!
        .style.getPropertyValue('--editor-placeholder');
    expect(placeholder(await mount())).toBe("''");
    cleanup();
    expect(placeholder(await mount({ placeholder: 'What changed?' }))).toBe("'What changed?'");
  });

  test('clicking the label focuses the surface', async () => {
    const field = await mount();
    const label = field.container.querySelector<HTMLElement>('#field-label');
    if (!label) throw new Error('The label is missing.');
    await fireEvent.click(label);
    expect(document.activeElement).toBe(field.surface());
  });

  test('toggles the toolbar with aria-pressed and a label that names the next action', async () => {
    const field = await mount();
    expect(field.getByRole('toolbar')).toBeTruthy();
    const hide = field.getByRole('button', { name: 'Hide formatting' });
    expect(hide.getAttribute('aria-pressed')).toBe('true');
    await fireEvent.click(hide);
    await tick();
    expect(field.component.getToolbarVisible()).toBe(false);
    expect(field.queryByRole('toolbar')).toBeNull();
    const show = field.getByRole('button', { name: 'Show formatting' });
    expect(show.getAttribute('aria-pressed')).toBe('false');
    await fireEvent.click(show);
    await tick();
    expect(field.getByRole('toolbar')).toBeTruthy();
  });

  test('starts with the toolbar hidden when toolbarVisible is false', async () => {
    const field = await mount({ initialToolbarVisible: false });
    expect(field.queryByRole('toolbar')).toBeNull();
    await fireEvent.click(field.getByRole('button', { name: 'Show formatting' }));
    await tick();
    expect(field.getByRole('toolbar')).toBeTruthy();
  });

  for (const state of ['disabled', 'readonly'] as const) {
    test(`a ${state} field has a surface nobody can edit, no toolbar and no toggle`, async () => {
      const field = await mount({ initialValue: 'kept', [state]: true });
      expect(field.surface().getAttribute('contenteditable')).toBe('false');
      expect(field.queryByRole('toolbar')).toBeNull();
      expect(field.queryByRole('button', { name: /formatting/ })).toBeNull();
      expect(field.surface().getAttribute('aria-disabled')).toBe(
        state === 'disabled' ? 'true' : null,
      );
    });
  }

  test('a disabled fieldset makes the surface read-only', async () => {
    const field = await mount({ initialValue: 'kept', fieldsetDisabled: true });
    expect(field.surface().getAttribute('contenteditable')).toBe('false');
    expect(field.queryByRole('toolbar')).toBeNull();
  });
});

describe('MarkdownField formatting commands', () => {
  const commands = [
    { name: 'bold', button: /^Bold/, key: 'b', shiftKey: false, expected: '**word**' },
    { name: 'italic', button: /^Italic/, key: 'i', shiftKey: false, expected: '*word*' },
    { name: 'list', button: /^Bullet/, key: '8', shiftKey: true, expected: '* word' },
  ];
  for (const command of commands) {
    test(`${command.name} applies from the toolbar`, async () => {
      const field = await mount({ initialValue: 'word' });
      await field.selectAll();
      await fireEvent.click(field.getByRole('button', { name: command.button }));
      expect(String(field.submitted()[0]).trim()).toBe(command.expected);
    });

    test(`${command.name} applies from its shortcut`, async () => {
      const field = await mount({ initialValue: 'word' });
      await field.selectAll();
      await field.press(command.key, { shiftKey: command.shiftKey });
      expect(String(field.submitted()[0]).trim()).toBe(command.expected);
    });
  }

  test('the link panel inputs keep their own labels, apart from the field', async () => {
    const field = await mount({ initialValue: 'word', description: 'What happened' });
    await fireEvent.click(field.getByRole('button', { name: /^Insert Link/ }));
    for (const name of ['URL', 'Link text']) {
      // The field's own description belongs to the surface alone.
      const input = field.getByRole('textbox', { name });
      expect(input.getAttribute('aria-describedby')).toBeNull();
    }
  });
});

describe('MarkdownField with a native form', () => {
  test('an untouched field submits value byte for byte', async () => {
    const field = await mount({ initialValue: SOURCE });
    field.surface().focus();
    await quietFor(SETTLED_MILLISECONDS);
    expect(field.submitted()).toEqual([SOURCE]);
    expect(field.component.getValue()).toBe(SOURCE);
  });

  test('an edit still inside the debounce is submitted', async () => {
    const field = await mount({ initialValue: 'word' });
    await field.selectAll();
    await field.bold();
    expect(field.component.getValue()).toBe('word');
    expect(String(field.submitted()[0]).trim()).toBe('**word**');
  });

  test('a field tied to a form by the form attribute submits', async () => {
    const field = await mount({ initialValue: 'word', outsideForm: true });
    expect(field.submitted()).toEqual(['word']);
  });

  // A disabled fieldset omitting the field, and not requiring it, is the browser's own behaviour,
  // which happy-dom does not have: `components/editor/browser/tests/markdown-field.playwright.ts`.

  test('another entry with the same name is kept', async () => {
    const field = await mount({ initialValue: 'word', duplicate: true });
    expect(field.submitted()).toEqual(['other', 'word']);
    await field.selectAll();
    await field.bold();
    expect(field.submitted().map((entry) => entry.trim())).toEqual(['other', '**word**']);
  });

  test('a disabled field is omitted', async () => {
    const field = await mount({ initialValue: 'word', disabled: true });
    expect(field.submitted()).toEqual([]);
  });

  test('a read-only field submits', async () => {
    const field = await mount({ initialValue: 'word', readonly: true });
    expect(field.submitted()).toEqual(['word']);
  });

  for (const when of ['inside the debounce', 'after the edit has settled']) {
    test(`form reset ${when} returns the value and the surface to the initial value`, async () => {
      const field = await mount({ initialValue: '- word' });
      await field.selectAll();
      await field.bold();
      if (when === 'after the edit has settled') {
        await waitUntil(() => field.component.getValue().includes('**'), {
          message: 'the edit settles',
        });
      }
      field.form.reset();
      await quietFor(SETTLED_MILLISECONDS);
      expect(field.component.getValue()).toBe('- word');
      expect(field.submitted()).toEqual(['- word']);
      expect(field.surface().querySelector('strong')).toBeNull();
    });
  }
});

describe('MarkdownField around a form reset', () => {
  async function settledAs(field: Awaited<ReturnType<typeof mount>>, expected: string) {
    await quietFor(SETTLED_MILLISECONDS);
    expect(field.component.getValue()).toBe(expected);
    expect(field.submitted()).toEqual([expected]);
    expect(field.surface().textContent).toBe(expected);
  }

  test('a value set after the reset, in the same task, is kept', async () => {
    const field = await mount({ initialValue: 'first' });
    field.form.reset();
    field.component.setValue('next record');
    await settledAs(field, 'next record');
  });

  test('a value set before the reset, in the same task, gives way to the initial value', async () => {
    const field = await mount({ initialValue: 'first' });
    field.component.setValue('next record');
    field.form.reset();
    await settledAs(field, 'first');
  });

  test('a prevented reset changes nothing', async () => {
    const field = await mount({ initialValue: 'first' });
    field.component.setValue('next record');
    field.form.addEventListener('reset', (event) => event.preventDefault());
    field.form.reset();
    await settledAs(field, 'next record');
  });
});

describe('MarkdownField when required', () => {
  const EMPTY = ['', '\n'];

  for (const initialValue of EMPTY) {
    test(`an untouched value of ${JSON.stringify(initialValue)} follows a textarea`, async () => {
      const field = await mount({ initialValue, required: true });
      // A textarea blocks on the empty string only.
      expect(field.form.checkValidity()).toBe(initialValue !== '');
    });
  }

  test('a refused submit shows a message and focuses the surface', async () => {
    const field = await mount({ required: true });
    expect(field.form.checkValidity()).toBe(false);
    await tick();
    expect(document.activeElement).toBe(field.surface());
    expect(field.surface().getAttribute('aria-invalid')).toBe('true');
    const message = field.container.querySelector('#field-required-error');
    expect(message?.textContent?.trim()).not.toBe('');
    expect(field.surface().getAttribute('aria-describedby')).toContain('field-required-error');
  });

  test('an edit inside the debounce satisfies it and clears the message', async () => {
    const field = await mount({ required: true });
    expect(field.form.checkValidity()).toBe(false);
    field.component.setValue('word');
    await waitUntil(() => field.surface().textContent === 'word', { message: 'value renders' });
    await field.selectAll();
    await field.bold();
    expect(field.form.checkValidity()).toBe(true);
    await tick();
    expect(field.surface().getAttribute('aria-invalid')).toBeNull();
  });

  test('a surface emptied by the person blocks again', async () => {
    const field = await mount({ initialValue: 'word', required: true });
    await field.selectAll();
    field
      .surface()
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }),
      );
    await tick();
    expect(field.submitted()).toEqual(['']);
    expect(field.form.checkValidity()).toBe(false);
  });

  for (const state of ['disabled', 'readonly'] as const) {
    test(`${state} does not block`, async () => {
      const field = await mount({ required: true, [state]: true });
      expect(field.form.checkValidity()).toBe(true);
    });
  }

  for (const [change, props] of [
    ['no longer required', { required: false }],
    ['disabled', { disabled: true }],
    ['read-only', { readonly: true }],
  ] as const) {
    test(`the refusal is withdrawn once the field is ${change}`, async () => {
      const field = await mount({ required: true });
      expect(field.form.checkValidity()).toBe(false);
      await tick();
      await field.rerender({ required: true, ...props });
      await tick();
      expect(
        field.container.querySelector('#field-required-error')?.textContent?.trim() ?? '',
      ).toBe('');
      expect(field.surface().getAttribute('aria-invalid')).toBeNull();
    });
  }

  test('reset clears the message', async () => {
    const field = await mount({ required: true });
    field.form.checkValidity();
    await tick();
    field.form.reset();
    await waitUntil(
      () => field.container.querySelector('#field-required-error')?.textContent?.trim() === '',
      { message: 'the message clears' },
    );
  });
});

describe('MarkdownField inside a FormField', () => {
  test('keeps the same editor when its own error comes and goes', async () => {
    const { default: InFormField } = await import('./markdown-field-in-form-field-harness.svelte');
    const result = render(InFormField);
    await ready(result.container);
    const surface = result.container.querySelector('.ProseMirror');
    for (const next of ['Too short.', undefined]) {
      result.component.setOwnError(next);
      await tick();
      expect(result.container.querySelector('.ProseMirror') === surface).toBe(true);
    }
  });

  test('takes its name, description and error from the surrounding field', async () => {
    const { default: InFormField } = await import('./markdown-field-in-form-field-harness.svelte');
    const result = render(InFormField);
    await ready(result.container);
    await waitUntil(
      () => result.getByRole('textbox').getAttribute('aria-labelledby') === 'body-label',
      { message: 'the surface is named by the field label' },
    );
    const surface = result.getByRole('textbox', { name: /Body/ });
    expect(surface.getAttribute('aria-multiline')).toBe('true');
    expect(surface.getAttribute('aria-invalid')).toBe('true');
    const describedBy = surface.getAttribute('aria-describedby') ?? '';
    expect(describedBy).toContain('body-description');
    expect(describedBy).toContain('body-error');
    await fireEvent.click(result.container.querySelector('#body-label')!);
    expect(document.activeElement === surface).toBe(true);
  });
});
