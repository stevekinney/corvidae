<script lang="ts">
  import TableBody from '@lostgradient/table/components/table-body/table-body.svelte';
  import TableCell from '@lostgradient/table/components/table-cell/table-cell.svelte';
  import TableHeaderCell from '@lostgradient/table/components/table-header-cell/table-header-cell.svelte';
  import TableHeader from '@lostgradient/table/components/table-header/table-header.svelte';
  import TableRow from '@lostgradient/table/components/table-row/table-row.svelte';
  import TableRoot from '@lostgradient/table/components/table/table.svelte';

  type ChartDataTableRow = { id: string; header: string; cells: string[] };

  let {
    caption,
    headers,
    rows,
    visibilityClass,
    describedBy,
  }: {
    caption: string;
    headers: string[];
    rows: ChartDataTableRow[];
    visibilityClass?: string | undefined;
    describedBy?: string | undefined;
  } = $props();
</script>

{#snippet dataTable()}
  <TableRoot {caption} scrollable={visibilityClass === undefined} aria-describedby={describedBy}>
    <TableHeader>
      <TableRow>
        {#each headers as header, index (index)}
          <TableHeaderCell label={header}>{header}</TableHeaderCell>
        {/each}
      </TableRow>
    </TableHeader>
    <TableBody>
      {#each rows as row (row.id)}
        <TableRow>
          <TableCell as="th">{row.header}</TableCell>
          {#each row.cells as cell, index (index)}
            <TableCell>{cell}</TableCell>
          {/each}
        </TableRow>
      {/each}
    </TableBody>
  </TableRoot>
{/snippet}

<!-- A table ignores width and height, so a visually hidden class on the table itself left it full
     size inside Table's scroll box, which drew a scrollbar under the chart. The wrapper hides the
     whole table, and a hidden table takes no scroll box: that box is a focusable, named region,
     an empty tab stop for a table no one sees. -->
{#if visibilityClass}
  <div class={visibilityClass}>{@render dataTable()}</div>
{:else}
  {@render dataTable()}
{/if}
