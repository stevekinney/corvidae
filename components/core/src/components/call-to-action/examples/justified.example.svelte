<script lang="ts" module>
  export const title = 'Justified on a tint';
  export const description =
    'The copy at the inline start and the actions at the inline end on a faint accent tint; below 40rem of width they stack.';
</script>

<script lang="ts">
  import { Button, CallToAction, Link } from '@lostgradient/cinder';
</script>

<CallToAction
  layout="justified"
  tone="tint"
  title="Try it on your own data"
  description="Import a project in a minute and see every deploy at once."
>
  {#snippet actions()}
    <Button variant="primary" size="lg">Start free</Button>
    <Link href="#pricing">See pricing</Link>
  {/snippet}
</CallToAction>
