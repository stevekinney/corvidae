<script lang="ts">
  /**
   * COR-2907: a long `fit` DataTable in the shape of the Temporal UI's run History event log: a
   * monospace row header, a kind badge, an outcome badge that truncates, a truncating summary and
   * a monospace time, in a condensed table. `table-stack-performance.playwright.ts` appends one
   * cell to it and reads the style recalculation from a Chromium trace. The same log follows with a
   * custom `stackBelow` (its rules come in a `<style>` of their own), and a long Table of controls,
   * which takes the control layout.
   */
  import {
    Badge,
    DataTable,
    type DataTableColumn,
    type DataTableRow,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeaderCell,
    TableRow,
  } from '@lostgradient/cinder';

  const ROW_COUNT = 150;
  const outcomes = ['ActivityTaskScheduled', 'ActivityTaskCompleted', 'WorkflowTaskStarted'];
  const events = Array.from({ length: ROW_COUNT }, (_, index) => ({
    id: String(index + 1),
    event: `#${index + 1}`,
    family: index % 3 === 0 ? 'Activity' : 'Workflow',
    type: outcomes[index % outcomes.length]!,
    time: (1_700_000_000 + index * 1.234).toFixed(3),
    summary: `orders-queue attempt ${(index % 4) + 1}, started by the scheduler for order ${index + 1000}`,
  }));
  const rows: DataTableRow[] = events;
  const columns: DataTableColumn[] = [
    { key: 'event', label: 'Event', rowHeader: true, monospace: true },
    { key: 'family', label: 'Kind' },
    { key: 'type', label: 'Type', truncate: true },
    { key: 'summary', label: 'Summary', truncate: true },
    { key: 'time', label: 'Time', monospace: true, align: 'end' },
  ];
</script>

<main data-testid="long-table">
  <section data-testid="history">
    <DataTable caption={`${ROW_COUNT} events`} {columns} {rows} density="condensed" fit>
      {#snippet cell(context)}
        {#if context.column.key === 'family' || context.column.key === 'type'}
          <Badge size="sm" variant="neutral">{String(context.value)}</Badge>
        {:else}
          <span>{String(context.value)}</span>
        {/if}
      {/snippet}
    </DataTable>
  </section>

  <section data-testid="history-custom-length">
    <DataTable
      caption={`${ROW_COUNT} events, stacked below 30rem`}
      {columns}
      {rows}
      density="condensed"
      fit
      stackBelow="30rem"
    />
  </section>

  <section data-testid="controls">
    <Table caption={`${ROW_COUNT} toggles`}>
      <TableHeader>
        <TableRow>
          <TableHeaderCell label="Event">Event</TableHeaderCell>
          <TableHeaderCell label="Kind">Kind</TableHeaderCell>
          <TableHeaderCell label="On">On</TableHeaderCell>
        </TableRow>
      </TableHeader>
      <TableBody>
        {#each events as row (row.id)}
          <TableRow>
            <TableCell>{row.event}</TableCell>
            <TableCell>{row.family}</TableCell>
            <TableCell controls="fit"
              ><input type="checkbox" aria-label={`Enable ${row.event}`} /></TableCell
            >
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </section>
</main>
