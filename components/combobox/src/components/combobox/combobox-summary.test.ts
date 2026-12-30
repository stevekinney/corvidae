/** A `<summary>` is a control like the button it replaced (COR-3656). */
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { createRawSnippet, tick } from 'svelte';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: Combobox } = await import('./combobox.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe('Combobox panel', () => {
  test('a press on a summary in the footer is left to the browser', async () => {
    const { container } = render(Combobox, {
      props: {
        id: 'fruit',
        label: 'Fruit',
        options: [{ value: 'apple', label: 'Apple' }],
        footer: createRawSnippet(() => ({
          render: () => '<details><summary>More</summary>Inside</details>',
        })),
      },
    });
    const input = container.querySelector('input')!;
    input.focus();
    await fireEvent.keyDown(input, { key: 'ArrowDown' });
    await tick();

    expect(await fireEvent.mouseDown(document.body.querySelector('summary')!)).toBe(true);
  });
});
