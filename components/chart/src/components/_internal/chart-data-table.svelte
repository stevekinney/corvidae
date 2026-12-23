<script lang="ts">
  import TableBody from '@lostgradient/table/components/table-body/table-body.svelte';
  import TableCell from '@lostgradient/table/components/table-cell/table-cell.svelte';
  import TableHeaderCell from '@lostgradient/table/components/table-header-cell/table-header-cell.svelte';
  import TableHeader from '@lostgradient/table/components/table-header/table-header.svelte';
  import TableRow from '@lostgradient/table/components/table-row/table-row.svelte';
  import TableRoot from '@lostgradient/table/components/table/table.svelte';
  import './chart-data-table.css';

  type ChartDataTableRow = { id: string; header: string; cells: string[] };

  let {
    caption,
    headers,
    rows,
    visibilityClass,
    describedBy,
    figureColumns = 'last',
  }: {
    caption: string;
    headers: string[];
    rows: ChartDataTableRow[];
    visibilityClass?: string | undefined;
    describedBy?: string | undefined;
    /**
     * Which columns hold figures and so read end-aligned: only the last (`'last'`, the default),
     * or every column after the row header (`'all'`, for a grid of values such as a matrix).
     */
    figureColumns?: 'last' | 'all';
  } = $props();

  // A visually hidden table has nothing to scroll to, so its scroll box must not be a
  // zero-size keyboard tab stop. A visible one keeps its focusable scroll region.
  const visuallyHidden = $derived(visibilityClass !== undefined);
  // The last column is the measured value, so it reads right-aligned next to its figures.
  const lastColumn = $derived(headers.length - 1);
  // Column `index` counts the row-header column as 0, so a figure column is index 1 or later.
  const columnAlign = (index: number): 'left' | 'right' =>
    index === lastColumn || (figureColumns === 'all' && index > 0) ? 'right' : 'left';
</script>

{#snippet dataTable()}
  <TableRoot
    {caption}
    aria-describedby={describedBy}
    scrollable={!visuallyHidden}
    scrollContainerProps={{ class: 'cinder-chart-data-table' }}
  >
    <TableHeader>
      <TableRow>
        {#each headers as header, index (index)}
          <TableHeaderCell label={header} align={columnAlign(index)}>{header}</TableHeaderCell>
        {/each}
      </TableRow>
    </TableHeader>
    <TableBody>
      {#each rows as row (row.id)}
        <TableRow>
          <TableCell as="th">{row.header}</TableCell>
          {#each row.cells as cell, index (index)}
            <TableCell align={columnAlign(index + 1)}>{cell}</TableCell>
          {/each}
        </TableRow>
      {/each}
    </TableBody>
  </TableRoot>
{/snippet}

<!-- A visually hidden table sits inside its own clipping wrapper. The sr-only class on the table
     itself does not clip it: a table is a `display: table` box that never shrinks below its
     content, so it widened the whole page (493px in a 375px viewport). The wrapper's overflow clip
     contains it, and a hidden table takes no scroll box: that box is a focusable, named region,
     an empty tab stop for a table no one sees. -->
{#if visuallyHidden}
  <div class={visibilityClass}>
    {@render dataTable()}
  </div>
{:else}
  {@render dataTable()}
{/if}
