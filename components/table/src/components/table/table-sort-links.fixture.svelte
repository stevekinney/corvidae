<!--
  Test-only fixture for COR-3467: a sortable `fit` table that may name a link for each sort.
  Not a public component.
-->
<script lang="ts">
  import TableBody from '../table-body/table-body.svelte';
  import TableCell from '../table-cell/table-cell.svelte';
  import TableHeaderCell from '../table-header-cell/table-header-cell.svelte';
  import TableHeader from '../table-header/table-header.svelte';
  import TableRow from '../table-row/table-row.svelte';
  import Table from './table.svelte';
  import type { TableSort } from './table.types.ts';

  let { links = true, sort: initialSort }: { links?: boolean; sort?: TableSort } = $props();

  const sortLinks = [
    { columnKey: 'name', label: 'Name, A to Z', direction: 'ascending', href: '?sort=name' },
    { columnKey: 'name', label: 'Name, Z to A', direction: 'descending', href: '?sort=-name' },
  ] as const;
</script>

<Table
  caption="Runs"
  fit
  sortable
  {...initialSort === undefined ? {} : { sort: initialSort }}
  {...links ? { sortLinks } : {}}
>
  <TableHeader>
    <TableRow>
      <TableHeaderCell label="Name" column="name" sortable>Name</TableHeaderCell>
      <TableHeaderCell label="State" column="state" sortable>State</TableHeaderCell>
    </TableRow>
  </TableHeader>
  <TableBody>
    <TableRow>
      <TableCell as="th">orders</TableCell>
      <TableCell>Running</TableCell>
    </TableRow>
  </TableBody>
</Table>
