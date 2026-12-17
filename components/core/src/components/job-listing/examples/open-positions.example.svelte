<script lang="ts" module>
  export const title = 'Open positions';
  export const description =
    'A start-aligned display Section, on the same edge as the list under it, over a list of six positions across three departments, each with a department badge, a description, a location and a kind of employment.';
</script>

<script lang="ts">
  import { JobListing, Section } from '@lostgradient/cinder';

  const items = [
    {
      id: 'staff-engineer',
      title: 'Staff engineer, compiler',
      href: '#staff-engineer',
      department: 'Engineering',
      location: 'Remote, Europe',
      employmentType: 'Full time',
      description: 'Own the part of the build that turns your source into something fast.',
    },
    {
      id: 'product-designer',
      title: 'Product designer',
      href: '#product-designer',
      department: 'Design',
      location: 'London',
      employmentType: 'Full time',
      description: 'Shape the interface, from the first sketch to the last pixel.',
    },
    {
      id: 'support-engineer',
      title: 'Support engineer',
      href: '#support-engineer',
      department: 'Support',
      location: 'Remote, Americas',
      employmentType: 'Full time',
      description: 'Help people through the hard parts and bring what you learn back to the team.',
    },
    {
      id: 'frontend-engineer',
      title: 'Frontend engineer',
      href: '#frontend-engineer',
      department: 'Engineering',
      location: 'Remote, Worldwide',
      employmentType: 'Contract',
      description: 'Build the components other teams build their products from.',
    },
    {
      id: 'design-researcher',
      title: 'Design researcher',
      href: '#design-researcher',
      department: 'Design',
      location: 'London',
      employmentType: 'Part time',
      description: 'Find out what people are really trying to do, and tell us.',
    },
    {
      id: 'support-lead',
      title: 'Support lead',
      href: '#support-lead',
      department: 'Support',
      location: 'Remote, Europe',
      employmentType: 'Full time',
    },
  ];
</script>

<JobListing {items} headingLevel={3}>
  {#snippet header()}
    <Section
      size="display"
      align="start"
      eyebrow="Careers"
      title="Open positions"
      description="Join a small team that cares a great deal about the details."
    />
  {/snippet}
</JobListing>
