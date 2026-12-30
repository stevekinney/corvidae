/** A `<summary>` is a control like the button it replaced (COR-3656). */
import { setupHappyDom } from '@lostgradient/testing';
import { afterEach, describe, expect, test } from 'bun:test';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: Fixture } = await import('./data-grid-summary-fixture.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe('DataGrid cell with a native disclosure', () => {
  test.each(['Enter', ' '])('leaves %p on a summary to the summary', async (key) => {
    const { container } = render(Fixture);
    const summary = container.querySelector('summary')!;
    summary.focus();

    expect(await fireEvent.keyDown(summary, { key })).toBe(true);
    expect(document.activeElement).toBe(summary);
  });
});
