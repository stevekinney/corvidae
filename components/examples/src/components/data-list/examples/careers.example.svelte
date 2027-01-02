<script lang="ts" module>
  export const title = 'Careers by department';
  export const description =
    'Compose a filterable careers list from a section, segmented control and grouped data list.';
</script>

<script lang="ts">
  import {
    DataList,
    EmptyState,
    Section,
    Segment,
    SegmentedControl,
    StackedListItem,
  } from '@lostgradient/cinder';
  const uid = $props.id();
  let department = $state('all');
  const jobs = [
    {
      id: 'staff-engineer',
      title: 'Staff engineer, compiler',
      department: 'Engineering',
      location: 'Remote, Europe',
      employment: 'Full time',
      href: '#staff-engineer',
      description: 'Own the part of the build that turns your source into something fast.',
    },
    {
      id: 'frontend-engineer',
      title: 'Frontend engineer',
      department: 'Engineering',
      location: 'Remote, Worldwide',
      employment: 'Contract',
      href: '#frontend-engineer',
      description: 'Build the components other teams build their products from.',
    },
    {
      id: 'product-designer',
      title: 'Product designer',
      department: 'Design',
      location: 'London',
      employment: 'Full time',
      href: '#product-designer',
      description: 'Shape the interface, from the first sketch to the last pixel.',
    },
    {
      id: 'design-researcher',
      title: 'Design researcher',
      department: 'Design',
      location: 'London',
      employment: 'Part time',
      href: '#design-researcher',
      description: 'Find out what people are really trying to do.',
    },
    {
      id: 'support-engineer',
      title: 'Support engineer',
      department: 'Support',
      location: 'Remote, Americas',
      employment: 'Full time',
      href: '#support-engineer',
      description: 'Help people through the hard parts.',
    },
    {
      id: 'support-lead',
      title: 'Support lead',
      department: 'Support',
      location: 'Remote, Europe',
      employment: 'Full time',
      href: '#support-lead',
      description: 'Lead the support team.',
    },
    {
      id: 'general',
      title: 'Open application',
      department: 'Other',
      location: 'Anywhere',
      employment: 'Flexible',
      href: 'https://example.com/careers',
      description: 'Tell us what you would build.',
    },
  ];
  const visible = $derived(
    department === 'all' ? jobs : jobs.filter((job) => job.department === department),
  );
</script>

<Section
  size="display"
  align="start"
  eyebrow="Careers"
  title="Open positions"
  description="Join a small team that cares about the details."
>
  <SegmentedControl
    id="{uid}-department"
    selectionMode="single"
    bind:value={department}
    label="Department"
  >
    <Segment value="all">All</Segment>
    <Segment value="Engineering">Engineering</Segment>
    <Segment value="Design">Design</Segment>
    <Segment value="Support">Support</Segment>
    <Segment value="Operations">Operations</Segment>
  </SegmentedControl>
  <DataList
    items={visible}
    key={(job) => job.id}
    groupBy={(job) => ({ key: job.department, label: job.department })}
  >
    {#snippet children(job)}
      <StackedListItem href={job.href}>
        {#snippet title()}{job.title}{/snippet}
        {#snippet description()}{job.description}{/snippet}
        {#snippet meta()}{job.location} {job.employment}{/snippet}
      </StackedListItem>
    {/snippet}
    {#snippet empty()}<EmptyState
        title="No open positions"
        description="There are no open positions in this department right now."
      />{/snippet}
  </DataList>
</Section>
