/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { createRawSnippet } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';
import type { TerminalFrameDimensions } from './terminal-frame.types.ts';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: TerminalFrame } = await import('./terminal-frame.svelte');

afterEach(cleanup);

const children = createRawSnippet(() => ({ render: () => '<div data-testid="pty"></div>' }));

describe('TerminalFrame', () => {
  test('announces its status chip as a live region by default', () => {
    const { container } = render(TerminalFrame, { props: { title: 'Shell', children } });
    const chip = container.querySelector('.cinder-terminal-frame__status')!;
    expect(chip.getAttribute('role')).toBe('status');
    expect(chip.getAttribute('aria-atomic')).toBe('true');
  });

  test('keeps the status text but drops the live region when announceStatus is false', async () => {
    const { container, rerender } = render(TerminalFrame, {
      props: { title: 'Shell', status: 'connected', announceStatus: false, children },
    });
    const chip = container.querySelector('.cinder-terminal-frame__status')!;
    expect(chip.textContent).toBe('connected');
    expect(chip.hasAttribute('role')).toBe(false);
    expect(chip.hasAttribute('aria-atomic')).toBe(false);
    expect(container.querySelector('[role="status"]')).toBeNull();
    await rerender({ announceStatus: true });
    expect(container.querySelector('.cinder-terminal-frame__status')!.getAttribute('role')).toBe(
      'status',
    );
  });

  test('renders chrome, status, consumer terminal content, and reload recovery', async () => {
    let reloads = 0;
    const { container, getByRole } = render(TerminalFrame, {
      props: {
        title: 'Build shell',
        status: 'error',
        error: 'Connection lost',
        onReloadRequest: () => reloads++,
        children,
      },
    });

    expect(container.querySelector('.cinder-terminal-frame__title')?.textContent).toBe(
      'Build shell',
    );
    expect(container.querySelector('.cinder-terminal-frame__status')?.textContent).toBe('error');
    expect(getByRole('status').getAttribute('aria-atomic')).toBe('true');
    expect(container.querySelector('[data-cinder-status="error"]')).not.toBeNull();
    expect(container.querySelector('[data-status]')).toBeNull();
    expect(container.querySelector('[data-testid="pty"]')).not.toBeNull();
    expect(getByRole('region', { name: 'Build shell' })).not.toBeNull();
    expect(getByRole('alert').textContent).toContain('Connection lost');
    await fireEvent.click(getByRole('button', { name: 'Reload' }));
    expect(reloads).toBe(1);
  });

  test('reports deduplicated character-cell dimensions from ResizeObserver', () => {
    const originalResizeObserver = globalThis.ResizeObserver;
    let callback: ResizeObserverCallback | undefined;
    globalThis.ResizeObserver = class {
      constructor(nextCallback: ResizeObserverCallback) {
        callback = nextCallback;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    };

    try {
      const dimensions: Array<{ cols: number; rows: number }> = [];
      render(TerminalFrame, {
        props: {
          title: 'Shell',
          columnWidth: 10,
          rowHeight: 20,
          onDimensionsChange: (value: TerminalFrameDimensions) => {
            dimensions.push(value);
          },
          children,
        },
      });

      const entry = { contentRect: { width: 805, height: 405 } } as ResizeObserverEntry;
      callback?.([entry], {} as ResizeObserver);
      callback?.([entry], {} as ResizeObserver);
      expect(dimensions).toEqual([{ cols: 80, rows: 20 }]);
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });

  test('ignores invalid character-cell dimensions', () => {
    const originalResizeObserver = globalThis.ResizeObserver;
    // The scroll-edge fade owns observers of its own, so the check is that none of them reports
    // dimensions, not that nothing observes.
    const callbacks: ResizeObserverCallback[] = [];
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        callbacks.push(callback);
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    };

    try {
      const dimensions: TerminalFrameDimensions[] = [];
      render(TerminalFrame, {
        props: {
          title: 'Shell',
          columnWidth: 0,
          rowHeight: Number.NaN,
          onDimensionsChange: (value: TerminalFrameDimensions) => dimensions.push(value),
          children,
        },
      });
      const entry = { contentRect: { width: 805, height: 405 } } as ResizeObserverEntry;
      for (const callback of callbacks) callback([entry], {} as ResizeObserver);
      expect(dimensions).toEqual([]);
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });

  test('ignores zero-sized observer entries', () => {
    const originalResizeObserver = globalThis.ResizeObserver;
    let callback: ResizeObserverCallback | undefined;
    globalThis.ResizeObserver = class {
      constructor(nextCallback: ResizeObserverCallback) {
        callback = nextCallback;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    };
    try {
      const dimensions: TerminalFrameDimensions[] = [];
      render(TerminalFrame, {
        props: {
          title: 'Shell',
          onDimensionsChange: (value: TerminalFrameDimensions) => dimensions.push(value),
          children,
        },
      });
      callback?.(
        [{ contentRect: { width: 0, height: 0 } } as ResizeObserverEntry],
        {} as ResizeObserver,
      );
      expect(dimensions).toEqual([]);
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });
});

describe('TerminalFrame stylesheet', () => {
  const stylesheet = Bun.file(new URL('./terminal-frame.css', import.meta.url)).text();

  test('the viewport scrolls a long line instead of cutting it off', async () => {
    const css = await stylesheet;
    const viewport = /\.cinder-terminal-frame__viewport \{[^}]*\}/.exec(css)?.[0] ?? '';
    expect(viewport).toContain('overflow: auto;');
    expect(viewport).not.toContain('overflow: hidden;');
  });

  test('the status carries a dot that follows it, beside the word', async () => {
    const css = await stylesheet;
    expect(css).toContain('.cinder-terminal-frame__status::before');
    for (const status of ['connected', 'connecting', 'error']) {
      expect(css).toContain(`.cinder-terminal-frame[data-cinder-status='${status}']`);
    }
  });
});

describe('TerminalFrame scrolling viewport', () => {
  test('makes the viewport a labelled, focusable region only while its content overflows', async () => {
    const { container } = render(TerminalFrame, { props: { title: 'Deploy log', children } });
    const viewport = container.querySelector<HTMLElement>('.cinder-terminal-frame__viewport')!;
    expect(viewport.hasAttribute('tabindex')).toBe(false);
    expect(viewport.getAttribute('role')).toBeNull();

    Object.defineProperty(viewport, 'scrollWidth', { configurable: true, value: 900 });
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 300 });
    viewport.append(document.createElement('span'));
    await waitUntil(() => viewport.getAttribute('tabindex') === '0');

    expect(viewport.getAttribute('role')).toBe('region');
    expect(viewport.getAttribute('aria-label')).toBe('Deploy log output');
    expect(viewport.getAttribute('data-cinder-edge-fade')).toBe('inline');
  });

  test('draws the focus ring on the whole frame, which is not clipped', async () => {
    const stylesheet = await Bun.file(new URL('./terminal-frame.css', import.meta.url)).text();
    expect(stylesheet).toContain(
      '.cinder-terminal-frame:has(> .cinder-terminal-frame__viewport:focus-visible)',
    );
  });
});
