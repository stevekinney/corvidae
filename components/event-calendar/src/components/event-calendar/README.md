# EventCalendar

<!-- generated:a11y-record:required -->

`EventCalendar` is a month view with events in its day cells. Each day shows its events as chips (a time for timed events, the title, a tone dot), an event that spans several days appears on every day it covers, and a day with more events than `maxEventsPerDay` ends in a `+N more` button that opens a popover listing all of them. In a container narrower than 40rem the grid becomes an agenda: a list of the month's days that have events.

`layout="days"` shows a run of days side by side instead, such as a week or three days. See "Days".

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
- A timed `start` and `end` are ISO date-times. Without a zone suffix they are wall-clock time in `timeZone`; with `Z` or an offset they are absolute instants. Either way the event lands on the day they fall on in that zone.
- A timed `end` at exactly `00:00` is exclusive: the event does not claim that final day.
- An event with an unparsable `start`, or an `end` before its `start`, is skipped without a warning. An unparsable `end` is ignored. An event covers at most 366 days.
- On each day all-day events come first (multi-day before single-day), then timed events by time, then input order.
- `onEventSelect` fires with the original event object. An event with an `href` renders a link: `onEventSelect` fires first, then the link navigates.

## Keyboard

The day grid is a WAI-ARIA grid with one tabbable day. Arrow keys move by a day or a week, Home and End go to the week's edges, and PageUp and PageDown move a month. Crossing a month edge changes the month. Enter or Space on a day calls `onDaySelect` and moves focus into the day's events; Escape returns to the day. The full model is in `event-calendar.a11y.md`.

## Layout

`layout="auto"` renders both the grid and the agenda and lets a container query at 40rem pick one, so server rendering is right at every width. `layout="grid"` and `layout="agenda"` render only that tree at every width.

## Days

`layout="days"` shows `dayCount` days (1 to 14) from `startDate`, with no hour grid. Each day stacks its entries: all-day, then timed, then marked. In a container of 35rem or less the days become a list, and `emptyDaysVisible={false}` leaves out the ones with nothing on them.

```svelte
<EventCalendar
  layout="days"
  bind:startDate
  dayCount={7}
  timeZone="America/Los_Angeles"
  emptyDaysVisible={false}
  events={[
    { id: 'recycling', title: 'Recycling pickup', start: '2026-11-09' },
    {
      id: 'dentist',
      title: 'Dentist',
      kind: 'Appointment',
      start: '2026-11-09T14:00:00',
      end: '2026-11-09T15:00:00',
    },
    { id: 'due', title: 'Submit the application', kind: 'Due', marked: true, start: '2026-11-10' },
  ]}
/>
```

- A timed entry is filled, and shows its start and end. An all-day entry sits on the inset surface under "All day". A `marked` entry is a date to know about, such as a deadline: it has a dashed outline and shows its `kind`.
- An entry's name is its kind, its time and its title. Its `tone` is for the month and agenda, where every entry has the same shape.
- The built-in toolbar moves by `dayCount` days. Pass a `toolbar` snippet to replace it: it gets the visible days as `label`, and `previous`, `next` and `today` to call. Set `toolbarVisible={false}` to leave it out and drive `startDate` yourself.
- `dayLabel` words each day's heading, which also names its region.
- `timeLabel` words a timed entry's time from its start and end instants, for a page with its own time format.
- `--cinder-event-calendar-day-min-block-size` sets how tall the columns are at least, `22.5rem` by default. The list ignores it.
- The number of columns is always `dayCount` above 35rem, so choose fewer days for a tablet.
- `onDaySelect` and `maxEventsPerDay` belong to the month: a day here isn't a control, and shows everything on it.

## Time zone

`timeZone` is an IANA name. Every layout places and times events in it, including across a clock change, and takes today's date from it. A bare date is the same day in every zone. Without `timeZone` the browser's zone is used, and an unknown name falls back to that with a development warning. A server that renders in another zone draws other days, so pass `timeZone` when the page is rendered on a server.

## Props

