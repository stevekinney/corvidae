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
    expect(container.querySelector('.cinder-sr-only table')).not.toBeNull();
    expect(container.querySelector('[tabindex="0"]')).toBeNull();
  });

  test('a colour key shows the ramp with its lowest and highest value, and can be turned off', () => {
    const shown = render(Spectrogram, { label: 'Spectrogram', frames });
    const values = [...shown.container.querySelectorAll('.cinder-spectrogram__legend-value')].map(
      (node) => node.textContent,
    );
    expect(values).toHaveLength(2);
    expect(shown.container.querySelector('.cinder-spectrogram__legend-ramp')).not.toBeNull();
    shown.unmount();
    const hidden = render(Spectrogram, { label: 'Spectrogram', frames, legend: false });
    expect(hidden.container.querySelector('.cinder-spectrogram__legend')).toBeNull();
  });

  test('the visible table keeps only the frame columns that fit, and the caption says so', () => {
    const wide = Array.from({ length: 12 }, (_, index) => ({
      label: `${index * 20} ms`,
      bins: [index, index + 1],
    }));
    const { container } = render(Spectrogram, {
      label: 'Spectrogram',
      frames: wide,
      dataTableVisibility: 'visible',
    });
    // The test width is 400px: (400 - 176) / 96 is 2 columns, fewer than the ten a hidden table keeps.
    expect(container.querySelectorAll('thead th')).toHaveLength(1 + 2);
    expect(container.querySelector('caption')?.textContent).toContain('frames');
    // A sighted reader is told too, in text beside the table rather than only in its caption.
    expect(container.querySelector('.cinder-spectrogram__note')?.textContent).toContain(
      'of 12 frames',
    );
  });
});
