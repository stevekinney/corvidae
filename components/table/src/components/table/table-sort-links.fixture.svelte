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

  let {
    links = true,
    ascendingOnly = false,
    sort: initialSort,
  }: { links?: boolean; ascendingOnly?: boolean; sort?: TableSort } = $props();

  const sortLinks = [
    { columnKey: 'name', label: 'Name, A to Z', direction: 'ascending', href: '?sort=name' },
    { columnKey: 'name', label: 'Name, Z to A', direction: 'descending', href: '?sort=-name' },
  ] as const;
  const listed = $derived(ascendingOnly ? sortLinks.slice(0, 1) : sortLinks);
</script>

<Table
  caption="Runs"
  fit
  sortable
  {...initialSort === undefined ? {} : { sort: initialSort }}
  {...links ? { sortLinks: listed } : {}}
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
