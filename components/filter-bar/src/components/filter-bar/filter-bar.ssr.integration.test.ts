/// <reference lib="dom" />
/**
 * COR-2772: FilterBar's server HTML is the wide form, which `filter-bar.css` wraps until the client
 * has measured the row, so it never overflows at any width. The server never carries
 * `data-cinder-measured`: only the client's layout effect sets it. Rendered with the real Svelte
 * server runtime, then parsed (happy-dom) only to query the markup. The paint itself is proven in
 * components/filter-bar/browser/tests/filter-bar-first-paint.playwright.ts.
 */
import { describe, expect, test } from 'bun:test';

import {
  prepareSvelteServerSource,
  renderSvelteOnServer,
  setupHappyDom,
} from '@lostgradient/testing';

setupHappyDom();

const source = new URL('./filter-bar.svelte', import.meta.url).pathname;
const segments = [
  { value: 'all', label: 'All', count: 19 },
  { value: 'running', label: 'Running', count: 3 },
];

// Server rendering spawns Bun processes, so it runs once at module scope, off bun's per-test clock.
await prepareSvelteServerSource(source);
const [barHtml, forcedHtml, plainHtml] = await Promise.all([
  renderSvelteOnServer(source, {
    segments,
    segmentsLabel: 'Show',
    searchQuery: 'needle',
    facets: [
      { type: 'toggle', key: 'missed', label: 'Missed runs', count: 1 },
      {
        type: 'select',
        key: 'kind',
        label: 'Kind',
        options: [{ value: 'chat', label: 'Chat' }],
      },
    ],
  }),
  renderSvelteOnServer(source, { layout: 'narrow', segments, segmentsLabel: 'Show' }),
  renderSvelteOnServer(source, {}),
]);

function bar(html: string): Element {
  const root = document.createElement('div');
  root.innerHTML = html;
  const found = root.querySelector('.cinder-filter-bar');
  if (found === null) throw new Error('The server drew no bar');
  return found;
}

describe('FilterBar server HTML', () => {
  test('never carries data-cinder-measured, for an auto bar, a forced layout or a bar with nothing to fold', () => {
    for (const html of [barHtml, forcedHtml, plainHtml]) {
      expect(bar(html).hasAttribute('data-cinder-measured')).toBe(false);
    }
  });

  test('draws the wide form, whatever the width: the segments, the controls and the search field', () => {
    const root = bar(barHtml);
    expect(root.getAttribute('data-cinder-layout')).toBe('wide');
    expect(root.querySelector('.cinder-segmented-control-label')?.textContent).toBe('Show');
    expect(root.querySelectorAll('[role="radio"]')).toHaveLength(2);
    expect(root.querySelector('.cinder-filter-bar__toggle')).not.toBeNull();
    expect(root.querySelector('input[type="search"], .cinder-search-field input')).not.toBeNull();
  });
});
