# WeekSchedule

One row per day: the day, the window it runs and what happens in it. A day with several windows takes them as `windows`, which stack under the one day label and today fill; a non-empty list replaces the day's own `start`, `end`, `endsNextDay`, `description` and `live`, and `closed` wins over both. `rangeLabel` sets the words between a start and an end.

```svelte
<WeekSchedule
  label="Every happy hour"
  rangeLabel="to"
  days={[
    {
      day: 'Today',
      today: true,
      windows: [
        { start: '3', end: '6 pm', description: '$8 classics', live: true },
        { start: '10 pm', end: '1 am', description: '$5 well drinks', endsNextDay: true },
      ],
    },
  ]}
/>
```

<!-- generated:a11y-record:required -->

`WeekSchedule` displays a recurring week as one row per day: a 56px day column, a time range and a description. Today's row carries a tonal fill and a stronger day name and is announced as the current date. A live window carries an inverted "On now" pill directly after its time range, with no accent colour; where the two do not fit on one line, the pill drops under the range. A time range never breaks across lines, and a window that ends after midnight says "next day" after its end time.

It only displays a schedule. To edit one, use `ScheduleBuilder`.

## Usage

```svelte
<script lang="ts">
  import { WeekSchedule } from '@lostgradient/cinder';
</script>

<WeekSchedule
  label="Happy hour"
  days={[
    { day: 'Mon', start: '2:00 pm', end: '8:00 pm', description: 'Half-price wells' },
    { day: 'Fri', start: '10:00 pm', end: '2:00 am', endsNextDay: true, today: true },
  ]}
/>
```

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Custom class merged with `.cinder-week-schedule`. |
| `closedLabel` | `string` | no | — | Text of a closed day's row. Defaults to "Closed". |
| `label` | `string` | no | — | Accessible name of the list, such as "Weekly schedule". Left unset, the list is unnamed. |
| `liveLabel` | `string` | no | — | Text of the live pill. Defaults to "On now". |
| `rangeLabel` | `string` | no | `"–"` | What stands between a window's start and end, spaced on both sides, such as "to" for "3 to 6 pm". |
| `days` | `(opaque)` | yes | — | The days in reading order, one row each. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->

- `--cinder-week-schedule-today-background`

<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->
<!-- generated:subcomponents:end -->
