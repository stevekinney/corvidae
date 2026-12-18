<script lang="ts" module>
  export const title = 'Size short columns to their content';
  export const description =
    'A fit table gives a short column (a status word, a badge, an identifier, a count) the width of its content with sizing="content", and the rest of the width to its prose column with sizing="fill", so the prose does not wrap while the short columns sit half empty. A cut cell\'s text and the cell clip with a margin (16px on the text, 10px on the cell), so a control inside keeps its touch reach on every side while the text still ends in an ellipsis at its box.';
</script>

<script lang="ts">
  import { Badge, Table } from '@lostgradient/cinder';
  const checks = [
    {
      check: 'Frontend',
      result: 'Passed',
      found: 'The frontend answered on port 7233 within a second.',
    },
    {
      check: 'Namespace',
      result: 'Not reached',
      found: 'The namespace list call timed out after thirty seconds.',
    },
  ];
</script>

<Table caption="Connection checks" fit>
  <Table.Header>
    <Table.Row>
      <Table.HeaderCell label="Check" sizing="content">Check</Table.HeaderCell>
      <Table.HeaderCell label="Result" sizing="content">Result</Table.HeaderCell>
      <Table.HeaderCell label="What it found" sizing="fill">What it found</Table.HeaderCell>
    </Table.Row>
  </Table.Header>
  <Table.Body>
    {#each checks as check (check.check)}
      <Table.Row>
        <Table.Cell as="th">{check.check}</Table.Cell>
        <Table.Cell
          ><Badge variant={check.result === 'Passed' ? 'success' : 'warning'}>{check.result}</Badge
          ></Table.Cell
        >
        <Table.Cell>{check.found}</Table.Cell>
      </Table.Row>
    {/each}
  </Table.Body>
</Table>
