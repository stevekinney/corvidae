/**
 * Browser fixtures for DataList.
 *
 * `separators` renders a three-row ungrouped list and a three-row group, so the layout tests can
 * measure that a hairline sits between rows and none after the last, and a status longer than the
 * status column, so they can measure that it wraps without touching the title. `focus-moves` holds
 * rows that lose their button and are sorted elsewhere, for the tests of where focus goes.
 */
export default [
  {
    name: 'separators',
    host: './data-list-separators.fixture.svelte',
  },
  // Rows that lose their button and are sorted elsewhere while they hold focus (COR-3457).
  {
    name: 'focus-moves',
    host: './data-list-focus-moves.fixture.svelte',
  },
];
