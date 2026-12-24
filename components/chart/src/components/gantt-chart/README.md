# GanttChart

Draws bars on a time axis, one row per stage or resource, to show work that overlaps.

## Usage

```svelte
<script lang="ts">
  import { GanttChart } from '@lostgradient/cinder';

  const rows = [
    {
      id: 'checks',
      label: 'Checks',
      bars: [
        { id: 'lint', label: 'Lint', start: 0, end: 42_000, status: 'succeeded' as const },
        { id: 'test', label: 'Test', start: 12_000, end: 95_000, status: 'running' as const },
      ],
    },
  ];
</script>

<GanttChart label="Pipeline run" {rows} scale="elapsed" />
```

`scale="elapsed"` takes numbers of milliseconds, zero or more, and labels the axis from zero. `scale="time"` takes a `Date` or an ISO 8601 date-time with an offset, such as `2026-03-08T06:00:00Z`, and labels the axis in `timeZone` (default `UTC`). A date-time without an offset is refused, because it would be read in the host's own time zone.

`end` is required. For work still running, pass the current time. A bar that ends before it starts throws an error that names it, and a bar with no length is drawn 2 pixels wide. Bars in one row whose times overlap are drawn on separate lanes; a bar that starts when another ends shares its lane. Each row holds one or more bars.

The axis always spans every bar; it has no limits to set. Every bar takes a tab stop.

## Guidance

### Use When

- Showing which steps of a pipeline or job ran at the same time and for how long.
- Comparing start and end times across several rows.

### Avoid When

- Listing steps in order without a time axis; use RunStepTimeline.
- Planning by day or week with events a reader edits; use EventCalendar.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Custom class applied to the root element. |
| `dataTableCaption` | `string` | no | — | Custom data table caption; falls back to `label`. |
| `dataTableVisibility` | `"screen-reader-only"` \| `"visible"` \| `"hidden"` | no | — | Controls data table visibility. Default `screen-reader-only`. |
| `description` | `string` | no | — | Optional description rendered below the label. |
| `label` | `string` | yes | — | Accessible label for the chart. Required for screen readers. |
| `loading` | `boolean` | no | — | Whether the chart is in a loading state. Default `false`. |
| `rows` | ({ bars: ({ end: `string` \| `number`; id: `string`; label: `string`; start: `string` \| `number`; status: `"pending"` \| `"running"` \| `"succeeded"` \| `"failed"` \| `"skipped"` })[]; id: `string`; label: `string` })[] | yes | — | The rows, in drawing order. |
| `scale` | `"elapsed"` \| `"time"` | yes | — | `elapsed` for milliseconds from zero, `time` for ISO 8601 instants. |
| `timeZone` | `string` | no | — | The IANA time zone of the `time` scale. Default `UTC`. |
| `tooltip` | `boolean` | no | — | Show the default readout for the focused or hovered bar. On by default. |
| `xAxis` | { label?: `string` } | no | — | The title of the time axis. |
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
