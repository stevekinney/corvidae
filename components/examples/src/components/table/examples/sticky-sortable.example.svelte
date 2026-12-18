<script lang="ts" module>
  export const title = 'Sticky sortable header';
  export const description =
    'Sortable columns with stickyHeader={true}. Scroll the table body to verify the focus ring on the sort button is not clipped by the sticky thead.';
</script>

<script lang="ts">
  import { Table, type TableSort } from '@lostgradient/cinder';
  let sort: TableSort | undefined = $state(undefined);

  const people = [
    { name: 'Ada Lovelace', role: 'Mathematician', commits: 142 },
    { name: 'Grace Hopper', role: 'Computer Scientist', commits: 98 },
    { name: 'Alan Turing', role: 'Cryptanalyst', commits: 76 },
    { name: 'Linus Torvalds', role: 'Engineer', commits: 512 },
    { name: 'Margaret Hamilton', role: 'Software Engineer', commits: 304 },
    { name: 'Dennis Ritchie', role: 'Language Designer', commits: 231 },
    { name: 'Ken Thompson', role: 'Systems Programmer', commits: 189 },
    { name: 'John Backus', role: 'Compiler Pioneer', commits: 67 },
  ];

  const sorted = $derived.by(() => {
    if (!sort) return people;
    return people.toSorted((a, b) => {
      const key = sort!.column as keyof (typeof people)[0];
      const aVal = a[key];
      const bVal = b[key];
      const cmp =
        typeof aVal === 'number' && typeof bVal === 'number'
          ? aVal - bVal
          : String(aVal).localeCompare(String(bVal));
      return sort!.direction === 'ascending' ? cmp : -cmp;
    });
  });
</script>

<!-- The table's own scroll box is the sticky header's scroller, so the block size is bounded there:
     a wrapper outside it would leave this box unbounded, and the header would never stick. -->
<Table
  caption="Contributors"
  stickyHeader
  fit
  sortable
  bind:sort
  scrollContainerProps={{ style: 'max-block-size: 15rem; overflow-y: auto;' }}
>
  <Table.Header>
    <Table.Row>
      <Table.HeaderCell label="Name" column="name" sortable>Name</Table.HeaderCell>
      <Table.HeaderCell label="Role" column="role" sortable>Role</Table.HeaderCell>
      <Table.HeaderCell label="Commits" column="commits" sortable align="right"
        >Commits</Table.HeaderCell
      >
    </Table.Row>
  </Table.Header>
  <Table.Body>
    {#each sorted as person (person.name)}
      <Table.Row>
        <Table.Cell>{person.name}</Table.Cell>
        <Table.Cell>{person.role}</Table.Cell>
        <Table.Cell align="right">{person.commits}</Table.Cell>
      </Table.Row>
    {/each}
  </Table.Body>
</Table>
