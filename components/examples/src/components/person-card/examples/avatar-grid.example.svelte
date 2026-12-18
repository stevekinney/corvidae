<script lang="ts" module>
  export const title = 'Team grid';
  export const description =
    'A centred display Section over an auto-fit grid of eight stacked avatar cards, each with a name and a role.';
</script>

<script lang="ts">
  import { PersonCard, Section } from '@lostgradient/cinder';

  const people = [
    { id: 'ada', name: 'Ada Quill', role: 'Founder' },
    { id: 'grace', name: 'Grace Holloway', role: 'Engineering' },
    { id: 'linus', name: 'Linus Marsh', role: 'Engineering' },
    { id: 'margaret', name: 'Margaret Voss', role: 'Design' },
    { id: 'alan', name: 'Alan Pierce', role: 'Product' },
    { id: 'katherine', name: 'Katherine Oyelaran', role: 'Support' },
    { id: 'dennis', name: 'Dennis Aldous', role: 'Operations' },
    { id: 'barbara', name: 'Barbara Lindqvist', role: 'Finance' },
  ];
</script>

<Section
  size="display"
  align="center"
  eyebrow="Team"
  title="The people behind it"
  description="A small group that cares a great deal about the details."
>
  <ul
    style="display: grid; grid-template-columns: repeat(auto-fit, minmax(max(10rem, 22%), 1fr)); gap: var(--cinder-space-10) var(--cinder-space-6); margin: 0; padding: 0; list-style: none;"
  >
    {#each people as person (person.id)}
      <li>
        <PersonCard name={person.name} role={person.role} headingLevel={3} />
      </li>
    {/each}
  </ul>
</Section>
