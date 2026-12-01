<script lang="ts">
  import {
    Button,
    Skeleton,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeaderCell,
    TableRow,
    type SkeletonProps,
  } from '@lostgradient/cinder';

  const columns = [
    { label: 'Namespace' },
    { label: 'State' },
    { label: 'Runs', align: 'end' },
  ] satisfies NonNullable<SkeletonProps['columns']>;
  const namespaces = [
    ['Orders', 'Registered', '24'],
    ['Billing', 'Registered', '12'],
  ] as const;
  let loaded = $state(false);
  let selected = $state<string[]>([]);

  function setSelected(name: string, checked: boolean): void {
    selected = checked ? [...selected, name] : selected.filter((entry) => entry !== name);
  }
</script>

<main class="flex flex-col gap-4">
  <div>
    <Button label="Show loaded tables" onclick={() => (loaded = true)} disabled={loaded} />
  </div>

  {#each [false, true] as selectable (selectable)}
    <section class="flex flex-col gap-2" data-testid={selectable ? 'selectable' : 'plain'}>
      <h2>{selectable ? 'Selectable namespaces' : 'Namespaces'}</h2>
      {#if loaded}
        <Table fit {selectable} aria-label={selectable ? 'Selectable namespaces' : 'Namespaces'}>
          <TableHeader
            allSelected={selected.length === namespaces.length}
            someSelected={selected.length > 0 && selected.length < namespaces.length}
            onSelectAll={(checked) => (selected = checked ? namespaces.map(([name]) => name) : [])}
          >
            <TableRow>
              {#each columns as column, index (index)}
                <TableHeaderCell
                  label={column.label}
                  align={column.align === 'end' ? 'right' : 'left'}>{column.label}</TableHeaderCell
                >
              {/each}
            </TableRow>
          </TableHeader>
          <TableBody>
            {#each namespaces as [name, ...values] (name)}
              <TableRow
                selected={selected.includes(name)}
                onSelectedChange={(checked) => setSelected(name, checked)}
                selectionLabel={`Select ${name}`}
              >
                {#each [name, ...values] as value, index (index)}
                  <TableCell align={columns[index]?.align === 'end' ? 'right' : 'left'}>
                    {value}
                  </TableCell>
                {/each}
              </TableRow>
            {/each}
          </TableBody>
        </Table>
      {:else}
        <Skeleton
          variant="table"
          {columns}
          rows={namespaces.length}
          {selectable}
          label="Loading namespaces"
        />
      {/if}
    </section>
  {/each}
</main>
