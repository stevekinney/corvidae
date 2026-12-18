/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, fireEvent } = await import('@testing-library/svelte');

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
