<script lang="ts">
  import { Button, SectionHeading } from '@lostgradient/cinder';

  const levels = [1, 2, 3, 4] as const;
</script>

{#each levels as level (level)}
  <div id={`section-heading-plain-${level}`}>
    <SectionHeading {level} title="Seats">
      {#snippet actions()}
        <Button size="sm" variant="secondary" label="Manage" />
      {/snippet}
    </SectionHeading>
  </div>
  <div id={`section-heading-badge-${level}`}>
    <SectionHeading {level} title="Seats" badge="10/20 seats">
      {#snippet actions()}
        <Button size="sm" variant="secondary" label="Manage" />
      {/snippet}
    </SectionHeading>
  </div>
{/each}
