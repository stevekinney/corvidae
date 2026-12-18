/// <reference lib="dom" />
// Pinned columns may take half of the grid's width together. Past that, none pins and every column
// scrolls, so a phone never shows frozen columns that cover every column that scrolls.
import { afterEach, describe, expect, test } from 'bun:test';
import type { Component } from 'svelte';

import { setupHappyDom, stubPrototypeMethod } from '@lostgradient/testing';
import type { DataGridColumnDef, DataGridProps } from './data-grid.types.ts';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: DataGrid } = await import('./data-grid.svelte');

afterEach(() => cleanup());

type LogEntry = { id: string; time: string; level: string; message: string };

const rows: LogEntry[] = [{ id: 'a', time: '2026-01-01', level: 'info', message: 'Started' }];
const LogDataGrid = DataGrid as Component<DataGridProps<LogEntry>>;

const columns: DataGridColumnDef<LogEntry>[] = [
  { key: 'time', header: 'Timestamp', width: 160, pin: 'left' },
  { key: 'level', header: 'Level', width: 100 },
  { key: 'message', header: 'Message', width: 160, pin: 'right' },
];

function measureGrid(width: number): () => void {
  const original = HTMLElement.prototype.getBoundingClientRect;
  return stubPrototypeMethod(
    HTMLElement.prototype,
    'getBoundingClientRect',
    function getBoundingClientRect(this: HTMLElement) {
      if (this.classList.contains('cinder-data-grid')) {
        return {
          width,
          height: 200,
          left: 0,
          right: width,
          top: 0,
          bottom: 200,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        };
      }
      return original.call(this);
    },
  );
}

function pinnedKeys(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>('[role="columnheader"][data-cinder-pin]')].map(
    (cell) => cell.dataset['cinderColumnKey'] ?? '',
  );
}

describe('DataGrid pinned width budget', () => {
  test('pins both columns when they take half of the grid or less', () => {
    const restore = measureGrid(800);
    try {
      const { container } = render(LogDataGrid, {
        rows,
        columns,
        getRowId: (row: LogEntry) => row.id,
        'aria-label': 'Log',
      });
      expect(pinnedKeys(container)).toEqual(['time', 'message']);
    } finally {
      restore();
    }
  });

  test('releases every pin when the pinned columns would cover most of a phone', () => {
    const restore = measureGrid(375);
    try {
      const { container } = render(LogDataGrid, {
        rows,
        columns,
        getRowId: (row: LogEntry) => row.id,
        'aria-label': 'Log',
      });
      expect(pinnedKeys(container)).toEqual([]);
      expect(container.querySelectorAll('[role="columnheader"]')).toHaveLength(3);
    } finally {
      restore();
    }
  });

  test('keeps the pins before the grid has been measured', () => {
    const { container } = render(LogDataGrid, {
      rows,
      columns,
      getRowId: (row: LogEntry) => row.id,
      'aria-label': 'Log',
    });
    expect(pinnedKeys(container)).toEqual(['time', 'message']);
  });
});

describe('DataGrid stylesheet', () => {
  const stylesheet = Bun.file(new URL('./data-grid.css', import.meta.url)).text();

  test('the active cell ring is drawn only while the grid has focus', async () => {
    const css = await stylesheet;
    expect(css).toContain('.cinder-data-grid:not(:focus-within)');
    const rest = css.slice(css.indexOf('.cinder-data-grid:not(:focus-within)'));
    expect(rest.slice(0, rest.indexOf('}'))).toContain('[data-cinder-active]');
  });

  test('the frame is as wide as its columns, never wider than its container', async () => {
    const css = await stylesheet;
    const rule = css.slice(
      css.indexOf('.cinder-data-grid {'),
      css.indexOf('--_cinder-data-grid-fill'),
    );
    expect(rule).toContain('inline-size: fit-content');
    expect(rule).toContain('max-inline-size: 100%');
  });

  test('the sort button shows hover and pressed fills and a ring inside the header cell', async () => {
    const css = await stylesheet;
    expect(css).toContain('.cinder-data-grid__sort-button:hover');
    expect(css).toContain('.cinder-data-grid__sort-button:active');
    const focus = css.slice(css.indexOf('.cinder-data-grid__sort-button:focus-visible {'));
    expect(focus.slice(0, focus.indexOf('}'))).toContain('inset 0 0 0');
  });
});
