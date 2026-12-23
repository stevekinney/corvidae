# Cinder changelog

## Unreleased

- A `flush` ghost button keeps its word on one line inside a `Banner` and any other container that fits its content. It no longer wraps a word such as "Dismiss" one letter early, or leaves a gap at the end of a wide banner.
- Under reduced motion, animations and transitions last `0s` instead of `0.01ms`. A transition of `0s` sends no `transitionend`, so code that waits for one from a Cinder element must also handle no transition. Fades that follow the scroll position still show.
- A `Button` that is `loading` carries `aria-busy` and no longer `aria-disabled`, so a form's submit button can use `loading` without a reason beside it. It still ignores presses and Enter, keeps focus and looks the same. A test that looks for `aria-disabled` on a loading button should look for `aria-busy`. A loading link still carries `aria-disabled`.

## 0.38.0

- `ThemeSwitch` accepts `aria-invalid` and `aria-describedby`, and takes both from a surrounding `FormField` or `SettingRow` with an `error`, so it can show and announce that a choice wasn't saved. An invalid switch draws the danger edge.
- The edge of the `ThemeSwitch` track, and the edge of its selected thumb, clear 3:1 against what is behind them in light and dark. `--cinder-theme-switch-sky-border` is darker in light, and `--cinder-theme-switch-night-border` is lighter in dark.
- `ThemeSwitch` keeps its own width in a column that stretches its children, such as a narrow `SettingRow`, and on touch screens its track lines up with what is around it instead of sitting 15px in.
- `EventCalendar` accepts `layout="days"`: `dayCount` days from `startDate`, side by side, and a list in a narrow container. Timed, all-day and `marked` entries look different, an event can name its `kind`, and `toolbar`, `toolbarVisible`, `emptyDaysVisible`, `dayLabel` and `timeLabel` fit it to a page. The month and agenda look as before.
- `EventCalendar` accepts `timeZone`, which every layout places and times events in, including across a clock change.
- `ScheduleBuilder` can offer two more repeats, named in `repeatsOptions`: `calendar-interval` counts days or weeks from a start date, and `after-completion` counts them from the last completion. With one option it draws no Repeats field. `timeZoneVisible` hides the zone field. `afterCompletionUnits` and `afterCompletionText` set the units and the words of an after-completion repeat.
- `ScheduleValue` gains `{ calendarInterval, timeZone }` and `{ afterCompletion, timeZone }`. A builder emits them only when it offers those repeats, but code that reads a `ScheduleValue` must narrow it further than "`every`, or else `cron`".
- `describeSchedule` is exported, and returns the sentence a schedule reads back as.
- `CommandPalette` accepts `status`, a loading, info, success, warning or error message beside its rows, with an optional action. `listLabel` names the list, `closeButtonVisible` closes it with an icon button at every width, and `onShiftEnter` handles Shift+Return apart from Return.
- `DatePicker` centres the icon in its calendar button, and its field has the height and label gap of the other fields. Its focus ring wraps the whole field.

## 0.37.0

- Every component compiles without warnings on Svelte 5.61.1 through 5.63.0, so an application that fails its build on compiler warnings can use Svelte 5.62 and later. The `{@const}` tags, `class:` directives and `use:` actions that Svelte 5.62 deprecated are gone from the package, and the usage examples show `{const}` declarations.
- `MarkdownField` moved to `@lostgradient/editor`. Import it from there: Cinder no longer exports it.
- `@lostgradient/cinder/native-select` exports the native select alone, without the listbox and its positioning code.
- Checkbox, radio, rating, ChoiceGrid and select marks draw without `data:` images, so they show under a Content Security Policy that blocks images.

## 0.34.0

- `Slider` adds typed `onValueCommit` and `onValueCancel` callbacks for reversible pointer and keyboard previews, with one settlement per changed gesture.

- `TableRow` accepts `attached` for a row that belongs to the row before it, such as a full-width note about it: no divider falls between the two, hovering either row tints both, and an open or current row's tint covers its attached row. In a selectable table an attached row takes no selection props.
- `Table` and `TableCell` accept `verticalAlign` (`'top'` or `'middle'`, the default). A `top` table puts every body cell's first line at the top of its row, and a cell's own value overrides its table's. `TableVerticalAlign` is exported.
- FilterBar's `FacetOption` accepts `code`, as `SelectOption` does, for an option whose label is an identifier. A select facet draws it in the monospace face in its list and on its control, and a choice facet's popover row and the Filter menu draw its label so too.
- `Statistic` accepts `loadingCaption`, which keeps a placeholder line for the caption while `loading`, so a captioned statistic is as tall while it loads, and `loadingValueWidth`, a CSS length for the value's placeholder bar (`3rem` by default, as before).
- A FilterBar select facet holding a value other than its clearing row reads as set: its `Select` takes `tone="accent"` and the control carries `data-cinder-applied`. A facet at its clearing row renders as before.
- The icon set exports `ArrowDownWideNarrow` and `ArrowUpDown`, for a control that opens a sort menu and a sort whose direction is not chosen yet.

## 0.33.0

- `SettingRow` accepts `labelAsCaption` for read-only values and controls that supply their own accessible name.
- `Combobox` accepts `capNoteVisible` to hide its built-in result count. ScheduleBuilder uses it to show one count in the time zone picker.
- Breadcrumb keyboard focus rings stay visible, including in forced colors.

## 0.32.3

- Include this changelog in the npm package. The public component exports and styles are unchanged from 0.32.2.
