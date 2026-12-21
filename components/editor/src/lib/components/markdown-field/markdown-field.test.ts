/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

setupHappyDom();

const [{ default: Harness }, { cleanup, fireEvent, render }] = await Promise.all([
  import('./markdown-field-harness.svelte'),
  import('@testing-library/svelte'),
]);

afterEach(() => cleanup());

const SOURCE =
  '## Title\n\nSome **bold** and _italic_ with a [link](https://example.com).\n\n- first\n- second';

async function mount(props: { initialValue?: string; description?: string; error?: string }) {
  const result = render(Harness, { props });
  await waitUntil(
    () =>
      result.container.querySelector('.markdown-editor-wrapper')?.getAttribute('data-ready') ===
      'true',
    { message: 'the editor is ready' },
  );
  return result;
}

describe('MarkdownField', () => {
  test('renders Markdown formatted and never draws its syntax', async () => {
    const result = await mount({ initialValue: SOURCE });
    const surface = result.getByRole('textbox', { name: 'Notes' });
    expect(surface.querySelector('h2')?.textContent).toBe('Title');
    expect(surface.querySelector('strong')?.textContent).toBe('bold');
    expect(surface.querySelector('em')?.textContent).toBe('italic');
    expect(surface.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
    expect(surface.querySelectorAll('ul > li')).toHaveLength(2);
    expect(surface.textContent).not.toContain('**');
    expect(surface.textContent).not.toContain('## ');
  });

  test('round-trips bold, italic, a link, a bulleted list and a heading as Markdown', async () => {
    const result = await mount({ initialValue: SOURCE });
    // The serializer's own spelling of a bullet is `*`; everything else comes back as written.
    expect(result.component.getLiveMarkdown().trim()).toBe(
      SOURCE.replace('- first', '* first').replace('- second', '* second'),
    );
  });

  test('an edit in the surface writes Markdown to the bound value', async () => {
    const result = await mount({ initialValue: 'plain' });
    const view = result.component.getView();
    if (!view) throw new Error('The editor view is not ready.');
    const bold = view.state.schema.marks['strong'];
    if (!bold) throw new Error('The schema has no strong mark.');
    view.dispatch(view.state.tr.insertText(' more', view.state.doc.content.size - 1));
    view.dispatch(view.state.tr.addMark(1, view.state.doc.content.size - 1, bold.create()));
    await waitUntil(() => result.component.getValue().includes('**'), {
      message: 'the edit reaches the bound value',
    });
    expect(result.component.getValue().trim()).toBe('**plain more**');
  });

  test('setting value renders it formatted', async () => {
    const result = await mount({ initialValue: '' });
    result.component.setValue('Now **bold**');
    await waitUntil(
      () => result.getByRole('textbox', { name: 'Notes' }).querySelector('strong') !== null,
      { message: 'the new value renders' },
    );
    expect(
      result.getByRole('textbox', { name: 'Notes' }).querySelector('strong')?.textContent,
    ).toBe('bold');
  });

  test('submits the Markdown under its name, and adds the live document when the form builds its data', async () => {
    const result = await mount({ initialValue: 'saved **text**' });
    const form = result.getByTestId('form') as HTMLFormElement;
    const submittedBy = (data: FormData) => {
      form.dispatchEvent(Object.assign(new Event('formdata'), { formData: data }));
      const submitted = data.get('notes');
      return typeof submitted === 'string' ? submitted.trim() : submitted;
    };
    // The browser fires `formdata` on the form whenever it builds the form's data.
    expect(submittedBy(new FormData())).toBe('saved **text**');

    // An edit the editor has not reported yet is in the live document only.
    const view = result.component.getView();
    if (!view) throw new Error('The editor view is not ready.');
    view.dispatch(view.state.tr.insertText('!', view.state.doc.content.size - 1));
    expect(result.component.getValue().trim()).toBe('saved **text**');
    expect(submittedBy(new FormData())).toBe('saved **text!**');
  });

  test('has no Write or Preview control', async () => {
    const result = await mount({ initialValue: '' });
    expect(result.queryByRole('radio', { name: 'Write' })).toBeNull();
    expect(result.queryByRole('radio', { name: 'Preview' })).toBeNull();
    expect(result.queryByRole('radiogroup')).toBeNull();
  });

  test('names the surface with the label and exposes textbox semantics, description and error', async () => {
    const result = await mount({
      initialValue: '',
      description: 'Markdown is supported.',
      error: 'Too short.',
    });
    const surface = result.getByRole('textbox', { name: 'Notes' });
    expect(surface.getAttribute('aria-multiline')).toBe('true');
    expect(surface.getAttribute('aria-labelledby')).toBe('field-label');
    expect(surface.getAttribute('aria-invalid')).toBe('true');
    const describedBy = surface.getAttribute('aria-describedby') ?? '';
    expect(describedBy).toContain('field-description');
    expect(describedBy).toContain('field-error');
    expect(result.container.querySelector('#field-label')?.textContent?.trim()).toBe('Notes');
  });

  test('toggles the toolbar with aria-pressed and a label that names the next action', async () => {
    const result = await mount({ initialValue: '' });
    expect(result.getByRole('toolbar')).toBeTruthy();
    const hide = result.getByRole('button', { name: 'Hide formatting' });
    expect(hide.getAttribute('aria-pressed')).toBe('true');
    await fireEvent.click(hide);
    await tick();
    expect(result.component.getToolbarVisible()).toBe(false);
    expect(result.queryByRole('toolbar')).toBeNull();
    const show = result.getByRole('button', { name: 'Show formatting' });
    expect(show.getAttribute('aria-pressed')).toBe('false');
    await fireEvent.click(show);
    await tick();
    expect(result.getByRole('toolbar')).toBeTruthy();
  });
});

describe('MarkdownField inside a FormField', () => {
  test('takes its name, description and error from the surrounding field', async () => {
    const { default: InFormField } = await import('./markdown-field-in-form-field-harness.svelte');
    const result = render(InFormField);
    await waitUntil(
      () =>
        result.container.querySelector('.markdown-editor-wrapper')?.getAttribute('data-ready') ===
        'true',
      { message: 'the editor is ready' },
    );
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
  });
});
