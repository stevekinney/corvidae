/** A `<summary>` is a control like the button it replaced (COR-3656). */
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { createRawSnippet } from 'svelte';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: ZoomPanViewer } = await import('./zoom-pan-viewer.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe('ZoomPanViewer content', () => {
  test('a press on a summary is not taken as the start of a drag', async () => {
    const { container } = render(ZoomPanViewer, {
      props: {
        'aria-label': 'Diagram',
        children: createRawSnippet(() => ({
          render: () => '<details><summary>More</summary>Inside</details>',
        })),
      },
    });
    let captured = 0;
    container.querySelector<HTMLElement>('.cinder-zoom-pan-viewer')!.setPointerCapture = () => {
      captured += 1;
    };

    await fireEvent.pointerDown(container.querySelector('summary')!, { pointerId: 1 });

    expect(captured).toBe(0);
  });
});
