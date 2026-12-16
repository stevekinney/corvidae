<script lang="ts" module>
  export const title = 'Top-aligned rows';
  export const description =
    'Rows whose cells differ in height: a model over its provider, a figure with a note under it and a list of price versions. With verticalAlign="top" every cell starts on the same line, so a reader can follow one line across the row.';
</script>

<script lang="ts">
  import { Table } from '@lostgradient/cinder';

  const models = [
    {
      name: 'claude-sonnet-5-5',
      provider: 'Anthropic',
      failed: '1,204',
      note: 'Partial data',
      versions: ['pv-2026-07', 'pv-2026-09', 'pv-2026-11'],
    },
    {
      name: 'claude-haiku-5-5',
      provider: 'Anthropic',
      failed: '87',
      note: undefined,
      versions: ['pv-2026-11'],
    },
  ];
</script>

<Table caption="Failures by model" verticalAlign="top">
  <Table.Header>
    <Table.Row>
      <Table.HeaderCell label="Model">Model</Table.HeaderCell>
      <Table.HeaderCell label="Failed calls" align="right">Failed calls</Table.HeaderCell>
      <Table.HeaderCell label="Price versions">Price versions</Table.HeaderCell>
    </Table.Row>
  </Table.Header>
  <Table.Body>
    {#each models as model (model.name)}
      <Table.Row>
        <Table.Cell>
          {model.name}
          {#snippet detail()}<div>{model.provider}</div>{/snippet}
        </Table.Cell>
        <Table.Cell align="right">
          {model.failed}
          {#snippet detail()}{#if model.note}<div>{model.note}</div>{/if}{/snippet}
        </Table.Cell>
        <Table.Cell>
          {#each model.versions as version (version)}<div>{version}</div>{/each}
        </Table.Cell>
      </Table.Row>
    {/each}
  </Table.Body>
</Table>
