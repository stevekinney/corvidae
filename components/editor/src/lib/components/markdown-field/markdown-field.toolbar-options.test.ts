/// <reference lib="dom" />
import { setupHappyDom } from '@lostgradient/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { tick } from 'svelte';

setupHappyDom();

const [{ default: Harness }, { cleanup, fireEvent, render }] = await Promise.all([
  import('./markdown-field-harness.fixture.svelte'),
  import('@testing-library/svelte'),
]);

const restorers: { mockRestore: () => void }[] = [];

afterEach(() => {
  cleanup();
  for (const restorer of restorers.splice(0)) restorer.mockRestore();
});

async function mount(props: Record<string, unknown> = {}) {
  const result = render(Harness, { props });
  await waitUntil(
    () =>
      result.container.querySelector('.markdown-editor-wrapper')?.getAttribute('data-ready') ===
      'true',
    { message: 'the editor is ready' },
  );
  const surface = () => {
    const element = result.container.querySelector<HTMLElement>('.ProseMirror');
    if (!element) throw new Error('The surface is not ready.');
    return element;
  };
  const press = async (key: string) => {
    const mac = /Mac|iP(hone|[oa]d)/.test(navigator.platform);
    surface().dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
        ...(mac ? { metaKey: true } : { ctrlKey: true }),
      }),
    );
    await tick();
  };
  const names = () =>
    [...(result.container.querySelector('[role="toolbar"]')?.querySelectorAll('button') ?? [])].map(
      (button) => button.getAttribute('aria-label'),
    );
  return { ...result, surface, press, names };
}

const FOUR = ['bold', 'italic', 'link', 'bullet-list'];

describe('MarkdownField toolbar options', () => {
  test('keeps the whole toolbar and its name when nothing is asked', async () => {
    const field = await mount({ initialValue: 'text' });
    expect(field.getByRole('toolbar').getAttribute('aria-label')).toBe('Formatting toolbar');
    for (const name of ['Undo', 'Redo', 'Inline Code', 'Strikethrough', 'Blockquote']) {
      expect(field.names().some((label) => label?.startsWith(name))).toBe(true);
    }
  });

  test('draws the named buttons in the order given, under the name given', async () => {
    const field = await mount({
      initialValue: 'text',
      toolbarButtons: [...FOUR].reverse(),
      toolbarLabel: 'Formatting',
    });
    expect(field.getByRole('toolbar', { name: 'Formatting' })).not.toBeNull();
    expect(field.names().map((label) => label?.split(' (')[0])).toEqual([
      'Bullet List',
      'Insert Link',
      'Italic',
      'Bold',
    ]);
    expect(field.queryByRole('button', { name: 'More formatting' })).toBeNull();
  });

  test('gives a named button its new name, and leaves the rest their own', async () => {
    const field = await mount({
      initialValue: 'text',
      toolbarButtonLabels: { bold: 'Heavy', link: 'Add link', 'block-type': 'Style' },
    });
    const names = field.names().map((label) => label?.split(' (')[0]);
    for (const name of ['Heavy', 'Add link', 'Style: Paragraph', 'Italic', 'Undo']) {
      expect(names).toContain(name);
    }
    expect(names).not.toContain('Bold');
    expect(names).not.toContain('Insert Link');
  });

  test('takes a new name for every button that has one', async () => {
    const toolbarButtonLabels = {
      undo: 'Back',
      redo: 'Again',
      'block-type': 'Style',
      bold: 'Heavy',
      italic: 'Slanted',
      code: 'Snippet',
      strikethrough: 'Struck',
      link: 'Add link',
      'bullet-list': 'Bulleted',
      'ordered-list': 'Numbered',
      blockquote: 'Quoted',
    };
    const field = await mount({ initialValue: 'text', toolbarButtonLabels });
    const names = field.names().map((label) => label?.split(' (')[0]);
    for (const name of Object.values(toolbarButtonLabels)) {
      expect(names).toContain(name === 'Style' ? 'Style: Paragraph' : name);
    }
  });

  test('keeps a button’s own name when the name given is empty', async () => {
    const field = await mount({
      initialValue: 'text',
      toolbarButtons: FOUR,
      toolbarButtonLabels: { bold: '' },
    });
    expect(field.names()[0]?.split(' (')[0]).toBe('Bold');
  });

  test('a listed button formats the selection', async () => {
    const field = await mount({ initialValue: 'plain', toolbarButtons: FOUR });
    await field.press('a');
    await fireEvent.click(field.getByRole('button', { name: /^Bold/ }));
    await waitUntil(() => field.component.getValue().includes('**plain**'), {
      message: 'the text is bold',
    });
  });

  test('a shortcut keeps working while its button is left out', async () => {
    const field = await mount({ initialValue: 'plain', toolbarButtons: ['italic'] });
    await field.press('a');
    await field.press('b');
    await waitUntil(() => field.component.getValue().includes('**plain**'), {
      message: 'Mod-b still makes the text bold',
    });
  });

  test.each([
    ['an empty list', []],
    ['only unknown names', ['underline']],
  ])('%s draws no toolbar and no control to show one', async (_, toolbarButtons) => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    restorers.push(warn);
    const field = await mount({ initialValue: 'text', toolbarButtons });
    expect(field.queryByRole('toolbar')).toBeNull();
    expect(field.queryByRole('button', { name: /formatting/i })).toBeNull();
  });

  test('skips unknown and repeated names', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    restorers.push(warn);
    const field = await mount({
      initialValue: 'text',
      toolbarButtons: ['bold', 'underline', 'bold'],
    });
    expect(field.names().map((label) => label?.split(' (')[0])).toEqual(['Bold']);
    expect(warn).toHaveBeenCalled();
  });
});
