<script lang="ts" module>
  export const title = 'Profiles with bios and links';
  export const description = 'Three profiles with initials, a bio and profile links.';
</script>

<script lang="ts">
  import Globe from '@lucide/svelte/icons/globe';
  import Link from '@lucide/svelte/icons/link';
  import Mail from '@lucide/svelte/icons/mail';
  import { PersonCard, Section } from '@lostgradient/cinder';

  const people = [
    {
      id: 'ada',
      name: 'Ada Quill',
      role: 'Founder',
      bio: 'Writes the compiler and, when nobody is looking, the release notes.',
      links: [
        { id: 'website', label: 'Ada Quill website', href: '#website', icon: Globe },
        { id: 'writing', label: 'Ada Quill writing', href: '#writing', icon: Link },
      ],
    },
    {
      id: 'grace',
      name: 'Grace Holloway',
      role: 'Head of engineering',
      bio: 'Keeps the build fast and the pager quiet.',
      links: [{ id: 'mail', label: 'Email Grace Holloway', href: '#mail', icon: Mail }],
    },
    {
      id: 'linus',
      name: 'Linus Marsh',
      role: 'Design',
      bio: 'Draws the interface, then deletes half of it.',
      links: [{ id: 'website', label: 'Linus Marsh website', href: '#website', icon: Globe }],
    },
  ];
</script>

<Section size="display" eyebrow="Team" title="Meet the team">
  <ul
    style="display: grid; grid-template-columns: repeat(auto-fit, minmax(clamp(0px, (44rem - 100%) * 999, 100%), 1fr)); gap: var(--cinder-space-8); margin: 0; padding: 0; list-style: none;"
  >
    {#each people as person (person.id)}
      <li>
        <PersonCard
          layout="horizontal"
          name={person.name}
          role={person.role}
          bio={person.bio}
          links={person.links}
        />
      </li>
    {/each}
  </ul>
</Section>
