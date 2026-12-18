<script lang="ts" module>
  export const title = 'Portraits with bios and links';
  export const description =
    'Three start-aligned portrait cards with a bio and profile links; the last has no photo, so it shows initials.';
</script>

<script lang="ts">
  import Globe from '@lucide/svelte/icons/globe';
  import Link from '@lucide/svelte/icons/link';
  import Mail from '@lucide/svelte/icons/mail';
  import { PersonCard, Section } from '@lostgradient/cinder';

  const portrait = (fill: string, accent: string) =>
    `data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns='http://www.w3.org/2000/svg' width='400' height='500'><rect width='400' height='500' fill='${fill}'/><circle cx='200' cy='190' r='80' fill='${accent}'/><rect x='80' y='300' width='240' height='200' rx='100' fill='${accent}'/></svg>`,
    )}`;

  const people = [
    {
      id: 'ada',
      name: 'Ada Quill',
      role: 'Founder',
      bio: 'Writes the compiler and, when nobody is looking, the release notes.',
      avatarSrc: portrait('#6b76a8', '#b3bbe0'),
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
      avatarSrc: portrait('#8a6f60', '#e0b9a2'),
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
          media="portrait"
          name={person.name}
          role={person.role}
          bio={person.bio}
          {...person.avatarSrc ? { avatarSrc: person.avatarSrc } : {}}
          links={person.links}
        />
      </li>
    {/each}
  </ul>
</Section>
