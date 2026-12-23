/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import {
  DEFAULT_TEST_VIEWPORT,
  setTestViewportWidth,
} from '@lostgradient/component-tooling/test/viewport.ts';
import { setupHappyDom } from '@lostgradient/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';

import type { CommandPaletteStatus } from './command-palette.types.ts';

setupHappyDom();

// happy-dom does not implement the dialog methods; the palette needs a `close` event from close().
Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
  value: function (this: HTMLDialogElement) {
    Object.defineProperty(this, 'open', { value: true, configurable: true, writable: true });
    this.setAttribute('open', '');
  },
  configurable: true,
  writable: true,
});
Object.defineProperty(HTMLDialogElement.prototype, 'close', {
  value: function (this: HTMLDialogElement) {
    Object.defineProperty(this, 'open', { value: false, configurable: true, writable: true });
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  },
  configurable: true,
  writable: true,
});

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: Fixture } = await import('../../test/fixtures/command-palette-fixture.svelte');
const { resetEscapeStack, resetScrollLock } =
  await import('@lostgradient/foundation/_internal/overlay.ts');

beforeEach(() => {
  resetEscapeStack();
  resetScrollLock();
});
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  setTestViewportWidth(DEFAULT_TEST_VIEWPORT.width);
});

async function openPalette(props: Record<string, unknown> = {}) {
  const result = render(Fixture, { props });
  const ready =
    Array.isArray(props['items']) && props['items'].length === 0 ? 'combobox' : 'option';
  await waitUntil(() => result.container.querySelector(`[role="${ready}"]`) !== null);
  const input = result.container.querySelector<HTMLInputElement>('[role="combobox"]')!;
  return { ...result, input };
}

const politeRegion = (container: Element) =>
  container.querySelector<HTMLElement>('.cinder-command-palette__status-text[role="status"]')!;
const alertRegion = (container: Element) =>
  container.querySelector<HTMLElement>('.cinder-command-palette__status-text[role="alert"]')!;
const selectedRow = (container: Element) =>
  container.querySelector('[role="option"][aria-selected="true"]')?.textContent?.trim();

describe('CommandPalette status', () => {
  test.each(['loading', 'info', 'success', 'warning'] as const)(
    'says a %s status politely beside the rows',
    async (kind) => {
      const { container } = await openPalette({
        status: { kind, title: 'A title', description: 'A description.' },
      });
      expect(politeRegion(container).textContent).toContain('A title');
      expect(politeRegion(container).textContent).toContain('A description.');
      expect(alertRegion(container).textContent?.trim()).toBe('');
      expect(container.querySelectorAll('[role="option"]')).toHaveLength(3);
      expect(container.querySelector('[role="listbox"]')!.contains(politeRegion(container))).toBe(
        false,
      );
    },
  );

  test('says a failure as an alert, with its action outside the announced text', async () => {
    let retries = 0;
    const { container, getByRole, input } = await openPalette({
      status: {
        kind: 'error',
        title: 'Search didn’t load',
        action: { label: 'Try again', onSelect: () => (retries += 1) },
      },
    });
    expect(alertRegion(container).textContent?.trim()).toBe('Search didn’t load');
    expect(politeRegion(container).textContent?.trim()).toBe('');
    const retry = getByRole('button', { name: 'Try again' });
    expect(alertRegion(container).contains(retry)).toBe(false);
    retry.focus();
    await fireEvent.click(retry);
    expect(retries).toBe(1);
    // The button goes away once the retry starts, so focus is back on the search field first.
    expect(document.activeElement).toBe(input);
  });

  test('keeps the query and the selected row as the status changes', async () => {
    const { container, input, rerender } = await openPalette({ initialQuery: '' });
    await fireEvent.input(input, { target: { value: 'typed' } });
    await fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(selectedRow(container)).toBe('Gamma');
    for (const kind of ['loading', 'error', 'warning'] as const) {
      await rerender({ status: { kind, title: kind } });
      expect(input.value).toBe('typed');
      expect(selectedRow(container)).toBe('Gamma');
    }
  });

  test('announces once: an equal status leaves both live regions untouched', async () => {
    const status = (): CommandPaletteStatus => ({ kind: 'error', title: 'Search didn’t load' });
    const { container, rerender } = await openPalette();
    const polite = politeRegion(container);
    const alert = alertRegion(container);
    // Both regions are in the page before they have anything to say, or a screen reader misses it.
    expect(polite.isConnected && alert.isConnected).toBe(true);
    await rerender({ status: status() });
    expect(alertRegion(container)).toBe(alert);
    const nodes = [...alert.childNodes];
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((mutations) => records.push(...mutations));
    observer.observe(alert, { childList: true, characterData: true, subtree: true });
    await rerender({ status: status() });
    records.push(...observer.takeRecords());
    observer.disconnect();
    expect(records).toHaveLength(0);
    expect([...alert.childNodes]).toEqual(nodes);
  });

  test('takes the place of the empty message', async () => {
    const result = render(Fixture, {
      props: { items: [], status: { kind: 'loading', title: 'Searching…' } },
    });
    await waitUntil(() => politeRegion(result.container)?.textContent?.includes('Searching…'));
    expect(result.container.textContent).not.toContain('No results');
    await result.rerender({ status: undefined });
    await waitUntil(() => result.container.textContent.includes('No results'));
  });
});

