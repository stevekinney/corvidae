# DotPlot

Plots individual observations, paired values and estimates with intervals across categories.

## Usage

```svelte
<script lang="ts">
  import { DotPlot } from '@lostgradient/cinder';

  const series = [
    {
      id: 'latency',
      label: 'Response time (ms)',
      observations: [
        { category: 'Before', value: 120, pairId: 'checkout' },
        { category: 'After', value: 84, pairId: 'checkout' },
        { category: 'Before', value: 96 },
      ],
    },
  ];
</script>

<DotPlot label="Response times" categories={['Before', 'After']} {series} />
```

Categories run along the x-axis and values up the y-axis. Each series takes `observations`, `estimates` or both. Several series in one category sit side by side, and a series with both puts its dots toward the start of its band and its estimate toward the end. Observations with equal values in one category are spread sideways.

Observations of one series that share a `pairId` in two neighboring categories are joined by a line. A pair holds one value per category, and a series holds one estimate per category. An estimate whose `low`, `value` and `high` are not in order, an unknown category or a repeated category throws an error that names it.

`yAxis.minimum` and `yAxis.maximum` fix the value axis: a value beyond a limit is drawn as a triangle at that edge of the plot, pointing outward, which takes focus and reads the real value and which side of the axis it is on. Lines and intervals are cut at the plot's edge, and every value keeps its table row. An interval's cut end has an open chevron in place of its cap, meaning it goes on past the axis; where the value itself is off that side, its triangle stands there instead.

## Guidance

### Use When

- Showing every observation in each category instead of a summary.
- Showing a measurement with its uncertainty, or how paired values moved between conditions.

### Avoid When

- Comparing one total per category; use BarChart.
- Showing a trend over an ordered domain; use LineChart.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `categories` | `string`[] | yes | — | The categories along the x-axis, in drawing order. Each must be unique. |
| `class` | `string` | no | — | Custom class applied to the root element. |
| `dataTableCaption` | `string` | no | — | Custom data table caption; falls back to `label`. |
| `dataTableVisibility` | `"screen-reader-only"` \| `"visible"` \| `"hidden"` | no | — | Controls data table visibility. Default `screen-reader-only`. |
| `description` | `string` | no | — | Optional description rendered below the label. |
| `height` | `number` | no | — | Pixel height of the plot, above its category labels. Default `280`. |
| `hiddenSeriesIds` | `string`[] | no | — | IDs of series currently hidden from the chart. Can be two-way bound with `bind:hiddenSeriesIds`. |
| `label` | `string` | yes | — | Accessible label for the chart. Required for screen readers. |
| `legendPosition` | `"top"` \| `"bottom"` \| `"none"` | no | — | Where to render the series legend relative to the chart. Default `top`. |
| `loading` | `boolean` | no | — | Whether the chart is in a loading state. Default `false`. |
| `maximumInteractivePoints` | `number` | no | — | Maximum number of interactive focus targets before keyboard navigation is disabled. Default `500`. |
| `series` | { color?: `string`; estimates?: { category: `string`; high: `number`; low: `number`; value: `number` }[]; id: `string`; label: `string`; observations?: { category: `string`; pairId?: `string`; value: `number` }[] }[] | yes | — | The series, each with observations, estimates or both. |
| `theme` | { background?: `string`; foreground?: `string`; grid?: `string`; muted?: `string`; palette?: `string`[] } | no | — | Partial visual theme override. Omitted fields inherit the surrounding application. |
| `tooltip` | `boolean` | no | — | Show the default readout for the focused or hovered mark. On by default. |
| `xAxis` | { label?: `string` } | no | — | The title under the categories. |
| `yAxis` | { label?: `string`; maximum?: `number`; minimum?: `number`; tickCount?: `number` } | no | — | Configuration for the value axis: title, tick count and limits. |
| `empty` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `loadingContent` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->
<!-- generated:subcomponents:end -->
