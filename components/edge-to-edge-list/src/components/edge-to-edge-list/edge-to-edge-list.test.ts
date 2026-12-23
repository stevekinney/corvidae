/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRawSnippet } from 'svelte';

import { requiredInstance, setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: EdgeToEdgeList } = await import('./edge-to-edge-list.svelte');

afterEach(cleanup);

const content = createRawSnippet(() => ({ render: () => '<span>rows</span>' }));

describe('EdgeToEdgeList', () => {
  test('renders one wrapper with the default page gutter', () => {
    const { container } = render(EdgeToEdgeList, { props: { children: content } });

    const root = requiredInstance(
      container.querySelector('.cinder-edge-to-edge-list'),
      HTMLElement,
    );
    expect(root.textContent).toBe('rows');
    expect(root.style.getPropertyValue('--_cinder-edge-to-edge-list-gutter')).toBe(
      'var(--cinder-pad-page)',
    );
  });

  test('takes the gutter, a custom class and forwarded attributes', () => {
    const { container } = render(EdgeToEdgeList, {
      props: {
        gutter: 'var(--weft-outlet-gutter)',
        class: 'custom',
        'data-testid': 'list',
        children: content,
      },
    });

    const root = requiredInstance(
      container.querySelector('.cinder-edge-to-edge-list'),
      HTMLElement,
    );
    expect(root.classList.contains('custom')).toBe(true);
    expect(root.getAttribute('data-testid')).toBe('list');
    expect(root.style.getPropertyValue('--_cinder-edge-to-edge-list-gutter')).toBe(
      'var(--weft-outlet-gutter)',
    );
  });

  test('runs the row hairlines to the list edge at every width while the text keeps its inset', () => {
    const css = readFileSync(new URL('./edge-to-edge-list.css', import.meta.url), 'utf8');
    const phoneQuery = css.slice(css.indexOf('@media (width < 640px)'), css.indexOf('/* The row'));
    expect(phoneQuery).not.toContain('::after');
    expect(css).toMatch(
      /\.cinder-edge-to-edge-list\s+:is\(\.cinder-data-list, \.cinder-data-list-group__items\)\s*>\s*\.cinder-stacked-list-item::after,\s*\.cinder-edge-to-edge-list\s+\.cinder-data-list-group__header\.cinder-group-label--ruled::after\s*\{\s*inset-inline: 0;/,
    );
  });

  test('pulls out of the page and sets the list inset only below 640px', () => {
    const css = readFileSync(new URL('./edge-to-edge-list.css', import.meta.url), 'utf8');
    const phone = css.slice(css.indexOf('@media (width < 640px)'));
    expect(phone).toContain(
      '--cinder-data-list-inline-inset: var(--_cinder-edge-to-edge-list-gutter)',
    );
    expect(phone).toContain('margin-inline: calc(-1 * var(--_cinder-edge-to-edge-list-gutter))');
    expect(css.slice(0, css.indexOf('@media'))).not.toContain('margin-inline');
  });
});