describe('CommandPalette list name', () => {
  test('is unnamed by default and named by listLabel', async () => {
    const { container, rerender } = await openPalette();
    const list = container.querySelector('[role="listbox"]')!;
    expect(list.hasAttribute('aria-label')).toBe(false);
    await rerender({ listLabel: 'Results' });
    expect(list.getAttribute('aria-label')).toBe('Results');
  });
});

describe('CommandPalette close button', () => {
  test('closeButtonVisible draws one in the centred panel in place of the key hint', async () => {
    let closed = 0;
    const { container, getByRole } = await openPalette({
      closeButtonVisible: true,
      escapeHint: 'Esc',
      onClosed: () => (closed += 1),
    });
    expect(container.querySelector('dialog')!.hasAttribute('data-cinder-sheet')).toBe(false);
    expect(container.querySelector('.cinder-command-palette__escape')).toBeNull();
    const search = container.querySelector<HTMLElement>('.cinder-command-palette__search')!;
    const close = search.querySelector<HTMLButtonElement>('button')!;
    expect(getByRole('button', { name: 'Close', description: 'Close (Esc)' })).toBe(close);
    await fireEvent.click(close);
    await waitUntil(() => closed === 1);
  });

  test('the sheet has one button: text by default, the icon with closeButtonVisible', async () => {
    setTestViewportWidth(375);
    const buttonsIn = (container: HTMLElement) =>
      container.querySelectorAll<HTMLButtonElement>('.cinder-command-palette__search button');
    const plain = await openPalette({});
    expect(buttonsIn(plain.container)).toHaveLength(1);
    expect(buttonsIn(plain.container)[0]!.textContent?.trim()).toBe('Close');
    plain.unmount();

    const icon = await openPalette({ closeButtonVisible: true, escapeHint: 'Esc' });
    const [close, ...others] = buttonsIn(icon.container);
    expect(others).toHaveLength(0);
    expect(close!.textContent?.trim()).toBe('');
    expect(close!.getAttribute('aria-label')).toBe('Close');
    expect(close!.title).toBe('Close (Esc)');
  });
});

describe('CommandPalette Shift+Return', () => {
  test('is separate from Return when the page handles it', async () => {
    const selected: string[] = [];
    const queries: string[] = [];
    const { input } = await openPalette({
      onSelected: (value: string) => selected.push(value),
      onShiftEnter: ({ query }: { query: string }) => queries.push(query),
    });
    await fireEvent.input(input, { target: { value: 'buy stamps' } });
    const propagated = await fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(propagated).toBe(false);
    expect(queries).toEqual(['buy stamps']);
    expect(selected).toEqual([]);
    await fireEvent.keyDown(input, { key: 'Enter' });
    expect(selected).toEqual(['alpha']);
    expect(queries).toHaveLength(1);
  });

  test.each([
    ['a disabled first row', [{ value: 'alpha', label: 'Alpha', disabled: true }]],
    ['no rows', []],
  ])('fires with an empty query and %s', async (_, items) => {
    const queries: string[] = [];
    const { input } = await openPalette({
      items,
      onShiftEnter: ({ query }: { query: string }) => queries.push(query),
    });
    await fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(queries).toEqual(['']);
  });

  test('is ignored while composing text', async () => {
    let calls = 0;
    const { input } = await openPalette({ onShiftEnter: () => (calls += 1) });
    await fireEvent.keyDown(input, { key: 'Enter', shiftKey: true, isComposing: true });
    await fireEvent.keyDown(input, { key: 'Enter', shiftKey: true, keyCode: 229 });
    expect(calls).toBe(0);
  });

  test('acts like Return when the page does not handle it', async () => {
    const selected: string[] = [];
    const { input } = await openPalette({ onSelected: (value: string) => selected.push(value) });
    await fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(selected).toEqual(['alpha']);
  });
});
