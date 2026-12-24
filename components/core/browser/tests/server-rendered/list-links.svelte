<!--
  LoadMore and a sortable Table for `unhydrated-list-links.playwright.ts` (COR-3467): server HTML
  that is never hydrated. A LoadMore as a link, plain and loading, and a `fit` table whose sorts are
  links.
-->
<script lang="ts">
  import {
    LoadMore,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeaderCell,
    TableRow,
  } from '@lostgradient/cinder';

  const sortLinks = [
    { columnKey: 'name', label: 'Name, A to Z', direction: 'ascending', href: '#sort-name' },
    { columnKey: 'name', label: 'Name, Z to A', direction: 'descending', href: '#sort-name-down' },
  ] as const;
</script>

<div data-testid="link">
  <LoadMore href="#page-2" />
</div>
<div data-testid="plain">
  <LoadMore onLoadMore={() => {}} />
</div>
<div data-testid="loading">
  <LoadMore href="#page-3" loading />
</div>

<div data-testid="table">
  <Table caption="Runs" fit sortable sort={{ column: 'name', direction: 'ascending' }} {sortLinks}>
    <TableHeader>
      <TableRow>
        <TableHeaderCell label="Name" column="name" sortable>Name</TableHeaderCell>
        <TableHeaderCell label="State">State</TableHeaderCell>
      </TableRow>
    </TableHeader>
    <TableBody>
      <TableRow>
        <TableCell as="th">orders</TableCell>
        <TableCell>Running</TableCell>
      </TableRow>
      <TableRow>
        <TableCell as="th">refunds</TableCell>
        <TableCell>Completed</TableCell>
      </TableRow>
    </TableBody>
  </Table>
</div>
