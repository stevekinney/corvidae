/// <reference lib="dom" />
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

class TestResizeObserver {
  observe(): void {}
  disconnect(): void {}
}

const originalResizeObserver = globalThis.ResizeObserver;
globalThis.ResizeObserver = TestResizeObserver as unknown as typeof ResizeObserver;

const { cleanup, render } = await import('@testing-library/svelte');
const { default: Spectrogram } = await import('./spectrogram.svelte');

afterEach(() => cleanup());
afterAll(() => {
  globalThis.ResizeObserver = originalResizeObserver;
});

const css = readFileSync(new URL('./spectrogram.css', import.meta.url), 'utf8');
const frames = Array.from({ length: 10 }, (_, index) => ({
  label: `${index * 20} ms`,
  bins: [0.1, 0.5, 0.9],
}));

describe('Spectrogram design defaults', () => {
  test('the chart column cannot be stretched past its container by a wide child', () => {
    expect(css).toMatch(/\.cinder-spectrogram \{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
    expect(css).toMatch(/\.cinder-spectrogram \{[^}]*min-inline-size: 0/);
  });

  test('time labels thin out so the labels do not print edge to edge', () => {
    const { container } = render(Spectrogram, { label: 'Spectrogram', frames });
    const shown = [...container.querySelectorAll('.cinder-spectrogram__tick-label')].filter(
      (node) => (node.textContent ?? '').endsWith(' ms'),
    );
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.length).toBeLessThan(frames.length);
  });

  test('a visible frame table scrolls inside its own region', () => {
    const { container } = render(Spectrogram, {
      label: 'Spectrogram',
      frames,
      dataTableVisibility: 'visible',
    });
    expect(container.querySelector('.cinder-table-scroll table')).not.toBeNull();
  });

  test('a hidden frame table leaves no scroll region in the tab order', () => {
    const { container } = render(Spectrogram, { label: 'Spectrogram', frames });
    expect(container.querySelector('table.cinder-sr-only')).not.toBeNull();
    expect(container.querySelector('[tabindex="0"]')).toBeNull();
  });
});
