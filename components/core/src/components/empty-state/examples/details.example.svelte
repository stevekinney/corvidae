<script lang="ts" module>
  export const title = 'Details under the action';
  export const description =
    "The action stays buttons; supporting content such as the steps of a manual set-up goes in the children, which follow the action at the words' measure.";
</script>

<script lang="ts">
  import { Button, EmptyState } from '@lostgradient/cinder';
</script>

<EmptyState
  title="Connect a model provider"
  description="Agents can't answer until one is connected."
>
  {#snippet action()}
    <Button variant="primary" label="Connect a provider" />
  {/snippet}
  <p>Or set it up by hand:</p>
  <ol>
    <li>Save the key in a file.</li>
    <li>Restart the host.</li>
  </ol>
</EmptyState>