<!-- generated:props:start -->

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `allDayLabel` | `string` | no | `"All day"` | Label of an all-day entry in the `days` layout. |
| `class` | `string` | no | — | Additional classes for the root node. |
| `dayCount` | `number` | no | `7` | How many days the `days` layout shows, `1` to `14`. |
| `emptyDaysVisible` | `boolean` | no | `true` | Whether days with no entries stay when the `days` layout is a list. Side by side, every day keeps its column. |
| `emptyLabel` | `string` | no | — | Message when there is nothing to list: a month with no events in the agenda, or the `days` layout as a list with its empty days left out. Defaults to `No events this month` or `No events on these days`. |
| `firstDayOfWeek` | `number` | no | `0` | First weekday index, `0` Sunday to `6` Saturday. Defaults to `0`. |
| `headingLevel` | `2` \| `3` \| `4` | no | `2` | Level of the calendar's heading, `2` to `4`; the day headings below it are one level deeper. In the `days` layout without the built-in toolbar, the day headings take this level. |
| `id` | `string` | no | — | Optional root id. |
| `label` | `string` | no | `"Event calendar"` | Accessible name of the whole calendar. Defaults to `Event calendar`. |
| `layout` | `"auto"` \| `"grid"` \| `"agenda"` \| `"days"` | no | `"auto"` | Which layout to render. `auto` renders both and lets a container query at `40rem` choose, so the server HTML is right at every width. `grid` and `agenda` render only that layout at every width. `days` shows `dayCount` days from `startDate` side by side, and as a list in a container of `35rem` or less. |
| `locale` | `string` | no | `"en-US"` | Locale for month, weekday and time formatting. Defaults to `en-US`. |
| `maxEventsPerDay` | `number` | no | `3` | Events a day cell shows before the rest collapse behind a `+N more` button that opens a popover listing every event of that day. An integer of at least `1`. |
| `month` | `string` | no | — | Visible month as `YYYY-MM`. Bindable. Defaults to the month of `today`; an invalid string falls back to the month of `today`. |
| `nextDaysLabel` | `string` | no | `"Next days"` | Accessible name of the next button in the `days` layout. |
| `nextMonthLabel` | `string` | no | `"Next month"` | Accessible name of the next month button. |
| `previousDaysLabel` | `string` | no | `"Previous days"` | Accessible name of the previous button in the `days` layout. |
| `previousMonthLabel` | `string` | no | `"Previous month"` | Accessible name of the previous month button. |
| `startDate` | `string` | no | — | First day of the `days` layout, `YYYY-MM-DD`. Bindable. Defaults to today, or to the first day of today's week when `dayCount` is a whole number of weeks. |
| `timeZone` | `string` | no | — | The IANA time zone events are placed and timed in, such as `America/Los_Angeles`. Defaults to the host's zone, which an unknown name also falls back to. |
| `today` | `string` | no | — | The current day (`YYYY-MM-DD`). Defaults to the date in `timeZone`, refreshed when the page becomes visible and every minute. Tests pass it. |
| `todayLabel` | `string` | no | `"Today"` | Text of the today button. |
| `toolbarVisible` | `boolean` | no | `true` | Whether the `days` layout has a toolbar. |
| `dayLabel` | `(opaque)` | no | — | Heading of one day in the `days` layout, which also names its region. Defaults to a short date, with ", today" after today's. Not expressible in JSON Schema; see the component types for the signature. |
| `events` | `(opaque)` | yes | — | Events to place on the calendar. Not expressible in JSON Schema; see the component types for the signature. |
| `moreLabel` | `(opaque)` | no | — | Text of the overflow button for `count` hidden events. Defaults to `+N more`. Not expressible in JSON Schema; see the component types for the signature. |
| `onDaySelect` | `(opaque)` | no | — | Called with `YYYY-MM-DD` when a day is clicked, or Enter or Space is pressed on it. Not expressible in JSON Schema; see the component types for the signature. |
| `onEventSelect` | `(opaque)` | no | — | Called with the original event object when its chip is activated. Not expressible in JSON Schema; see the component types for the signature. |
| `onMonthChange` | `(opaque)` | no | — | Called with `YYYY-MM` when the visible month changes. Not expressible in JSON Schema; see the component types for the signature. |
| `onStartDateChange` | `(opaque)` | no | — | Called with `YYYY-MM-DD` when the `days` layout moves to another first day. Not expressible in JSON Schema; see the component types for the signature. |
| `timeLabel` | `(opaque)` | no | — | Time of a timed entry in the `days` layout. `start` and `end` are instants, and `end` is left out when the event has none, so format them in the calendar's `timeZone`. Defaults to the locale's own times, such as `2:00 – 3:00 PM`. Not expressible in JSON Schema; see the component types for the signature. |
| `toolbar` | `(opaque)` | no | — | Replaces the toolbar of the `days` layout. Not expressible in JSON Schema; see the component types for the signature. |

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
