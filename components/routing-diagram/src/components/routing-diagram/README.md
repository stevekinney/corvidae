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

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Additional class on the diagram. |
| `emptyText` | `string` | no | — | Visible description of a path without stages. |
| `onNodeSelect` | `(opaque)` | no | — | Called with the stage ID and its path ID on activation. Omit for a read-only diagram. Not expressible in JSON Schema; see the component types for the signature. |
| `paths` | `(opaque)` | yes | — | Routes in display order, each with a unique identifier. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->

Before publishing this component, complete the live [component authoring pre-flight](../../../../core/README.md#component-authoring-checklist).
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.
<!-- generated:subcomponents:end -->
