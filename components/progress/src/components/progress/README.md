# Progress

Visual indicator of task completion as a filled bar or percentage readout. Use `Progress` for work that advances over time (`role="progressbar"`). Use [`Meter`](../../../../meter/src/components/meter/README.md) for a static measurement with known bounds (`role="meter"`).

## Usage

```svelte
<script lang="ts">
  import { Progress } from '@lostgradient/cinder';
</script>

<div style="display: flex; flex-direction: column; gap: 0.75rem;">
  <Progress ariaLabel="Loading" />
  <Progress variant="ring" size="lg" ariaLabel="Loading" />
</div>
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `ariaLabel` | `string` | no | — | Accessible name applied directly to the progressbar element. |
| `ariaLabelledby` | `string` | no | — | Id of a visible element that names the progressbar; wins over `ariaLabel`. |
| `class` | `string` | no | — | Additional class names merged with `.cinder-progress`. |
| `label` | `string` | no | — | Human-readable status, exposed as `aria-valuetext`. NOT the accessible name — supply `ariaLabel` or `ariaLabelledby` for that. |
| `max` | `number` | no | — | Maximum value. Defaults to 100. |
| `size` | `"xs"` \| `"sm"` \| `"md"` \| `"lg"` | no | — | Size token. Default `md`. |
| `value` | `number` | no | — | Current progress value. Omit for indeterminate. |
| `variant` | `"bar"` \| `"ring"` | no | — | Visual variant. Default `bar`. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
