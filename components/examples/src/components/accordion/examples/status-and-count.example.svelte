<script lang="ts" module>
  export const title = 'Status and count badges';
  export const description =
    'Add status and count badges to the trigger with the optional meta snippet.';
</script>

<script lang="ts">
  import { Accordion, Badge } from '@lostgradient/cinder';

  let expandedIds = $state<string[]>([]);
</script>

<Accordion bind:expandedIds>
  <Accordion.Item lazy id="notebook" title="Lobster Tank Notebook">
    {#snippet meta()}
      <Badge variant="info">testing</Badge>
      <Badge>7 firsthand</Badge>
    {/snippet}
    Firsthand observations from the current testing round.
  </Accordion.Item>
</Accordion>
