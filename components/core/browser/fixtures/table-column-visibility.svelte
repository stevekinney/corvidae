<script lang="ts">
  import { Badge, Table } from '@lostgradient/cinder';
</script>

<div class="table-width" data-testid="table-column-visibility">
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
        <Table.Cell stack="plain"
          >The worker picked up the workflow on its second attempt.</Table.Cell
        >
        <Table.Cell>Fulfillment</Table.Cell>
        <Table.Cell>Order processing</Table.Cell>
      </Table.Row>
    </Table.Body>
  </Table>
</div>

<style>
  .table-width {
    max-inline-size: 100%;
  }
</style>
