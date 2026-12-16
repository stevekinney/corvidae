<script lang="ts" module>
  export const title = 'Mark the current row';
  export const description = 'The current deployment is identified and visually highlighted.';
</script>

<script lang="ts">
  import { Table } from '@lostgradient/cinder';
</script>

<Table aria-label="Deployments">
  <Table.Header
    ><Table.Row><Table.HeaderCell label="Version">Version</Table.HeaderCell></Table.Row
    ></Table.Header
  >
  <Table.Body>
    <Table.Row current><Table.Cell>2026.11.21</Table.Cell></Table.Row>
    <Table.Row><Table.Cell>2026.11.13</Table.Cell></Table.Row>
  </Table.Body>
</Table>
