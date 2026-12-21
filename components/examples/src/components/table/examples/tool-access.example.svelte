<script lang="ts" module>
  export const title = 'Table with controls';
  export const description =
    "A table whose cells hold a checkbox and a select. It never scrolls: below 640px of its own width each row becomes a card with the name and its risk on top (the identifier and description, passed as `detail`, are dropped) and the controls at 44px beneath. CSS chooses the card form by the table's own container, so a server-rendered page is already in it on a phone, with each column's label from its header cell. Asks is disabled while a tool is off.";
</script>

<script lang="ts">
  import { Badge, Checkbox, Select, Table } from '@lostgradient/cinder';

  type Tool = {
    id: string;
    name: string;
    identifier: string;
    description: string;
    risk: string;
    riskVariant: 'neutral' | 'warning' | 'danger';
    on: boolean;
    asks: 'never' | 'changes' | 'always';
  };

  let tools = $state<Tool[]>([
    {
      id: 'lookup',
      name: 'Lookup order',
      identifier: 'lookup-order',
      risk: 'Reads',
      riskVariant: 'neutral',
      description: 'Looks an order up by its number.',
      on: true,
      asks: 'never',
    },
    {
      id: 'refund',
      name: 'Issue refund',
      identifier: 'issue-refund',
      risk: 'Dangerous',
      riskVariant: 'danger',
      description: 'Refunds a payment to the customer.',
      on: true,
      asks: 'always',
    },
    {
      id: 'workflow',
      name: 'Create workflow',
      identifier: 'create-workflow',
      risk: 'Changes things',
      riskVariant: 'warning',
      description: 'Creates a workflow from a description.',
      on: false,
      asks: 'changes',
    },
  ]);

  const options = [
    { value: 'never', label: 'Never' },
    { value: 'changes', label: 'On changes' },
    { value: 'always', label: 'Always' },
  ];
</script>

<Table caption="Tool access">
  <Table.Header>
    <Table.Row>
      <Table.HeaderCell label="On">On</Table.HeaderCell>
      <Table.HeaderCell label="Tool">Tool</Table.HeaderCell>
      <Table.HeaderCell label="Risk">Risk</Table.HeaderCell>
      <Table.HeaderCell label="Default asks">Default asks</Table.HeaderCell>
    </Table.Row>
  </Table.Header>
  <Table.Body>
    {#each tools as tool (tool.id)}
      <Table.Row>
        <Table.Cell controls="fit">
          <Checkbox bind:checked={tool.on} aria-label={`Allow ${tool.name}`} />
        </Table.Cell>
        <Table.Cell as="th">
          <strong>{tool.name}</strong>
          {#snippet detail()}
            <span class="detail">
              <code>{tool.identifier}</code>
              <span class="muted">{tool.description}</span>
            </span>
          {/snippet}
        </Table.Cell>
        <Table.Cell><Badge variant={tool.riskVariant}>{tool.risk}</Badge></Table.Cell>
        <Table.Cell controls>
          <Select
            id={`asks-${tool.id}`}
            label={`${tool.name} asks`}
            labelVisible={false}
            bind:value={tool.asks}
            {options}
            disabled={!tool.on}
          />
        </Table.Cell>
      </Table.Row>
    {/each}
  </Table.Body>
</Table>

<style>
  .muted {
    color: var(--cinder-text-muted);
  }

  /* The detail is block content, so the identifier sits under the name rather than against it. */
  .detail {
    display: block;
  }

  .detail .muted {
    display: block;
    font-size: var(--cinder-text-sm);
  }
</style>
