<script lang="ts" module>
  export const title = 'Projects with links';
  export const description =
    'Three projects, each with a linked title and links to its repository, package and writing.';
</script>

<script lang="ts">
  import { FeatureList } from '@lostgradient/cinder';

  const items = [
    {
      id: 'cinder',
      title: 'Cinder',
      titleHref: '#cinder',
      description: 'A Svelte component library with its own design tokens.',
      links: [
        { label: 'GitHub', href: '#cinder-github' },
        { label: 'npm', href: '#cinder-npm' },
        { label: 'Writing', href: '#cinder-writing' },
      ],
    },
    {
      id: 'weft',
      title: 'Weft',
      titleHref: '#weft',
      description: 'Durable workflows that survive a restart.',
      links: [
        { label: 'GitHub', href: '#weft-github' },
        { label: 'npm', href: '#weft-npm' },
      ],
    },
    {
      id: 'armorer',
      title: 'Armorer',
      titleHref: '#armorer',
      description: 'Typed tools for agents, with their schemas in one place.',
      links: [
        { label: 'GitHub', href: '#armorer-github' },
        { label: 'Writing', href: '#armorer-writing' },
      ],
    },
  ];
</script>

<FeatureList {items} headingLevel={2} />
