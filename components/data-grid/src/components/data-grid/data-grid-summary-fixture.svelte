<script lang="ts">
  import DataGrid from './data-grid.svelte';
  import type { DataGridColumnDef } from './data-grid.types.ts';

  type Order = { id: string };

  const columns: DataGridColumnDef<Order>[] = [{ key: 'id', header: 'Order' }];
</script>

{#snippet orderCell()}
  <details>
    <summary>More</summary>
    Inside
  </details>
{/snippet}

<DataGrid
  rows={[{ id: 'ord-1' }]}
  columns={[{ ...columns[0]!, cell: orderCell }]}
  getRowId={(row) => row.id}
  aria-label="Orders"
/>
