<script lang="ts" module>
  export const title = 'Card header with a badge';
  export const description =
    'A badge after the title carries a short status such as a seat count. It sits inside the heading, so a screen reader announces "Seats 10/20 seats" when it reaches the heading.';
</script>

<script lang="ts">
  import { Button, Card, SectionHeading } from '@lostgradient/cinder';

  const members = ['Jordan Lee', 'Taylor Green', 'Riley Park'];
</script>

<Card headerDivider>
  {#snippet header()}
    <SectionHeading
      level={3}
      title="Seats"
      badge="10/20 seats"
      description="People who can edit this workspace."
    >
      {#snippet actions()}
        <Button size="sm" variant="primary" label="Invite" />
        <Button size="sm" variant="secondary" label="Manage" />
      {/snippet}
    </SectionHeading>
  {/snippet}
  <ul style="margin: 0; padding-inline-start: var(--cinder-space-5);">
    {#each members as member (member)}
      <li>{member}</li>
    {/each}
  </ul>
</Card>
