<script lang="ts" module>
  export const title = 'Locked section';
  export const description =
    'Replaces a protected region with a placeholder that says what is blocked, names the missing scope once on its own line, and gives the person somewhere to go.';
</script>

<script lang="ts">
  import { AccessGate, Button } from '@lostgradient/cinder';
</script>

<AccessGate
  granted={false}
  variant="section"
  title="Your sign-in can’t open Storage settings"
  reason="Ask an administrator for access, or check which scopes your sign-in has."
  requirement="storage:admin"
>
  {#snippet actions()}
    <Button variant="secondary" label="See your scopes" />
  {/snippet}
</AccessGate>
