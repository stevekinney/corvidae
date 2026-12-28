/** A `<summary>` is a control like the button it replaced (COR-3656). */
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { createRawSnippet } from 'svelte';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: Carousel } = await import('./carousel.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe('Carousel slide with a native disclosure', () => {
  test('leaves a key pressed on a summary to the summary', async () => {
    const { container } = render(Carousel, {
      props: {
        label: 'Slides',
        slides: [
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' },
        ],
        slide: createRawSnippet(() => ({
          render: () => '<details><summary>More</summary>Inside</details>',
        })),
      },
    });
    const summary = container.querySelector('summary')!;
    summary.focus();

    expect(await fireEvent.keyDown(summary, { key: 'ArrowRight' })).toBe(true);
    expect(document.activeElement).toBe(summary);
  });
});
