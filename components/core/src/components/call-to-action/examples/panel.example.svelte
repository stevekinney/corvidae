<script lang="ts" module>
  export const title = 'Panel';
  export const description =
    'A rounded, bordered card on a faint accent tint, with a soft accent glow behind the copy.';
</script>

<script lang="ts">
  import { Button, CallToAction } from '@lostgradient/cinder';
</script>

<CallToAction
  tone="panel"
  title="Your next release, one click from undone"
  description="Join the teams that deploy on a Friday afternoon and still log off on time."
>
  {#snippet actions()}
    <Button variant="primary" size="lg">Get started</Button>
    <Button variant="secondary" size="lg">Book a demo</Button>
  {/snippet}
  Free for teams of up to five.
</CallToAction>
