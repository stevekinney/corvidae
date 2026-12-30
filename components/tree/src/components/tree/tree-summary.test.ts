/** A `<summary>` is a control like the button it replaced (COR-3656). */
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, mock, test } from 'bun:test';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: Fixture } = await import('./tree-summary.fixture.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe('TreeItem row with a native disclosure', () => {
  test.each(['Enter', ' '])('leaves %p on a summary to the summary', async (key) => {
    const onSelectedIdsChange = mock();
    const { container } = render(Fixture, { props: { onSelectedIdsChange } });

    expect(await fireEvent.keyDown(container.querySelector('summary')!, { key })).toBe(true);
    expect(onSelectedIdsChange).not.toHaveBeenCalled();
  });

  test('a click on a summary does not select the row', async () => {
    const onSelectedIdsChange = mock();
    const { container } = render(Fixture, { props: { onSelectedIdsChange } });

    await fireEvent.click(container.querySelector('summary')!);

    expect(onSelectedIdsChange).not.toHaveBeenCalled();
  });
});
