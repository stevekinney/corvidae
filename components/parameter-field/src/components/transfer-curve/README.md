# TransferCurve

Draws a linear mapping and exposes source endpoints, midpoint, units and direction in visible text. Non-finite or out-of-range values produce an unavailable message instead of a misleading curve.

## Usage

```svelte
<script lang="ts">
  import { TransferCurve } from '@lostgradient/cinder';
</script>

<TransferCurve start={1} end={0} minimum={0} maximum={1} />
```

## Behavior

The SVG has an accessible name and a visible text alternative. `startLabel`, `endLabel`, `label`, `unit` and `formatValue` customize presentation. Bounds must be finite and increasing.
