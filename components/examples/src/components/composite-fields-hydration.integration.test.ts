/// <reference lib="dom" />
/**
 * COR-3460: what a person enters into the server HTML of MultiSelect and TagInput is still there,
 * and submits, after hydration. Combobox, PinInput and PhoneInput keep theirs beside them.
 */
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { tick } from 'svelte';

import {
  hydrateServerHtml,
  renderSvelteOnServer,
  requiredInstance,
  setupHappyDom,
} from '@lostgradient/testing';

setupHappyDom();

const { default: MultiSelect } =
  await import('@lostgradient/multi-select/components/multi-select/multi-select.svelte');
const { default: TagInput } =
  await import('@lostgradient/tag-input/components/tag-input/tag-input.svelte');

function source(path: string): string {
  return new URL(`../../../${path}`, import.meta.url).pathname;
}

const toolsProps = {
  id: 'tools',
  label: 'Tools',
  name: 'tool',
  items: [
    { id: 'saw', label: 'Saw' },
    { id: 'drill', label: 'Drill' },
    { id: 'file', label: 'File' },
    { id: 'vise', label: 'Vise', disabled: true },
  ],
  selectedIds: ['vise', 'saw'],
};
const tagProps = { id: 'tags', name: 'tag', value: ['svelte'], 'aria-label': 'Topics' };

// Server rendering spawns a Bun process, so it runs once at module scope, off bun's per-test clock.
const generatedIdProps = { name: 'tag', 'aria-label': 'Topics' };
const [toolsHtml, tagHtml, generatedIdHtml] = await Promise.all([
  renderSvelteOnServer(source('multi-select/src/components/multi-select/multi-select.svelte'), {
    ...toolsProps,
  }),
  renderSvelteOnServer(source('tag-input/src/components/tag-input/tag-input.svelte'), tagProps),
  renderSvelteOnServer(
    source('tag-input/src/components/tag-input/tag-input.svelte'),
    generatedIdProps,
  ),
]);

let cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups) await cleanup();
  cleanups = [];
  document.body.replaceChildren();
});

/** Hydrates `html` inside a form, after `enter` has changed the server DOM as a person would. */
async function hydrateInForm<Props extends Record<string, unknown>>(
  component: Parameters<typeof hydrateServerHtml<Props>>[0],
  html: string,
  props: Props,
  enter: (form: HTMLFormElement) => void = () => {},
) {
  const form = document.createElement('form');
  let served: [string, string][] = [];
  const hydrated = hydrateServerHtml(component, html, props, (container) => {
    form.append(container);
    document.body.append(form);
    enter(form);
    served = entries(form);
  });
  cleanups.push(hydrated.cleanup);
  await tick();
  await tick();
  return { form, served, warnings: hydrated.warnings };
}

function entries(form: HTMLFormElement): [string, string][] {
  return [...new FormData(form)].map(([key, value]) => [
    key,
    typeof value === 'string' ? value : value.name,
  ]);
}

function input(form: HTMLFormElement, selector: string): HTMLInputElement {
  return requiredInstance(form.querySelector(selector), HTMLInputElement);
}

describe('MultiSelect hydration', () => {
  test('submits the selected options from server HTML, a selected disabled one included', async () => {
    const { served, form } = await hydrateInForm(MultiSelect, toolsHtml, toolsProps);
    expect(served).toEqual([
      ['tool', 'saw'],
      ['tool', 'vise'],
    ]);
    // Mounted, the hidden inputs keep the order the values were selected in.
    expect(entries(form)).toEqual([
      ['tool', 'vise'],
      ['tool', 'saw'],
    ]);
  });

  test('keeps what was checked before hydration', async () => {
    const onSelectedIdsChange = mock((_ids: string[]) => {});
    const { served, form, warnings } = await hydrateInForm(
      MultiSelect,
      toolsHtml,
      { ...toolsProps, onSelectedIdsChange },
      (servedForm) => {
        input(servedForm, 'input[type="checkbox"][value="saw"]').checked = false;
        input(servedForm, 'input[type="checkbox"][value="file"]').checked = true;
      },
    );
    expect(served).toEqual([
      ['tool', 'file'],
      ['tool', 'vise'],
    ]);
    expect(entries(form)).toEqual([
      ['tool', 'vise'],
      ['tool', 'file'],
    ]);
    expect(onSelectedIdsChange.mock.calls).toEqual([[['vise', 'file']]]);
    expect(warnings.filter((warning) => warning.includes('hydration'))).toEqual([]);
  });
});

describe('TagInput hydration', () => {
  test('turns a draft typed before hydration into a tag', async () => {
    const { served, form } = await hydrateInForm(TagInput, tagHtml, tagProps, (servedForm) => {
      input(servedForm, '.cinder-tag-input__input').value = 'bun';
    });
    expect(served).toEqual([
      ['tag', 'svelte'],
      ['tag', 'bun'],
    ]);
    expect(entries(form)).toEqual(served);
    expect(input(form, '.cinder-tag-input__input').value).toBe('');
  });

  test('keeps a typed draft when the field has no id of its own', async () => {
    const { form } = await hydrateInForm(TagInput, generatedIdHtml, generatedIdProps, (served) => {
      input(served, '.cinder-tag-input__input').value = 'bun';
    });
    expect(entries(form)).toEqual([['tag', 'bun']]);
  });

  test('sends an empty entry for an untouched draft only until it mounts', async () => {
    const { served, form } = await hydrateInForm(TagInput, tagHtml, tagProps);
    expect(served).toEqual([
      ['tag', 'svelte'],
      ['tag', ''],
    ]);
    expect(entries(form)).toEqual([['tag', 'svelte']]);
  });

  test('keeps a refused draft on screen, invalid, and does not submit it', async () => {
    const { form } = await hydrateInForm(TagInput, tagHtml, tagProps, (servedForm) => {
      input(servedForm, '.cinder-tag-input__input').value = 'svelte';
    });
    const draft = input(form, '.cinder-tag-input__input');
    expect(draft.value).toBe('svelte');
    expect(draft.getAttribute('aria-invalid')).toBe('true');
    expect(form.querySelector('.cinder-tag-input__error')?.textContent).toContain('already added');
    expect(entries(form)).toEqual([['tag', 'svelte']]);
  });
});
