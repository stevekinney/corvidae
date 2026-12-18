/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, fireEvent, cleanup } = await import('@testing-library/svelte');

beforeEach(() => {
  document.body.replaceChildren();
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe('ClickAwayListener basic example', () => {
  test('closing with the Close button returns focus to the opener instead of dropping it on the body', async () => {
    const { default: BasicExample } = await import('./examples/basic.example.svelte');
    const { getByRole, queryByText } = render(BasicExample);
    const opener = getByRole('button', { name: 'Open inline editor' });
    await fireEvent.click(opener);
    await tick();
    await fireEvent.click(getByRole('button', { name: 'Close' }));
    await tick();
    expect(queryByText('Click outside this box to dismiss it.')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});
