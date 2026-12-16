/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { createRawSnippet } = await import('svelte');
const { default: ChartState } = await import('./chart-state.svelte');

afterEach(() => cleanup());

const css = readFileSync(new URL('./chart-state.css', import.meta.url), 'utf8');

describe('ChartState', () => {
  test('a loading state shows a spinner beside its message', () => {
    const { container, getByText } = render(ChartState, {
      kind: 'loading',
      message: 'Loading chart…',
    });
    expect(getByText('Loading chart…')).toBeTruthy();
    expect(container.querySelector('.cinder-spinner')).not.toBeNull();
    expect(container.querySelector('.cinder-chart-state')?.getAttribute('data-cinder-kind')).toBe(
      'loading',
    );
  });

  test('an empty state shows its message and no spinner', () => {
    const { container, getByText } = render(ChartState, {
      kind: 'empty',
      message: 'No chart data',
    });
    expect(getByText('No chart data')).toBeTruthy();
    expect(container.querySelector('.cinder-spinner')).toBeNull();
  });

  test('consumer content replaces the default message', () => {
    const content = createRawSnippet(() => ({ render: () => '<span>Nothing yet</span>' }));
    const { queryByText, getByText } = render(ChartState, {
      kind: 'empty',
      message: 'No chart data',
      content,
    });
    expect(getByText('Nothing yet')).toBeTruthy();
    expect(queryByText('No chart data')).toBeNull();
  });

  test('the state fills the chart viewport inside a visible frame', () => {
    const rule = css.match(/\.cinder-chart-state \{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('inset: 0');
    expect(rule).toMatch(/border: var\(--cinder-border-width\) dashed/);
    expect(rule).toContain('border-radius: var(--cinder-radius-surface)');
  });
});
