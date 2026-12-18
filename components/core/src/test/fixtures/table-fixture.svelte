<script lang="ts" module>
  import type {
    TableSort,
    TableDensity,
    TableScrollContainerProps,
    TableVerticalAlign,
  } from '@lostgradient/table/components/table/table.types.ts';
  import type { TableCellProps } from '@lostgradient/table/components/table-cell/table-cell.types.ts';
  import type { TableHeaderCellProps } from '@lostgradient/table/components/table-header-cell/table-header-cell.types.ts';
  /** Test-only fixture composing a sortable table. */
  export type TableFixtureProps = {
    sort?: TableSort;
    caption?: string;
    stickyHeader?: boolean;
    density?: TableDensity;
    verticalAlign?: TableVerticalAlign;
    selectable?: boolean;
    scrollable?: boolean;
    frameless?: boolean;
    scrollContainerProps?: TableScrollContainerProps;
    stackBelow?: string | false;
    fit?: boolean;
    includeHeaderSelectionState?: boolean;
    includeHeaderSelectionHandler?: boolean;
    renderSecondHeaderRow?: boolean;
    /** Set of selected row IDs when selection is enabled. */
    selectedIds?: Set<string>;
    /** Called when the user toggles a row; receives the new set. */
    onSelectedIds?: (next: Set<string>) => void;
    columns: Array<
      { key: string; label: string; sortable?: boolean } & Pick<
        TableHeaderCellProps,
        'hideBelow' | 'showOnly'
      >
    >;
    rows: Array<{
      id: string;
      cells: string[];
      selectionDisabled?: boolean;
      current?: boolean;
      /** Attach the row to the one before it; it takes no selection props. */
      attached?: boolean;
    }>;
    /** Optional extra native attributes forwarded to every TableCell (for passthrough tests). */
    cellProps?: Omit<TableCellProps, 'children'>;
    /** Optional extra native attributes forwarded to TableBody (for passthrough tests). */
    bodyProps?: { 'data-testid'?: string };
    /** Optional extra native attributes forwarded to TableHeader (for passthrough tests). */
    headerProps?: { 'data-testid'?: string };
  };
</script>

<script lang="ts">
  import Table from '@lostgradient/table/components/table/table.svelte';
  import TableBody from '@lostgradient/table/components/table-body/table-body.svelte';
  import TableCell from '@lostgradient/table/components/table-cell/table-cell.svelte';
  import TableHeader from '@lostgradient/table/components/table-header/table-header.svelte';
  import TableHeaderCell from '@lostgradient/table/components/table-header-cell/table-header-cell.svelte';
  import TableRow from '@lostgradient/table/components/table-row/table-row.svelte';

  let {
    sort = $bindable(),
    caption,
    stickyHeader = false,
    density,
    verticalAlign,
    selectable = false,
    scrollable = true,
    frameless = false,
    scrollContainerProps,
    stackBelow,
    fit = false,
    includeHeaderSelectionState = true,
    includeHeaderSelectionHandler = true,
    renderSecondHeaderRow = false,
    selectedIds = new Set<string>(),
    onSelectedIds,
    columns,
    rows,
    cellProps,
    bodyProps,
    headerProps,
  }: TableFixtureProps = $props();

  const selectableRows = $derived(rows.filter((r) => !r.selectionDisabled && !r.attached));
  const allSelected = $derived(
    selectableRows.length > 0 && selectableRows.every((r) => selectedIds.has(r.id)),
  );
  const someSelected = $derived(selectableRows.some((r) => selectedIds.has(r.id)));

  function onSelectAll(next: boolean): void {
    if (next) {
      onSelectedIds?.(new Set(selectableRows.map((r) => r.id)));
    } else {
      onSelectedIds?.(new Set());
    }
  }

  function onRowSelectedChange(id: string, next: boolean): void {
    const updated = new Set(selectedIds);
    if (next) {
      updated.add(id);
    } else {
      updated.delete(id);
    }
    onSelectedIds?.(updated);
  }
</script>

<Table
  bind:sort
  {...caption !== undefined ? { caption } : {}}
  {...density !== undefined ? { density } : {}}
  {...verticalAlign !== undefined ? { verticalAlign } : {}}
  {stickyHeader}
  {selectable}
  {scrollable}
  {frameless}
  {fit}
  sortable={columns.some((column) => column.sortable === true)}
  {...scrollContainerProps !== undefined ? { scrollContainerProps } : {}}
  {...stackBelow !== undefined ? { stackBelow } : {}}
>
  <TableHeader
    {...headerProps}
    {...includeHeaderSelectionState ? { allSelected, someSelected } : {}}
    {...includeHeaderSelectionHandler ? { onSelectAll: onSelectAll } : {}}
  >
    <TableRow>
      {#each columns as { key, ...header } (key)}
        <TableHeaderCell {...header} {...header.sortable ? { column: key } : {}}>
          {header.label}
        </TableHeaderCell>
      {/each}
    </TableRow>
    {#if renderSecondHeaderRow}
      <TableRow>
        {#each columns as column (column.key)}
          <TableHeaderCell label={column.label}>{column.label}</TableHeaderCell>
        {/each}
      </TableRow>
    {/if}
  </TableHeader>
  <TableBody {...bodyProps}>
    {#each rows as row (row.id)}
      {#if row.attached}
        <TableRow attached>
          {#each row.cells as cell, index (index)}
            <TableCell {...cellProps}>{cell}</TableCell>
          {/each}
        </TableRow>
      {:else if row.selectionDisabled}
        <TableRow selectionDisabled={true}>
          {#each row.cells as cell, index (index)}
            <TableCell {...cellProps}>{cell}</TableCell>
          {/each}
        </TableRow>
      {:else}
        <TableRow
          current={row.current ?? false}
          selected={selectedIds.has(row.id)}
          onSelectedChange={(next) => onRowSelectedChange(row.id, next)}
          selectionLabel={`Select ${row.cells[0]}`}
        >
          {#each row.cells as cell, index (index)}
            <TableCell {...cellProps}>{cell}</TableCell>
          {/each}
        </TableRow>
      {/if}
    {/each}
  </TableBody>
</Table>
