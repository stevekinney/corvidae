# BarChart

Responsive SVG bar chart for grouped or stacked category comparisons.

## Usage

```svelte
<script lang="ts">
  import { BarChart } from '@lostgradient/cinder';

  const data = [
    { week: 'Week 1', open: 34, resolved: 70 },
    { week: 'Week 2', open: 29, resolved: 84 },
    { week: 'Week 3', open: 41, resolved: 78 },
  ];
  const series = [
    { id: 'open', label: 'Open', valueKey: 'open' },
    { id: 'resolved', label: 'Resolved', valueKey: 'resolved' },
  ];
</script>

<BarChart label="Support ticket volume" {data} categoryKey="week" {series} mode="stacked" />
```

A bar is rounded only at its end away from the baseline, and its baseline end is square. A stack reads as one bar: only its outermost visible segment on each side of zero is rounded, so every join between segments is square, and a zero or hidden top segment passes the rounded end to the next one down. A custom `mark` receives each bar's `roundedEnd`.

## Guidance

### Use When

- Comparing discrete category totals or grouped category breakdowns.
- Showing stacked contribution across known categories.

### Avoid When

- Showing a continuous ordered trend — use line-chart instead.
- Showing magnitude under a trend — use area-chart instead.

## Rendering and customization

BarChart uses SVG, with guide margins derived from the rendered category labels, tick labels, rotation, and axis titles. Its default theme inherits `currentColor`, keeps the chart background transparent, and resolves series colors from `--cinder-chart-series-*`; pass `theme` to override only the fields you need.

The focus-aware visual tooltip is on by default; set `tooltip={false}` to draw your own readout, or pass a `Snippet<[ChartTarget]>` for custom content. Pass `mark` to replace each series' bars while retaining the chart's scales, guides, focus targets, and semantic data table. Use `maximumInteractivePoints` to bound keyboard focus targets for large category sets.

Pass `referenceLines` (each `{ axis, value, label, lineStyle }`) to name a value or a category; `x` and `y` name the drawn axes, so on horizontal bars the value axis is `x`. Set `minimum` or `maximum` on the value axis to fix its range: bars are cut at the plot's edge and their table rows stay.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `categoryKey` | `string` | yes | — | Category field name. Runtime validation requires every row to contain a string, number, or Date category. |
| `class` | `string` | no | — | Custom class applied to the root element. |
| `data` | `object`[] | yes | — | JSON-safe data rows. Schema cannot express dynamic categoryKey/valueKey relationships; runtime validation narrows value-key fields to number, null, or undefined. |
| `dataTableCaption` | `string` | no | — | Custom data table caption; falls back to `label`. |
| `dataTableVisibility` | `"screen-reader-only"` \| `"visible"` \| `"hidden"` | no | — | Controls data table visibility. Default `screen-reader-only`. |
| `description` | `string` | no | — | Optional description rendered below the label. |
| `height` | `number` | no | — | Pixel height of the chart viewport. Default `280`. |
| `hiddenSeriesIds` | `string`[] | no | — | IDs of series currently hidden from the chart. Can be two-way bound with `bind:hiddenSeriesIds`. |
| `label` | `string` | yes | — | Accessible label for the chart. Required for screen readers. |
| `legendPosition` | `"top"` \| `"bottom"` \| `"none"` | no | — | Where to render the series legend relative to the chart. Default `top`. |
| `loading` | `boolean` | no | — | Whether the chart is in a loading state. Default `false`. |
| `maximumInteractivePoints` | `number` | no | — | Maximum number of interactive focus targets before keyboard navigation is disabled. Default `500`. |
| `mode` | `"grouped"` \| `"stacked"` | no | — | Grouped or stacked bar layout. Default `grouped`. |
| `orientation` | `"vertical"` \| `"horizontal"` | no | — | Bar orientation. Default `vertical`. |
| `referenceLines` | ({ axis: `"x"` \| `"y"`; label: `string`; lineStyle: `"solid"` \| `"dashed"`; value: `string` \| `number` })[] | no | — | Lines at fixed values or categories. |
| `series` | { color?: `string`; id: `string`; label: `string`; valueKey: `string` }[] | yes | — | Series value keys. Schema cannot prove every valueKey exists on every row; runtime validation enforces it. |
| `theme` | { background?: `string`; foreground?: `string`; grid?: `string`; muted?: `string`; palette?: `string`[] } | no | — | Partial visual theme override. Omitted fields inherit the surrounding application. |
| `tooltip` | `boolean` | no | — | Show the default readout for the focused or hovered bar. On by default, so a keyboard reader who reaches a bar sees its series and value; pass `false` to draw your own. Custom snippet tooltips are available in the TypeScript API. |
| `xAxis` | { label?: `string`; maximum?: `number`; minimum?: `number`; tickCount?: `number`; tickLabelRotation?: `number` } | no | — | Configuration for the x-axis label and tick count. |
| `yAxis` | { label?: `string`; maximum?: `number`; minimum?: `number`; tickCount?: `number` } | no | — | Configuration for the y-axis label and tick count. |
| `empty` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `loadingContent` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `mark` | `(opaque)` | no | — | Per-series renderer override. The chart retains scales, guides, focus, and data-table semantics. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->

None.

<!-- generated:subcomponents:end -->
