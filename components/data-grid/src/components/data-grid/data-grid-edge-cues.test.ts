/// <reference lib="dom" />
import { expect, test } from 'bun:test';
import type { Component } from 'svelte';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import { setupHappyDom } from '@lostgradient/testing';
import type { DataGridColumnDef, DataGridProps } from './data-grid.types.ts';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: DataGrid } = await import('./data-grid.svelte');

type Order = { id: string; customer: string; total: number };

const rows: Order[] = [{ id: 'ord-1', customer: 'Grace Hopper', total: 256 }];
const columns: DataGridColumnDef<Order>[] = [
  { key: 'customer', header: 'Customer', sortable: true },
  { key: 'total', header: 'Total', sortable: true },
  { key: 'id', header: 'Identifier' },
];
const OrderDataGrid = DataGrid as Component<DataGridProps<Order>>;
const css = await Bun.file(new URL('./data-grid.css', import.meta.url)).text();

test('every sortable header carries the sort glyph, and only the sorted one names a direction', () => {
  const { container } = render(OrderDataGrid, {
    rows,
    columns,
    getRowId: (row: Order) => row.id,
    'aria-label': 'Orders',
    sortModel: [{ key: 'customer', direction: 'ascending' }],
  });
  const indicators = [...container.querySelectorAll('.cinder-data-grid__sort-indicator')];
  expect(indicators).toHaveLength(2);
  expect(indicators.every((indicator) => indicator.querySelector('svg') !== null)).toBe(true);
  expect(indicators.map((indicator) => indicator.getAttribute('data-cinder-direction'))).toEqual([
    'ascending',
    null,
  ]);
  expect(container.querySelector('.cinder-data-grid__sort-indicator')?.textContent?.trim()).toBe(
    '',
  );
});

test('a grid that scrolls nowhere is marked as sitting at its end and not scrolled from its start', () => {
  const { container } = render(OrderDataGrid, {
    rows,
    columns,
    getRowId: (row: Order) => row.id,
    'aria-label': 'Orders',
  });
  const grid = container.querySelector('.cinder-data-grid')!;
  expect(grid.hasAttribute('data-cinder-scrolled-start')).toBe(false);
  expect(grid.hasAttribute('data-cinder-scrolled-end')).toBe(true);
});

test('a pinned column draws its soft shadow only toward content scrolled under it', () => {
  const start = declarationsFor(css, ".cinder-data-grid__cell[data-cinder-pin='left']");
  const end = declarationsFor(css, ".cinder-data-grid__cell[data-cinder-pin='right']");
  expect(start.get('--_cinder-data-grid-pin-shadow')).toContain(
    'var(--_cinder-data-grid-pin-soft-start, 0 0 0 0 transparent)',
  );
  expect(end.get('--_cinder-data-grid-pin-shadow')).toContain(
    'var(--_cinder-data-grid-pin-soft-end, 0 0 0 0 transparent)',
  );
  expect(
    declarationsFor(css, '.cinder-data-grid[data-cinder-scrolled-start]').has(
      '--_cinder-data-grid-pin-soft-start',
    ),
  ).toBe(true);
  expect(
    declarationsFor(
      css,
      '.cinder-data-grid[data-cinder-column-overflow]:not([data-cinder-scrolled-end])',
    ).has('--_cinder-data-grid-pin-soft-end'),
  ).toBe(true);
});

test('the editing input out-ranks the Input rule that rounds it and cuts its ring', () => {
  const selector =
    '.cinder-data-grid__cell[data-cinder-editing] .cinder-data-grid__cell-editor-input';
  const rule = declarationsFor(css, selector);
  expect(rule.get('border-radius')).toBe('0');
  expect(rule.get('min-block-size')).toBe('0');
  expect(declarationsFor(css, `${selector}:focus-visible`).get('outline-offset')).toContain('-1 *');
});

test('a grid whose focus sits on a cell does not ring itself as well', () => {
  expect(
    declarationsFor(css, '.cinder-data-grid:focus-visible:not([aria-activedescendant])').has(
      'box-shadow',
    ),
  ).toBe(true);
  expect(declarationsFor(css, '.cinder-data-grid:focus-visible').size).toBe(0);
});

test('the end-edge cue fades the cells in the grid fill, and sits beside a right-pinned column instead of vanishing', () => {
  const cue = declarationsFor(
    css,
    '.cinder-data-grid[data-cinder-column-overflow] :is(.cinder-data-grid__header-row, .cinder-data-grid__row)::after',
  );
  expect(cue.get('background')).toContain('var(--_cinder-data-grid-fill)');
  expect(cue.get('right')).toContain('--_cinder-data-grid-end-pin-width');
  expect(css).not.toContain(":has([data-cinder-pin='right'])");
});

test('a cell scrolled into view stays clear of the end fade and an end-pinned column', () => {
  const grid = declarationsFor(css, '.cinder-data-grid[data-cinder-column-overflow]');
  expect(grid.get('scroll-padding-inline-end')).toContain('--_cinder-data-grid-end-pin-width');
});

test('a pin draws its divider hairline only when the columns overflow', () => {
  const start = declarationsFor(css, ".cinder-data-grid__cell[data-cinder-pin='left']");
  const end = declarationsFor(css, ".cinder-data-grid__cell[data-cinder-pin='right']");
  expect(start.get('--_cinder-data-grid-pin-shadow')).not.toContain('var(--cinder-border)');
  expect(end.get('--_cinder-data-grid-pin-shadow')).not.toContain('var(--cinder-border)');
  expect(css).toMatch(
    /\.cinder-data-grid\[data-cinder-column-overflow\] \{\s*--_cinder-data-grid-pin-edge-start:[^;]+;\s*--_cinder-data-grid-pin-edge-end:/,
  );
});

test('a header label wraps so large text never clips it, and a clipped body cell carries its text as a title', () => {
  expect(css).toMatch(/__header-cell \{[^}]*white-space: normal/);
  expect(css).toMatch(/__header-content \{[^}]*white-space: normal/);
  const { container } = render(OrderDataGrid, {
    rows,
    columns,
    getRowId: (row: Order) => row.id,
    'aria-label': 'Orders',
  });
  const cell = container.querySelector(
    '.cinder-data-grid__cell[data-cinder-column-key="customer"]',
  );
  expect(cell?.getAttribute('title')).toBe('Grace Hopper');
});
