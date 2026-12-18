<script lang="ts" module>
  export const title = 'Attach a note to its row';
  export const description =
    'A full-width note about a row sits with it: the attached row draws no divider above it, so the divider falls under the pair, and hovering either row tints both.';
</script>

<script lang="ts">
  import { Callout, Table } from '@lostgradient/cinder';
</script>

<Table aria-label="Failed calls by model">
  <Table.Header>
    <Table.Row>
      <Table.HeaderCell label="Model">Model</Table.HeaderCell>
      <Table.HeaderCell label="Failures">Failures</Table.HeaderCell>
    </Table.Row>
  </Table.Header>
  <Table.Body>
    <Table.Row>
      <Table.Cell>claude-sonnet-5-5</Table.Cell>
      <Table.Cell align="right">42</Table.Cell>
    </Table.Row>
    <Table.Row attached>
      <Table.Cell colspan={2}>
        <Callout variant="warning"
          >Partial data: the logs for 14 December are still importing.</Callout
        >
      </Table.Cell>
    </Table.Row>
    <Table.Row>
      <Table.Cell>claude-haiku-5-5</Table.Cell>
      <Table.Cell align="right">7</Table.Cell>
    </Table.Row>
  </Table.Body>
</Table>
