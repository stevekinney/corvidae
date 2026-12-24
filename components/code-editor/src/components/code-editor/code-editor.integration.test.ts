/// <reference lib="dom" />
/**
 * The server HTML, and what hydrating it does with an edit made in it before Cinder's script ran.
 * Server rendering spawns a Bun process, so it runs once at module scope.
 */
import { afterEach, describe, expect, mock, test } from 'bun:test';

import {
  prepareSvelteServerSource,
  renderSvelteOnServer,
  requiredInstance,
  setupHappyDom,
} from '@lostgradient/testing';
import { flushSync, hydrate, tick, unmount } from 'svelte';

setupHappyDom();

const { default: CodeEditor } = await import('./code-editor.svelte');

const source = new URL('./code-editor.svelte', import.meta.url).pathname;
await prepareSvelteServerSource(source);
const base = { id: 'source', label: 'Source', name: 'source' };
const props = { ...base, value: 'served', rows: 5 };
const [html, newlineHtml] = await Promise.all([
  renderSvelteOnServer(source, props),
  renderSvelteOnServer(source, { ...base, value: '\nsecond line' }),
]);

const disposals: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
});

/** Parse the server HTML into a form, let a person at it, then hydrate. */
async function hydrateAfter(
  edit: (textarea: HTMLTextAreaElement) => void,
  extra: Record<string, unknown> = {},
) {
  const form = document.createElement('form');
  form.innerHTML = html;
  document.body.append(form);
  const textarea = requiredInstance(form.querySelector('textarea'), HTMLTextAreaElement);
  edit(textarea);
  const instance = hydrate(CodeEditor, { target: form, props: { ...props, ...extra } });
  disposals.push(async () => {
    await unmount(instance, { outro: false });
    form.remove();
  });
  flushSync();
  await tick();
  return { form, textarea };
}

describe('CodeEditor — server HTML', () => {
  test('is a labelled textarea that holds the value', () => {
    const container = document.createElement('div');
    container.innerHTML = html;
    const textarea = requiredInstance(container.querySelector('textarea'), HTMLTextAreaElement);

    expect(textarea.value).toBe('served');
    expect(textarea.name).toBe('source');
    expect(textarea.id).toBe('source');
    expect(textarea.hasAttribute('hidden')).toBe(false);
    expect(textarea.getAttribute('rows')).toBe('5');
    expect(container.querySelector('label')?.getAttribute('for')).toBe('source');
    expect(container.querySelector('.cm-editor')).toBeNull();
  });

  test('keeps a newline that opens the value, which the HTML parser would drop', () => {
    expect(newlineHtml).toContain('>\n\nsecond line</textarea>');
  });
});

describe('CodeEditor — hydration', () => {
  test('keeps and reports an edit typed before it', async () => {
    const onValueChange = mock();

    const { form, textarea } = await hydrateAfter(
      (element) => {
        element.value = 'served and typed';
      },
      { onValueChange },
    );

    expect(form.querySelector('textarea')).toBe(textarea);
    expect(textarea.value).toBe('served and typed');
    expect(new FormData(form).getAll('source')).toEqual(['served and typed']);
    expect(onValueChange).toHaveBeenCalledWith('served and typed');
  });

  test('keeps a field the person emptied', async () => {
    const { textarea } = await hydrateAfter((element) => {
      element.value = '';
    });

    expect(textarea.value).toBe('');
  });

  test('reports nothing for an untouched field, and keeps its reset value', async () => {
    const onValueChange = mock();

    const { form, textarea } = await hydrateAfter(() => {}, { onValueChange });
    expect(textarea.value).toBe('served');
    expect(textarea.hasAttribute('data-cinder-server')).toBe(false);
    expect(onValueChange).not.toHaveBeenCalled();

    textarea.value = 'changed';
    form.reset();
    expect(textarea.value).toBe('served');
  });

  test('a reset after an edit made before it restores the server value', async () => {
    const { form, textarea } = await hydrateAfter((element) => {
      element.value = 'typed early';
    });

    form.reset();

    expect(textarea.value).toBe('served');
  });
});
