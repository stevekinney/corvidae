<script lang="ts" module>
  export const title = 'Centred';
  export const description =
    'An announcement, a display title, a description and two calls to action over soft accent glows.';
</script>

<script lang="ts">
  import { BadgeGroup, Button, Hero, Link } from '@lostgradient/cinder';
</script>

<Hero
  headingLevel={2}
  tone="glow"
  title="Deploys you can take back"
  description="Every release ships behind a switch, so a bad one is one click from gone. No hotfix branch, no late night."
>
  {#snippet announcement()}
    <BadgeGroup badge="New" message="Rollbacks now take under a second" href="#changelog" />
  {/snippet}
  {#snippet actions()}
    <Button variant="primary" size="lg">Start a project</Button>
    <Link href="#guide">Read the guide</Link>
  {/snippet}
</Hero>
