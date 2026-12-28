/** A `<summary>` is a control like the button it replaced (COR-3656). */
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { createRawSnippet, tick } from 'svelte';

setupHappyDom();

mock.module('@floating-ui/dom', () => ({
  computePosition: async () => ({ x: 0, y: 0, placement: 'bottom-start', middlewareData: {} }),
  autoUpdate: (_anchor: unknown, _panel: unknown, update: () => void) => {
    update();
    return () => {};
  },
  arrow: () => ({ name: 'arrow', fn: () => ({}) }),
  flip: () => ({ name: 'flip', fn: () => ({}) }),
  shift: () => ({ name: 'shift', fn: () => ({}) }),
  offset: () => ({ name: 'offset', fn: () => ({}) }),
  size: () => ({ name: 'size', fn: () => ({}) }),
}));

const { cleanup, render } = await import('@testing-library/svelte');
const { default: Popover } = await import('./popover.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe('Popover content with a native disclosure', () => {
  test('initial focus goes to its summary', async () => {
    render(Popover, {
      props: {
        open: true,
        label: 'Details',
        trigger: createRawSnippet(() => ({ render: () => '<button type="button">Open</button>' })),
        children: createRawSnippet(() => ({
          render: () => '<details><summary>More</summary>Inside</details>',
        })),
      },
    });
    for (let turn = 0; turn < 50 && document.activeElement?.localName !== 'summary'; turn += 1) {
      await tick();
    }

    expect(document.activeElement?.textContent).toBe('More');
  });
});
