# RadarChart

`RadarChart` compares one or more series across three or more axes as filled polygons on a straight-edged radar grid. The first axis sits at 12 o'clock and the rest run clockwise.

Use a line chart for ordered domains such as time, and a bar chart when precise magnitudes matter more than the overall shape.

## Usage

```svelte
<script lang="ts">
  import { RadarChart } from '@lostgradient/cinder';

  const axes = [
    { id: 'speed', label: 'Speed' },
    { id: 'reliability', label: 'Reliability' },
    { id: 'comfort', label: 'Comfort' },
    { id: 'safety', label: 'Safety' },
  ];
  const series = [
    {
      id: 'team-a',
      label: 'Team A',
      values: { speed: 72, reliability: 88, comfort: 64, safety: 92 },
    },
  ];
</script>

<RadarChart label="Team A scorecard" {axes} {series} />
```

`label` is required and names the chart. `max` defaults to a nice rounded maximum of the largest visible value and `levels` defaults to four rings. Values above `max` plot on the outer ring while the data table reports the true value; missing values plot at the centre without a marker and read as an em dash in the table. Fewer than three axes shows the empty state. A legend appears when there is more than one series and toggles series through `hiddenSeriesIds`. The tooltip is opt-in.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Custom class applied to the root element. |
| `dataTableCaption` | `string` | no | — | Custom data table caption; falls back to `label`. |
| `dataTableVisibility` | `"screen-reader-only"` \| `"visible"` \| `"hidden"` | no | — | Controls data table visibility. Default `screen-reader-only`. |
| `description` | `string` | no | — | Optional description rendered below the label. |
| `height` | `number` | no | — | Pixel height of the chart viewport. Default `320`. |
| `hiddenSeriesIds` | `string`[] | no | — | IDs of series currently hidden from the chart. Can be two-way bound with `bind:hiddenSeriesIds`. |
| `label` | `string` | yes | — | Accessible label for the chart. Required for screen readers. |
| `legendPosition` | `"top"` \| `"bottom"` \| `"none"` | no | — | Where to render the series legend relative to the chart. Default `bottom`. |
| `levels` | `number` | no | — | Number of concentric grid rings. Default `4`. |
| `loading` | `boolean` | no | — | Whether the chart is in a loading state. Default `false`. |
| `max` | `number` | no | — | Value at the outer ring. Defaults to a nice rounded maximum of the data. |
| `series` | { color?: `string`; id: `string`; label: `string`; values: `object` }[] | yes | — | Polygons to compare across the axes. |
| `theme` | { background?: `string`; foreground?: `string`; grid?: `string`; muted?: `string`; palette?: `string`[] } | no | — | Partial visual theme override. Omitted fields inherit the surrounding application. |
| `tooltip` | `boolean` | no | — | Enable the default visual tooltip. |
| `axes` | `(opaque)` | yes | — | Spokes of the chart. Not expressible in JSON Schema; see the component types for the signature. |
| `empty` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |
| `loadingContent` | `(opaque)` | no | — | A function or snippet prop. Its shape is not captured by the JSON schema; see the component types for the exact signature. |

<!-- generated:props:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->
