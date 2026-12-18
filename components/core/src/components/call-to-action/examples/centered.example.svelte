<script lang="ts" module>
  export const title = 'Centred';
  export const description = 'A headline, a line of copy and two calls to action, centred.';
</script>

<script lang="ts">
  import { Button, CallToAction, Link } from '@lostgradient/cinder';
</script>

<CallToAction
  title="Ready to ship on Friday?"
  description="Start a project in a minute. Every release ships behind a switch, so a bad one is one click from gone."
>
  {#snippet actions()}
    <Button variant="primary" size="lg">Start a project</Button>
    <Link href="#sales">Talk to sales</Link>
  {/snippet}
  No credit card required.
</CallToAction>
