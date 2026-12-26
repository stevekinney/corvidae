/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { tick } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render, fireEvent, cleanup } = await import('@testing-library/svelte');
const { default: Fixture } = await import('./focus-trap-collapsible.fixture.svelte');

afterEach(cleanup);

describe('a focus trap that ends in a closed Collapsible', () => {
  test('wraps between its first control and the Collapsible trigger', async () => {
    const { getByTestId, container } = render(Fixture);
    await tick();
    const first = getByTestId('first');
    const summary = container.querySelector('summary')!;

    summary.focus();
    await fireEvent.keyDown(summary, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    await fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(summary);
  });
});
