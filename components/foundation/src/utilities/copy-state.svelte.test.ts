/// <reference lib="dom" />
import { afterEach, describe, expect, jest, mock, test } from 'bun:test';
import { tick } from 'svelte';

import { setupClipboardTests } from './clipboard-test-support.ts';

setupClipboardTests();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: CopyStateWrapper } = await import('./__test-helpers__/copy-state-wrapper.svelte');

afterEach(() => {
  jest.useRealTimers();
  cleanup();
});

function copiedKey(container: HTMLElement): string | null {
  return container.querySelector('output')?.getAttribute('data-copied-key') ?? null;
}

function stubClipboard(writeText: (text: string) => Promise<void>): void {
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
}

describe('createCopyState', () => {
  test('confirms the copied key, then clears it when the duration ends', async () => {
    jest.useFakeTimers();
    const writeText = mock(async (_text: string) => undefined);
    stubClipboard(writeText);
    const { container, getByRole } = render(CopyStateWrapper, { props: { confirmDuration: 500 } });

    await fireEvent.click(getByRole('button', { name: 'copy json' }));
    await tick();
    expect(writeText).toHaveBeenCalledWith('JSON text');
    expect(copiedKey(container)).toBe('json');

    jest.advanceTimersByTime(499);
    await tick();
    expect(copiedKey(container)).toBe('json');

    jest.advanceTimersByTime(1);
    await tick();
    expect(copiedKey(container)).toBe('');
  });

  test('moves the confirmation to the latest key and restarts the timer', async () => {
    jest.useFakeTimers();
    stubClipboard(async () => undefined);
    const { container, getByRole } = render(CopyStateWrapper, { props: { confirmDuration: 500 } });

    await fireEvent.click(getByRole('button', { name: 'copy json' }));
    await tick();
    jest.advanceTimersByTime(400);
    await fireEvent.click(getByRole('button', { name: 'copy markdown' }));
    await tick();
    expect(copiedKey(container)).toBe('markdown');

    jest.advanceTimersByTime(400);
    await tick();
    expect(copiedKey(container)).toBe('markdown');
    jest.advanceTimersByTime(100);
    await tick();
    expect(copiedKey(container)).toBe('');
  });

  test('shows no confirmation when every clipboard path fails', async () => {
    stubClipboard(async () => {
      throw new Error('denied');
    });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
    const { container, getByRole } = render(CopyStateWrapper);

    await fireEvent.click(getByRole('button', { name: 'copy json' }));
    await tick();
    expect(copiedKey(container)).toBe('');
  });

  test('reset clears the confirmation before the timer fires', async () => {
    jest.useFakeTimers();
    stubClipboard(async () => undefined);
    const { container, getByRole } = render(CopyStateWrapper);

    await fireEvent.click(getByRole('button', { name: 'copy json' }));
    await tick();
    expect(copiedKey(container)).toBe('json');
    await fireEvent.click(getByRole('button', { name: 'reset' }));
    await tick();
    expect(copiedKey(container)).toBe('');
  });
});
