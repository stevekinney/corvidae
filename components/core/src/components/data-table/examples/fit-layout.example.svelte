<script lang="ts" module>
  export const title = 'Fit a table to its container';
  export const description =
    'Fits the container and uses the table’s stacked layout on narrow screens.';
</script>

<script lang="ts">
  import { DataTable } from '@lostgradient/cinder';
</script>

<DataTable
  fit
  columns={[{ key: 'name', label: 'Name', sortable: true }]}
  rows={[{ id: '1', name: 'North America delivery workflow' }]}
/>
