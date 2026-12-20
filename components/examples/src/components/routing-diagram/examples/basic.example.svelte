<script lang="ts" module>
  export const title = 'Signal chain';
  export const description = 'Select a stage on the path from input to output.';
</script>

<script lang="ts">
  import { RoutingDiagram } from '@lostgradient/cinder';
  let selected = $state('None');
</script>

<RoutingDiagram
  paths={[
    {
      id: 'studio',
      label: 'Studio signal',
      input: 'Input',
      output: 'Output',
      nodes: [
        { id: 'echo', name: 'Echo', marker: 'A' },
        { id: 'room', name: 'Room', marker: 'B' },
      ],
    },
  ]}
  onNodeSelect={(id) => {
    selected = id;
  }}
/>
<p>Selected stage: {selected}</p>
