<script lang="ts">
  import { StackedListItem } from '../stacked-list-item/index.ts';
  import { DataList } from './index.ts';

  type Row = { id: string; failed: boolean };

  let rows = $state.raw<Row[]>(['a', 'b', 'c'].map((id) => ({ id, failed: true })));

  const retry = (id: string) =>
    (rows = rows.map((row) => (row.id === id ? { ...row, failed: false } : row)));
  /** The order the next read gives: the rows still failed come first. */
  const sortRows = () =>
    (rows = [...rows.filter((row) => row.failed), ...rows.filter((row) => !row.failed)]);

  // The reads a browser test stands in for: a click on a button of the page would move focus.
  $effect(() => {
    Object.assign(window, {
      sortRows,
      retryAndSort: (id: string) => {
        retry(id);
        sortRows();
      },
      removeRow: (id: string) => (rows = rows.filter((row) => row.id !== id)),
    });
  });
</script>

<!-- Rows whose Retry button goes when pressed, in a list that then sorts them (COR-3457). -->
<DataList items={rows} key={(row) => row.id}>
  {#snippet children(row)}
    <StackedListItem
      data-row={row.id}
      actions={row.failed ? [{ key: 'retry', label: 'Retry', onclick: () => retry(row.id) }] : []}
    >
      {#snippet title()}Task {row.id}{/snippet}
    </StackedListItem>
  {/snippet}
</DataList>
