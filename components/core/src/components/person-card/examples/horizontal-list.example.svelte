<script lang="ts" module>
  export const title = 'Horizontal list';
  export const description =
    'A single column of horizontal avatar cards with a role and a bio, in a narrow container.';
</script>

<script lang="ts">
  import { PersonCard } from '@lostgradient/cinder';

  const people = [
    {
      id: 'ada',
      name: 'Ada Quill',
      role: 'Founder',
      bio: 'Writes the compiler and, when nobody is looking, the release notes.',
    },
    {
      id: 'grace',
      name: 'Grace Holloway',
      role: 'Head of engineering',
      bio: 'Keeps the build fast and the pager quiet.',
    },
    {
      id: 'linus',
      name: 'Linus Marsh',
      role: 'Design',
      bio: 'Draws the interface, then deletes half of it.',
    },
  ];
</script>

<ul
  style="display: grid; gap: var(--cinder-space-8); max-inline-size: 32rem; margin: 0; padding: 0; list-style: none;"
>
  {#each people as person (person.id)}
    <li>
      <PersonCard
        layout="horizontal"
        name={person.name}
        role={person.role}
        bio={person.bio}
        headingLevel={3}
      />
    </li>
  {/each}
</ul>
