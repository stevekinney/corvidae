# EventCalendar design and accessibility review

This record documents the design and accessibility review for the month grid with events in its day cells. Automated checks cannot decide that a component is drab or that its interaction model is wrong, so the decisions are recorded here for a human reviewer.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Pending. The design-reviewer verdict has not been recorded yet.
- Nearest neighbours: Calendar, WeekSchedule, DatePicker.
- Why this component exists: Calendar is a date-picker grid and WeekSchedule shows recurring opening hours; neither places dated events inside the days of a month.
- Findings and resolutions: A tone is never colour alone, because each tone has its own dot shape (filled circle, ring, square, triangle, diamond). Today is a filled disc, `aria-current="date"` and the word "today" in the day's name. An event that carries on past a day edge shows a chevron and says so in text. Below 40rem of the component's own width the grid gives way to an agenda list, chosen by a container query so the server HTML is right at every width and nothing measures the page.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: Yes. The grid is a roving-tabindex grid whose cells hold more than one widget, and the overflow list opens a Popover.
- Reviewer: Cinder maintainers
- Review outcome: Pending. The design-reviewer verdict has not been recorded yet.

### Focus management

The month grid follows the WAI-ARIA Authoring Practices Grid Pattern (the Data Grids guidance on navigating inside cells and on interactive cell content). Exactly one day button has `tabindex="0"`: today when it is in the visible month, otherwise the first of the month. A cell holds several widgets (the day button, each event chip and the `+N more` button), so the day button is the cell's one focus stop and the other widgets are reached by entering the cell. Enter or Space on the day is the only keyboard route to a cell's events and its `+N more` button; until then they carry `tabindex="-1"`.

- Enter or Space on a day always calls `onDaySelect`. When the day has events, focus then moves to its first event control, and the cell's chips and `+N more` button switch from `tabindex="-1"` to `tabindex="0"`.
- Inside an entered cell, ArrowLeft and ArrowRight move between the day button and the cell's controls. Tab moves through the cell's controls and then leaves the grid; it is not trapped (a deliberate departure from confining Tab to the cell, to avoid a keyboard trap).
- Escape on an event control returns focus to that day's button and returns the controls to `tabindex="-1"`. Focus leaving the cell does the same.
- Event controls are real buttons or links, so a pointer, touch or screen-reader browse-mode user reaches them without the keyboard model.
- The `+N more` button opens a Popover that holds every event of the day. Focus moves into the panel, Escape or an outside press closes it, and focus returns to the `+N more` button. Changing the month closes it.
- Moving focus across a month edge changes the visible month, calls `onMonthChange` and announces the new month.

In the agenda layout there is no grid: every event is an ordinary tab stop in reading order.

### Keyboard matrix

| Key or gesture | Context | Expected behavior |
| --- | --- | --- |
| ArrowLeft, ArrowRight | Day button | Move focus one day back or forward, changing month at an edge. |
| ArrowUp, ArrowDown | Day button | Move focus one week back or forward, changing month at an edge. |
| Home, End | Day button | Move focus to the first or last day of the week, honouring `firstDayOfWeek`. |
| PageUp, PageDown | Day button | Move focus one month back or forward, keeping the day and clamping to the month's last day. |
| Enter, Space | Day button | Call `onDaySelect`, then move focus to the day's first event control when it has events. |
| ArrowLeft, ArrowRight | Event control | Move between the day button and the cell's event controls. |
| Escape | Event control | Return focus to the day button. |
| Enter, Space | Event button | Call `onEventSelect` with the event. |
| Enter | Event link | Call `onEventSelect` first, then follow the link; the default action is never prevented. |
| Enter, Space | `+N more` button | Open the popover listing every event of that day. |
| Escape | Open popover | Close it and return focus to `+N more`. |
| Tab | Toolbar, grid | Previous month, next month and Today are ordinary tab stops, then the one tabbable day. |

### Assistive-technology announcements

The root is a group named by `label`. The month heading names the grid through `aria-labelledby`. Each weekday column header shows the abbreviation to sight and exposes the full name to assistive technology. Each day button is named by its full date, then ", today" when it is today, then its event count ("no events", "1 event", "3 events"). Each event chip reads its time (timed events), its title, and "(continues from previous day)" or "(continues to next day)" when it spans days. The dot and chevron are decorative; the text carries the meaning. A polite live region announces the month and its event count after the month changes, and stays silent on the first render. In forced colors every chip gains a `ButtonText` border and the dots take `ButtonText`.

The width switch between the grid and the agenda is a container query, and happy-dom does not evaluate container queries. The tests cover the agenda markup by forcing `layout="agenda"`; the real switch is verified only visually, with the narrow-container example.

## Days layout

`layout="days"` has no grid and no keyboard model of its own. Each day is a region named by its heading, and every entry is an ordinary link or button in reading order, so Tab moves through them. An entry is named by its kind, its time and its title, and says when it carries on from or to another day. Today's heading says "today" and carries `aria-current="date"`; a caller's own `dayLabel` should keep the word, because the accent colour alone doesn't say it.

The three looks differ by fill, surface and outline. An all-day entry also says "All day", a timed one shows its time and a marked one its kind, so none depends on colour. Moving to other days announces them and their event count politely, and stays silent on the first render. A caller's own `toolbar` is responsible for the names of its controls. The switch from columns to a list is a container query, and a hidden empty day is `display: none`, so assistive technology and the eye get the same days.

## Forced colors

In the days layout every entry has a `ButtonText` border: thicker on a timed entry, dashed on a marked one. Chips gain a `ButtonText` border, dots are drawn in `ButtonText`, and the focus ring becomes a `ButtonText` outline.
