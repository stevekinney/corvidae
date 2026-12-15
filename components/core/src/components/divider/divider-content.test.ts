/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';
import { createRawSnippet } from 'svelte';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: Divider } = await import('./divider.svelte');

afterEach(() => {
  cleanup();
});

const label = createRawSnippet(() => ({ render: () => '<span>Today</span>' }));
const action = createRawSnippet(() => ({ render: () => '<button type="button">Add</button>' }));

describe('Divider with content', () => {
  test('renders a wrapper that is not a separator', () => {
    const { container, getByText, queryAllByRole } = render(Divider, { children: label });
    const el = container.querySelector('.cinder-divider');
    expect(el?.tagName).toBe('DIV');
    expect(el?.hasAttribute('role')).toBe(false);
    expect(el?.hasAttribute('aria-hidden')).toBe(false);
    expect(queryAllByRole('separator')).toHaveLength(0);
    expect(getByText('Today')).toBeTruthy();
  });

  test('decorative false renders the same wrapper', () => {
    const { container, queryAllByRole } = render(Divider, { children: label, decorative: false });
    expect(container.querySelector('hr')).toBeNull();
    expect(container.querySelector('[role="separator"]')).toBeNull();
    expect(queryAllByRole('separator')).toHaveLength(0);
    expect(container.querySelector('[data-cinder-content]')).not.toBeNull();
  });

  test('center renders a decorative line on each side of the content', () => {
    const { container } = render(Divider, { children: label });
    const parts = [...(container.querySelector('.cinder-divider')?.children ?? [])];
    expect(parts.map((part) => part.className)).toEqual([
      'cinder-divider__line',
      'cinder-divider__content',
      'cinder-divider__line',
    ]);
    expect(parts[0]?.getAttribute('aria-hidden')).toBe('true');
    expect(parts[2]?.getAttribute('aria-hidden')).toBe('true');
    expect(
      container.querySelector('.cinder-divider')?.getAttribute('data-cinder-label-align'),
    ).toBe('center');
  });

  test('start renders the content then one line', () => {
    const { container } = render(Divider, { children: label, labelAlign: 'start' });
    const parts = [...(container.querySelector('.cinder-divider')?.children ?? [])];
    expect(parts.map((part) => part.className)).toEqual([
      'cinder-divider__content',
      'cinder-divider__line',
    ]);
    expect(
      container.querySelector('.cinder-divider')?.getAttribute('data-cinder-label-align'),
    ).toBe('start');
  });

  test('end renders one line then the content', () => {
    const { container } = render(Divider, { children: label, labelAlign: 'end' });
    const parts = [...(container.querySelector('.cinder-divider')?.children ?? [])];
    expect(parts.map((part) => part.className)).toEqual([
      'cinder-divider__line',
      'cinder-divider__content',
    ]);
    expect(
      container.querySelector('.cinder-divider')?.getAttribute('data-cinder-label-align'),
    ).toBe('end');
  });

  test('a button inside stays reachable and focusable', () => {
    const { getByRole } = render(Divider, { children: action });
    const button = getByRole('button', { name: 'Add' });
    expect(button.closest('[aria-hidden="true"]')).toBeNull();
    button.focus();
    expect(document.activeElement).toBe(button);
  });

  test('vertical ignores children and keeps the decorative span', () => {
    const { container } = render(Divider, { orientation: 'vertical', children: label });
    const el = container.querySelector('.cinder-divider');
    expect(el?.tagName).toBe('SPAN');
    expect(el?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.cinder-divider__content')).toBeNull();
    expect(container.querySelector('.cinder-divider__line')).toBeNull();
    expect(container.textContent).toBe('');
  });

  test('non-decorative vertical ignores children and keeps the separator role', () => {
    const { container } = render(Divider, {
      orientation: 'vertical',
      decorative: false,
      children: label,
    });
    const el = container.querySelector('.cinder-divider');
    expect(el?.getAttribute('role')).toBe('separator');
    expect(el?.getAttribute('aria-orientation')).toBe('vertical');
    expect(container.querySelector('.cinder-divider__content')).toBeNull();
  });

  test('without children no content markup is rendered', () => {
    for (const props of [{}, { decorative: false }, { orientation: 'vertical' as const }]) {
      const { container } = render(Divider, props);
      expect(container.querySelector('[data-cinder-content]')).toBeNull();
      expect(container.querySelector('.cinder-divider__line')).toBeNull();
      cleanup();
    }
  });

  test('tone, inset, class and rest attributes land on the wrapper', () => {
    const { container } = render(Divider, {
      children: label,
      tone: 'strong',
      inset: true,
      class: 'custom',
      'data-testid': 'divider',
    });
    const el = container.querySelector('.cinder-divider');
    expect(el?.getAttribute('data-cinder-tone')).toBe('strong');
    expect(el?.hasAttribute('data-cinder-inset')).toBe(true);
    expect(el?.classList.contains('custom')).toBe(true);
    expect(el?.getAttribute('data-testid')).toBe('divider');
  });

  test('callers cannot override the component data attributes', () => {
    const { container } = render(Divider, {
      children: label,
      labelAlign: 'start',
      'data-cinder-label-align': 'end',
      'data-cinder-content': 'no',
      'data-cinder-orientation': 'vertical',
    });
    const el = container.querySelector('.cinder-divider');
    expect(el?.getAttribute('data-cinder-label-align')).toBe('start');
    expect(el?.getAttribute('data-cinder-content')).toBe('');
    expect(el?.getAttribute('data-cinder-orientation')).toBe('horizontal');
  });
});
