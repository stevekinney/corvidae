import { describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { fireEvent, render } = await import('@testing-library/svelte');
const { default: Harness } = await import('./list-selection-harness.fixture.svelte');

describe('createListSelection', () => {
  test('toggles keys, selects all, clears, and ignores an absent key', async () => {
    const view = render(Harness);
    const press = (name: string) =>
      fireEvent.click(view.getByRole('button', { name, exact: true }));
    const selected = view.getByRole('status');
    await press('b');
    expect(selected.textContent).toBe('b');
    await press('b');
    expect(selected.textContent).toBe('');
    await press('Toggle missing');
    expect(selected.textContent).toBe('');
    await press('Select all');
    expect(selected.textContent).toBe('a,b,c,d');
    await press('Clear');
    expect(selected.textContent).toBe('');
    await press('Range c');
    expect(selected.textContent).toBe('c');
  });

  test('extends a range in either direction and keeps keys outside the range', async () => {
    const view = render(Harness);
    const press = (name: string) =>
      fireEvent.click(view.getByRole('button', { name, exact: true }));
    const selected = view.getByRole('status');
    await press('a');
    await press('b');
    await press('Range d');
    expect(selected.textContent).toBe('a,b,c,d');
    await press('Clear');
    await press('d');
    await press('Range b');
    expect(selected.textContent).toBe('b,c,d');
  });

  test('prunes vanished keys and the anchor, even if those keys later return', async () => {
    const view = render(Harness, { keys: ['a', 'b', 'c', 'd'] });
    const press = (name: string) =>
      fireEvent.click(view.getByRole('button', { name, exact: true }));
    const selected = view.getByRole('status');
    await press('a');
    await press('b');
    await view.rerender({ keys: ['a', 'c', 'd'] });
    expect(selected.textContent).toBe('a');
    await view.rerender({ keys: ['a', 'b', 'c', 'd'] });
    await press('Range d');
    expect(selected.textContent).toBe('a,d');
  });
});
