/** A `<summary>` is a control like the button it replaced (COR-3656). */
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: Fixture } = await import('./description-list-summary.fixture.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe('DescriptionList editor with a native disclosure', () => {
  test('opening it focuses the summary', async () => {
    const { container } = render(Fixture);

    await fireEvent.click(container.querySelector('button')!);
    await tick();
    await tick();

    expect(document.activeElement?.textContent).toBe('More');
  });
});
