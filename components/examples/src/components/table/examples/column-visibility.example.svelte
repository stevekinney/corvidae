<script lang="ts" module>
  export const title = 'Show columns where they fit';
  export const description =
    'The Namespace column uses hideBelow="md" to hide below 56rem of the table container. Attempts appears only in table form and Queue only in stacked rows. The table stacks at its usual breakpoint.';
</script>

<script lang="ts">
  import { Badge, Table } from '@lostgradient/cinder';
</script>

<Table caption="Workflow checks" fit>
  <Table.Header>
    <Table.Row>
      <Table.HeaderCell label="Check" sizing="content">Check</Table.HeaderCell>
      <Table.HeaderCell label="Status" sizing="content">Status</Table.HeaderCell>
      <Table.HeaderCell label="Attempts" sizing="content" showOnly="table">
        Attempts
      </Table.HeaderCell>
      <Table.HeaderCell label="Summary" sizing="fill">Summary</Table.HeaderCell>
      <Table.HeaderCell label="Namespace" sizing="content" hideBelow="md">
        Namespace
      </Table.HeaderCell>
      <Table.HeaderCell label="Queue" showOnly="stacked">Queue</Table.HeaderCell>
    </Table.Row>
  </Table.Header>
  <Table.Body>
    <Table.Row>
      <Table.Cell as="th"><code>check-41</code></Table.Cell>
      <Table.Cell stack="status"><Badge variant="success">Passed</Badge></Table.Cell>
      <Table.Cell>2</Table.Cell>
      <Table.Cell stack="plain">The worker picked up the workflow on its second attempt.</Table.Cell
      >
      <Table.Cell>Fulfillment</Table.Cell>
      <Table.Cell>Order processing</Table.Cell>
    </Table.Row>
  </Table.Body>
</Table>
