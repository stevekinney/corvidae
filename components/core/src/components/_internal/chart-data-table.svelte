<script lang="ts">
  import TableBody from '../../components/table-body/table-body.svelte';
  import TableCell from '../../components/table-cell/table-cell.svelte';
  import TableHeaderCell from '../../components/table-header-cell/table-header-cell.svelte';
  import TableHeader from '../../components/table-header/table-header.svelte';
  import TableRow from '../../components/table-row/table-row.svelte';
  import TableRoot from '../../components/table/table.svelte';
  import { classNames } from '../../utilities/class-names.ts';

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

  // A visually hidden table has nothing to scroll to, so its scroll box must not be a
  // zero-size keyboard tab stop. A visible one keeps its focusable scroll region.
  const visuallyHidden = $derived(visibilityClass !== undefined);
  // The last column is the measured value, so it reads right-aligned next to its figures.
  const lastColumn = $derived(headers.length - 1);
</script>

<TableRoot
  {caption}
  class={classNames(visibilityClass)}
  aria-describedby={describedBy}
  scrollable={!visuallyHidden}
  scrollContainerProps={{ class: 'cinder-chart-data-table' }}
>
  <TableHeader>
    <TableRow>
      {#each headers as header, index (index)}
        <TableHeaderCell label={header} align={index === lastColumn ? 'right' : 'left'}
          >{header}</TableHeaderCell
        >
      {/each}
    </TableRow>
  </TableHeader>
  <TableBody>
    {#each rows as row (row.id)}
      <TableRow>
        <TableCell as="th">{row.header}</TableCell>
        {#each row.cells as cell, index (index)}
          <TableCell align={index + 1 === lastColumn ? 'right' : 'left'}>{cell}</TableCell>
        {/each}
      </TableRow>
    {/each}
  </TableBody>
</TableRoot>
