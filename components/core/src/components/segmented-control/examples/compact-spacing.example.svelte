<script lang="ts" module>
  export const title = 'Compact spacing for short tabs';
  export const description =
    '`spacing="compact"` pads each attached option 8px inline instead of 12px, so six short tabs fit one phone row in a toolbar-density navigation control.';
</script>

<script lang="ts">
  import { Segment } from '@lostgradient/cinder';
  import { SegmentedControl } from '@lostgradient/cinder';

  const tabs = ['Now', 'History', 'Failure', 'Messages', 'Payloads', 'Actions'];
</script>

<SegmentedControl
  id="run-sections"
  label="Run sections"
  variant="navigation"
  density="toolbar"
  spacing="compact"
>
  {#each tabs as tab, index (tab)}
    <Segment href={`#${tab.toLowerCase()}`} current={index === 0}>{tab}</Segment>
  {/each}
</SegmentedControl>
