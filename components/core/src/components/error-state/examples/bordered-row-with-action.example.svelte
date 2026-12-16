<script lang="ts" module>
  export const title = 'Bordered row with a way forward';
  export const description =
    "A row for a fault that cannot be retried: a quiet hairline in the tone's border color, the remediation under the description, and a secondary action in place of Try again.";
</script>

<script lang="ts">
  import { Button, ErrorState } from '@lostgradient/cinder';
</script>

<ErrorState
  variant="row"
  bordered
  title="Couldn’t load reviews"
  description="The server answered with an error (503)."
  remediation="Open Health to see which part of the server stopped, then start it."
>
  {#snippet secondaryAction()}
    <Button variant="secondary" href="/health" label="Open Health" />
  {/snippet}
</ErrorState>
