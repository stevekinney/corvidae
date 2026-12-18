import { createRawSnippet } from 'svelte';

import type { ComponentMatrix } from '../component-matrix-axes.ts';

/**
 * The props one cell of a component's grid passes (UX audit B13): its row and column values,
 * its words in the component's `label` or children, each required id or text prop filled, and
 * the state it shows. The grid and the test that mounts every grid both build cells here.
 */

const SIZE_WORDS: Readonly<Record<string, string>> = {
  '2xs': 'Smallest',
  xs: 'Extra small',
  sm: 'Small',
  md: 'Medium',
  lg: 'Large',
  xl: 'Extra large',
  '2xl': 'Largest',
};

/** A prop value as words: sizes spelled out, anything else in sentence case. */
export function valueWords(value: string): string {
  if (Object.hasOwn(SIZE_WORDS, value)) return SIZE_WORDS[value]!;
  const words = value.replaceAll('-', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function escaped(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export type MatrixCell = {
  row: string | null;
  column: string | null;
  state: string | null;
};

/** The words a cell shows: its state, else its row, else its column, else the component. */
export function cellWords(name: string, cell: MatrixCell): string {
  return valueWords(cell.state ?? cell.row ?? cell.column ?? name);
}

export function cellProps(
  matrix: ComponentMatrix,
  name: string,
  prefix: string,
  cell: MatrixCell,
): Record<string, unknown> {
  const words = cellWords(name, cell);
  const props: Record<string, unknown> = {};
  if (matrix.rows !== null && cell.row !== null) props[matrix.rows.prop] = cell.row;
  if (matrix.columns !== null && cell.column !== null) props[matrix.columns.prop] = cell.column;
  for (const slot of matrix.filled) {
    props[slot] =
      slot === 'id'
        ? `${prefix}-${cell.row ?? 'any'}-${cell.column ?? 'any'}-${cell.state ?? 'rest'}`
        : words;
  }
  if (matrix.text === 'label') props['label'] = words;
  if (matrix.named) props['ariaLabel'] = words;
  if (matrix.text === 'children') {
    props['children'] = createRawSnippet(() => ({
      render: () => `<span>${escaped(words)}</span>`,
    }));
  }
  if (cell.state !== null) props[cell.state] = true;
  return props;
}

/** Every cell of the grid, rows first, then one per state at the initial values. */
export function matrixCells(matrix: ComponentMatrix): readonly MatrixCell[] {
  const rows = matrix.rows?.values ?? [null];
  const columns = matrix.columns?.values ?? [null];
  return [
    ...rows.flatMap((row) => columns.map((column) => ({ row, column, state: null }))),
    ...matrix.states.map((state) => ({
      row: matrix.rows?.initial ?? null,
      column: matrix.columns?.initial ?? null,
      state,
    })),
  ];
}
