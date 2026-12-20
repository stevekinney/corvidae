# RoutingDiagram

<!-- generated:a11y-record:required -->

Follow signal flow across one or more routes. Set `parallel` on a path whose stages share both endpoints. Omit `onNodeSelect` for a read-only view.

## Usage

```svelte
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
```

## Props

<!-- generated:props:start -->
<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->

Before publishing this component, complete the live [component authoring pre-flight](../../../../core/README.md#component-authoring-checklist).
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.
<!-- generated:subcomponents:end -->
