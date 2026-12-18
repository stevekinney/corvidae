# EventCalendar

<!-- generated:a11y-record:required -->

`EventCalendar` is a month view with events in its day cells. Each day shows its events as chips (a time for timed events, the title, a tone dot), an event that spans several days appears on every day it covers, and a day with more events than `maxEventsPerDay` ends in a `+N more` button that opens a popover listing all of them. In a container narrower than 40rem the grid becomes an agenda: a list of the month's days that have events.

Use `Calendar` to choose a date and `WeekSchedule` for recurring opening hours.

## Usage

```svelte
<script lang="ts">
  import { EventCalendar, type EventCalendarEvent } from '@lostgradient/cinder';

  const events: EventCalendarEvent[] = [
    { id: 'standup', title: 'Standup', start: '2026-06-04T09:30:00' },
    {
      id: 'conference',
      title: 'Conference',
      start: '2026-06-09',
      end: '2026-06-11',
      tone: 'accent',
    },
  ];

  let month = $state('2026-06');
</script>

<EventCalendar bind:month {events} onEventSelect={(event) => console.log(event.id)} />
```

## Events

- An event is all-day when `allDay` is `true` or `start` is a bare `YYYY-MM-DD` date. An all-day `end` is inclusive.
- A timed `start` and `end` are ISO date-times. Without a zone suffix they are local time; with `Z` or an offset they are absolute instants. Either way the event lands on the local day they fall on.
- A timed `end` at exactly `00:00` is exclusive: the event does not claim that final day.
- An event with an unparsable `start`, or an `end` before its `start`, is skipped without a warning. An unparsable `end` is ignored. An event covers at most 366 days.
- On each day all-day events come first (multi-day before single-day), then timed events by time, then input order.
- `onEventSelect` fires with the original event object. An event with an `href` renders a link: `onEventSelect` fires first, then the link navigates.

## Keyboard

The day grid is a WAI-ARIA grid with one tabbable day. Arrow keys move by a day or a week, Home and End go to the week's edges, and PageUp and PageDown move a month. Crossing a month edge changes the month. Enter or Space on a day calls `onDaySelect` and moves focus into the day's events; Escape returns to the day. The full model is in `event-calendar.a11y.md`.

## Layout

`layout="auto"` renders both the grid and the agenda and lets a container query at 40rem pick one, so server rendering is right at every width. `layout="grid"` and `layout="agenda"` render only that tree at every width.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `class` | `string` | no | — | Additional classes for the root node. |
| `emptyLabel` | `string` | no | `"No events this month"` | Message of the agenda layout when the month has no events. |
| `firstDayOfWeek` | `number` | no | `0` | First weekday index, `0` Sunday to `6` Saturday. Defaults to `0`. |
| `headingLevel` | `2` \| `3` \| `4` | no | `2` | Level of the month heading, `2` to `4`; the day headings below it are one level deeper. |
| `id` | `string` | no | — | Optional root id. |
| `label` | `string` | no | `"Event calendar"` | Accessible name of the whole calendar. Defaults to `Event calendar`. |
| `layout` | `"auto"` \| `"grid"` \| `"agenda"` | no | `"auto"` | Which layout to render. `auto` renders both and lets a container query at `40rem` choose, so the server HTML is right at every width. `grid` and `agenda` render only that layout at every width. |
| `locale` | `string` | no | `"en-US"` | Locale for month, weekday and time formatting. Defaults to `en-US`. |
| `maxEventsPerDay` | `number` | no | `3` | Events a day cell shows before the rest collapse behind a `+N more` button that opens a popover listing every event of that day. An integer of at least `1`. |
| `month` | `string` | no | — | Visible month as `YYYY-MM`. Bindable. Defaults to the month of `today`; an invalid string falls back to the month of `today`. |
| `nextMonthLabel` | `string` | no | `"Next month"` | Accessible name of the next month button. |
| `previousMonthLabel` | `string` | no | `"Previous month"` | Accessible name of the previous month button. |
| `today` | `string` | no | — | The current local day (`YYYY-MM-DD`). Defaults to the host's local date, refreshed when the page becomes visible and every minute. Tests pass it. |
| `todayLabel` | `string` | no | `"Today"` | Text of the today button. |
| `events` | `(opaque)` | yes | — | Events to place on the calendar. Not expressible in JSON Schema; see the component types for the signature. |
| `moreLabel` | `(opaque)` | no | — | Text of the overflow button for `count` hidden events. Defaults to `+N more`. Not expressible in JSON Schema; see the component types for the signature. |
| `onDaySelect` | `(opaque)` | no | — | Called with `YYYY-MM-DD` when a day is clicked, or Enter or Space is pressed on it. Not expressible in JSON Schema; see the component types for the signature. |
| `onEventSelect` | `(opaque)` | no | — | Called with the original event object when its chip is activated. Not expressible in JSON Schema; see the component types for the signature. |
| `onMonthChange` | `(opaque)` | no | — | Called with `YYYY-MM` when the visible month changes. Not expressible in JSON Schema; see the component types for the signature. |

<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->

This component does not declare any local CSS variables.
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->
<!-- generated:subcomponents:end -->
