<script lang="ts" module>
  export const title = 'Table for a static page';
  export const description =
    'A captioned table with a header row and a column of numbers aligned to the end. None of it needs a script.';
</script>

<script lang="ts">
  import { Table } from '@lostgradient/cinder';
</script>

<Table caption="Package downloads">
  <Table.Header>
    <Table.Row>
      <Table.HeaderCell label="Package">Package</Table.HeaderCell>
      <Table.HeaderCell label="Version">Version</Table.HeaderCell>
      <Table.HeaderCell label="Downloads" align="right">Downloads</Table.HeaderCell>
    </Table.Row>
  </Table.Header>
  <Table.Body>
    <Table.Row>
      <Table.Cell>cinder</Table.Cell>
      <Table.Cell>0.44.0</Table.Cell>
      <Table.Cell align="right">12,480</Table.Cell>
    </Table.Row>
    <Table.Row>
      <Table.Cell>chat</Table.Cell>
      <Table.Cell>0.12.1</Table.Cell>
      <Table.Cell align="right">3,902</Table.Cell>
    </Table.Row>
  </Table.Body>
</Table>
