import { afterAll, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

import { keepLineFitted } from './fit-line-labels.ts';

setupHappyDom();

afterAll(() => {
  document.body.replaceChildren();
});

/**
 * A line of a time, Reply details and Branch whose last control wraps unless the line has given up
 * `needed` of its words (happy-dom lays nothing out, so each control reports where the column would
 * put it).
 */
function lineThatWrapsUnless(needed: 'none' | 'details' | 'all'): HTMLElement {
  const line = document.createElement('div');
  const rank = { none: 0, details: 1, all: 2 } as const;
  const given = (): number =>
    rank[(line.dataset['compact'] as 'details' | 'all' | undefined) ?? 'none'];
  const place = (element: HTMLElement, top: () => number): void => {
    element.getBoundingClientRect = () => ({ top: top(), height: 24 }) as DOMRect;
  };
  const time = document.createElement('time');
  const details = document.createElement('button');
  const branch = document.createElement('button');
  place(time, () => 0);
  place(details, () => 0);
  // The last control starts a row of its own while the line has not given up enough.
  place(branch, () => (given() >= rank[needed] ? 0 : 32));
  line.append(time, details, branch);
  document.body.append(line);
  return line;
}

describe('fitLineLabels', () => {
  test('a line that fits keeps every word', () => {
    const line = lineThatWrapsUnless('none');
    keepLineFitted(line);
    expect(line.dataset['compact']).toBeUndefined();
  });

  test('a line that wraps gives up Reply details first, and Branch only when that is not enough', () => {
    const first = lineThatWrapsUnless('details');
    keepLineFitted(first);
    expect(first.dataset['compact']).toBe('details');

    const second = lineThatWrapsUnless('all');
    keepLineFitted(second);
    expect(second.dataset['compact']).toBe('all');
  });

  test('it starts from the full line each time, so a column that grew back gets its words back', () => {
    const line = lineThatWrapsUnless('all');
    keepLineFitted(line);
    expect(line.dataset['compact']).toBe('all');
    // The column grew: nothing wraps now, whatever the line had given up.
    for (const item of line.querySelectorAll<HTMLElement>('time, button')) {
      item.getBoundingClientRect = () => ({ top: 0, height: 24 }) as DOMRect;
    }
    keepLineFitted(line);
    expect(line.dataset['compact']).toBeUndefined();
  });

  test('the line is fitted again when its column changes and when its contents do, until it is released', async () => {
    const callbacks: Array<() => void> = [];
    let disconnected = 0;
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {
        disconnected += 1;
      }
    } as unknown as typeof ResizeObserver;
    try {
      // The column is `column` wide; the last control wraps when the time (its text) and the
      // column leave it no room, unless the line has given up its words.
      const state = { column: 400 };
      const line = document.createElement('div');
      const time = document.createElement('time');
      time.textContent = '3:08 PM';
      const branch = document.createElement('button');
      const wide = (): boolean => state.column - time.textContent.length * 10 < 300;
      time.getBoundingClientRect = () => ({ top: 0, height: 24 }) as DOMRect;
      branch.getBoundingClientRect = () =>
        ({ top: wide() && line.dataset['compact'] === undefined ? 32 : 0, height: 24 }) as DOMRect;
      line.append(time, branch);
      document.body.append(line);

      const release = keepLineFitted(line) as () => void;
      expect(line.dataset['compact']).toBeUndefined();

      // The column narrows: the resize observer says so.
      state.column = 330;
      callbacks[0]!();
      expect(line.dataset['compact']).toBe('details');

      // The column grows back.
      state.column = 400;
      callbacks[0]!();
      expect(line.dataset['compact']).toBeUndefined();

      // The time gains its date: the mutation observer says so, with no resize.
      time.textContent = 'Dec 17, 3:08 PM';
      await Promise.resolve();
      await Promise.resolve();
      expect(line.dataset['compact']).toBe('details');

      release();
      expect(disconnected).toBe(1);
    } finally {
      globalThis.ResizeObserver = original;
    }
  });
});
