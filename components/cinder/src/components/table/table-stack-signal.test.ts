/// <reference lib="dom" />
/**
 * COR-2908: `data-cinder-stack-title` marks the cell that is a card's title if its table stacks, in
 * the server HTML of every `fit` Table (CSS needs it before script runs, and a server cannot know
 * the width). Whether the table stacks is the table's `data-cinder-stack-card`, which script writes
 * from the table's own container. A cell is a stacked card title exactly when both hold.
 */
import { setupHappyDom } from '@lostgradient/testing';
import { describe, expect, test } from 'bun:test';
import { flushSync } from 'svelte';

import { setTestViewportWidth } from '@lostgradient/component-tooling/test/viewport.ts';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: ServerFixture } = await import('./table-server.fixture.svelte');

/** The cells of `table` that are acting as a stacked card title, by the documented check. */
function stackedTitles(table: Element): Element[] {
  if (!table.hasAttribute('data-cinder-stack-card')) return [];
  return Array.from(table.querySelectorAll('tbody [data-cinder-stack-title]'));
}

describe('Table stacked-title signal', () => {
  test('a wide fit table keeps its title marks, and says its stacked form is not active', () => {
    setTestViewportWidth(1280);
    const wide = render(ServerFixture, { shape: 'fit' });
    flushSync();
    const table = wide.container.querySelector('table')!;
    expect(table.hasAttribute('data-cinder-stack-card')).toBe(false);
    expect(table.hasAttribute('data-cinder-stacked')).toBe(false);
    expect(
      wide.container.querySelectorAll('tbody [data-cinder-stack-title]').length,
    ).toBeGreaterThan(0);
    expect(stackedTitles(table)).toEqual([]);
    wide.unmount();
  });

  test('a stacked fit table says so, and one cell of each row is its title', () => {
    setTestViewportWidth(375);
    const narrow = render(ServerFixture, { shape: 'fit' });
    flushSync();
    const table = narrow.container.querySelector('table')!;
    expect(table.hasAttribute('data-cinder-stack-card')).toBe(true);
    expect(table.hasAttribute('data-cinder-stacked')).toBe(true);
    const rows = Array.from(table.querySelectorAll('tbody tr'));
    expect(rows.length).toBeGreaterThan(0);
    const titles = stackedTitles(table);
    for (const row of rows) {
      expect(titles.filter((cell) => cell.parentElement === row)).toHaveLength(1);
    }
    narrow.unmount();
  });

  test('the signal follows the width of the page as it changes', () => {
    setTestViewportWidth(1280);
    const view = render(ServerFixture, { shape: 'fit' });
    flushSync();
    const table = view.container.querySelector('table')!;
    expect(table.hasAttribute('data-cinder-stack-card')).toBe(false);
    setTestViewportWidth(375);
    flushSync();
    expect(table.hasAttribute('data-cinder-stack-card')).toBe(true);
    view.unmount();
  });
});
