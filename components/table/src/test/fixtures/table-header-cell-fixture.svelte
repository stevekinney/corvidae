<script lang="ts" module>
  import type { TableHeaderCellProps } from '../../components/table-header-cell/table-header-cell.types.ts';

  export type TableHeaderCellFixtureProps = {
    align?: TableHeaderCellProps['align'];
    sortable?: TableHeaderCellProps['sortable'];
    /** Alignment of the body cell under the header, which a header with no `align` takes. */
    cellAlign?: 'left' | 'center' | 'right';
    /** Optional extra native attributes forwarded to the TableHeaderCell (for passthrough tests). */
    headerCellProps?: Partial<Omit<TableHeaderCellProps, 'children'>>;
  };
</script>

<script lang="ts">
  import Table from '../../components/table/table.svelte';
  import TableBody from '../../components/table-body/table-body.svelte';
  import TableCell from '../../components/table-cell/table-cell.svelte';
  import TableHeader from '../../components/table-header/table-header.svelte';
  import TableHeaderCell from '../../components/table-header-cell/table-header-cell.svelte';
  import TableRow from '../../components/table-row/table-row.svelte';

  let {
    align,
    sortable = false,
    cellAlign,
    headerCellProps = {},
  }: TableHeaderCellFixtureProps = $props();
</script>

<Table>
  <TableHeader>
    <TableRow>
      <TableHeaderCell
        label="Commits"
        {...headerCellProps}
        {...align === undefined ? {} : { align }}
        {sortable}
        column="commits"
      >
        Commits
      </TableHeaderCell>
    </TableRow>
  </TableHeader>
  <TableBody>
    <TableRow>
      <TableCell {...cellAlign === undefined ? {} : { align: cellAlign }}>42</TableCell>
    </TableRow>
  </TableBody>
</Table>
