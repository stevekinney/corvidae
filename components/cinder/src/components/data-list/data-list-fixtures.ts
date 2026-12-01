/**
 * Browser fixtures for DataList.
 *
 * `separators` renders a three-row ungrouped list and a three-row group, so the layout tests can
 * measure that a hairline sits between rows and none after the last, and a status longer than the
 * status column, so they can measure that it wraps without touching the title.
 */
export default [
  {
    name: 'separators',
    host: './data-list-separators.fixture.svelte',
  },
];
