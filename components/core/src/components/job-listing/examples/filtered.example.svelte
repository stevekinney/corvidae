<script lang="ts" module>
  export const title = 'Filter by department';
  export const description =
    'A segmented control filters the list by department. The state lives in the example, and the list shows its own message when a department has no positions.';
</script>

<script lang="ts">
  import { JobListing, Segment, SegmentedControl } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let controlId = $derived(`${mountIdPrefix ?? uid}-job-department`);

  const items = [
    {
      id: 'staff-engineer',
      title: 'Staff engineer, compiler',
      href: '#staff-engineer',
      department: 'Engineering',
      location: 'Remote, Europe',
      employmentType: 'Full time',
    },
    {
      id: 'product-designer',
      title: 'Product designer',
      href: '#product-designer',
      department: 'Design',
      location: 'London',
      employmentType: 'Full time',
    },
    {
      id: 'frontend-engineer',
      title: 'Frontend engineer',
      href: '#frontend-engineer',
      department: 'Engineering',
      location: 'Remote, Worldwide',
      employmentType: 'Contract',
    },
  ];

  const departments = ['Engineering', 'Design', 'Support'];

  let department = $state('all');

  const visible = $derived(
    department === 'all' ? items : items.filter((item) => item.department === department),
  );
</script>

<div style="display: grid; gap: var(--cinder-space-6); justify-items: start;">
  <!-- Inset to the rows' own padding, so the control's label starts where the titles do. -->
  <div style="padding-inline: var(--cinder-space-4);">
    <SegmentedControl
      id={controlId}
      selectionMode="single"
      bind:value={department}
      label="Department"
    >
      <Segment value="all">All</Segment>
      {#each departments as name (name)}
        <Segment value={name}>{name}</Segment>
      {/each}
    </SegmentedControl>
  </div>
  <div style="inline-size: 100%;">
    <JobListing
      items={visible}
      headingLevel={3}
      emptyMessage="No open positions in {department} right now."
    />
  </div>
</div>
