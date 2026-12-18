<script lang="ts" module>
  export const title = 'Grouped by department';
  export const description =
    'The same positions with a heading for each department, in the order they first appear; the department headings are h3 and the titles h4.';
</script>

<script lang="ts">
  import { JobListing } from '@lostgradient/cinder';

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
    },
    {
      id: 'general',
      title: 'Open application',
      href: '#general',
      location: 'Anywhere',
      description: 'Nothing here fits? Tell us what you would build.',
    },
  ];
</script>

<JobListing {items} groupBy="department" headingLevel={3} />
