<script lang="ts" module>
  export const title = 'Parallel stages';
  export const description = 'Place both stages between the same endpoints.';
</script>

<script lang="ts">
  import { RoutingDiagram } from '@lostgradient/cinder';
  let selected = $state('None');
</script>

<RoutingDiagram
  paths={[
    {
      id: 'studio',
      parallel: true,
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
