# RingChart

`RingChart` shows several measures as concentric rings, each filled clockwise from 12 o'clock toward its own maximum, with an optional value and label in the centre. Series run outermost first.

## Usage

```svelte
<script lang="ts">
  import { RingChart } from '@lostgradient/cinder';

  const series = [
    { id: 'subscribed', label: 'Subscribed', value: 82 },
    { id: 'active', label: 'Active', value: 64 },
    { id: 'engaged', label: 'Engaged', value: 41 },
  ];
</script>

<RingChart label="Audience" {series} centerValue="1,000" centerLabel="Active users" />
```

`label` is required and names the chart. Each series uses the chart-level `max` (default `100`) unless it carries its own. A negative, `NaN` or infinite value draws as zero, and a value above its maximum fills the ring while the legend and table report the true value. Use `size`, `thickness` and `gap` to tune the geometry, and keep to five rings or fewer so each stays legible.

## Why a chart and not Progress

`RingChart` is a new chart rather than an extension of `Progress`. `Progress` is a single-value progressbar: one `role="progressbar"`, one accessible value and an indeterminate state. Concentric rings are a multi-series chart that need a per-series legend, a data table and the chart palette. Extending `Progress` would blur its role and break its single-value contract.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `centerLabel` | `string` | no | — | Text in the middle, below `centerValue`. |
| `centerValue` | `string` | no | — | Larger text in the middle. |
| `class` | `string` | no | — | Additional class merged with the component's root class. |
| `dataTableCaption` | `string` | no | — | Custom data table caption; falls back to `label`. |
| `dataTableVisibility` | `"screen-reader-only"` \| `"visible"` \| `"hidden"` | no | — | Controls data table visibility. Default `screen-reader-only`. |
| `description` | `string` | no | — | Optional visible description, read with the summary. |
| `gap` | `"sm"` \| `"md"` \| `"none"` | no | — | Spacing between rings. Default `sm`. |
| `label` | `string` | yes | — | Names the chart, its image and its data table fallback. |
| `legendPosition` | `"none"` \| `"bottom"` \| `"end"` | no | — | Where the legend sits. Default `bottom`. |
| `max` | `number` | no | — | Denominator for any series without its own `max`. Default `100`. |
| `series` | { color?: `string`; id: `string`; label: `string`; max?: `number`; value: `number` }[] | yes | — | The rings, outermost first. |
| `size` | `"sm"` \| `"md"` \| `"lg"` | no | — | Ring graphic diameter. Default `md`. |
| `theme` | { background?: `string`; foreground?: `string`; grid?: `string`; muted?: `string`; palette?: `string`[] } | no | — | Partial visual theme override; only `palette` applies to this chart. |
| `thickness` | `"thin"` \| `"regular"` \| `"thick"` | no | — | Ring stroke width. Default `regular`. |
| `valueFormatter` | `(opaque)` | no | — | Formats values in the legend, summary and data table. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->
