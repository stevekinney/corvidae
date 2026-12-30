/** A `<summary>` is a control like the button it replaced (COR-3656). */
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { createRawSnippet, tick } from 'svelte';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: HoverCard } =
  await import('@lostgradient/hover-card/components/hover-card/hover-card.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe('HoverCard content', () => {
  test('warns about a native disclosure, which is interactive', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      render(HoverCard, {
        props: {
          open: true,
          trigger: createRawSnippet(() => ({ render: () => '<a href="#user">User</a>' })),
          children: createRawSnippet(() => ({
            render: () => '<details><summary>More</summary>Inside</details>',
          })),
        },
      });
      await tick();
      await tick();

      expect(warn.mock.calls.flat().join(' ')).toContain('should be non-interactive');
    } finally {
      warn.mockRestore();
    }
  });
});
