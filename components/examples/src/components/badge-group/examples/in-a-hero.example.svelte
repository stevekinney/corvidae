<script lang="ts" module>
  export const title = 'In a hero';
  export const description = 'A BadgeGroup as the announcement above a hero title.';
</script>

<script lang="ts">
  import { BadgeGroup, Button, Hero } from '@lostgradient/cinder';
</script>

<Hero
  headingLevel={2}
  title="Every change, on the record"
  description="See who changed what and when, and export the trail for your auditors."
>
  {#snippet announcement()}
    <BadgeGroup badge="New" message="We just shipped audit logs" href="#audit-logs" />
  {/snippet}
  {#snippet actions()}
    <Button variant="primary">Start a project</Button>
  {/snippet}
</Hero>
