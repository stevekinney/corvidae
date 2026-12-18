<script lang="ts" module>
  export const title = 'Table loading';
  export const description =
    "Placeholder rows use Table's column labels, selection column, and responsive layout.";
</script>

<script lang="ts">
  import { Skeleton } from '@lostgradient/cinder';
</script>

<Skeleton
  variant="table"
  columns={[{ label: 'Namespace' }, { label: 'State' }, { label: 'Runs', align: 'end' }]}
  rows={3}
  selectable
  label="Loading namespaces"
/>
