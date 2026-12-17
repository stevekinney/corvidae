# Cinder changelog

## Unreleased

- `TableRow` accepts `attached` for a row that belongs to the row before it, such as a full-width note about it: no divider falls between the two, hovering either row tints both, and an open or current row's tint covers its attached row. In a selectable table an attached row takes no selection props.
- The icon set exports `ArrowDownWideNarrow` and `ArrowUpDown`, for a control that opens a sort menu and a sort whose direction is not chosen yet.

## 0.33.0

- `SettingRow` accepts `labelAsCaption` for read-only values and controls that supply their own accessible name.
- `Combobox` accepts `capNoteVisible` to hide its built-in result count. ScheduleBuilder uses it to show one count in the time zone picker.
- Breadcrumb keyboard focus rings stay visible, including in forced colors.

## 0.32.3

- Include this changelog in the npm package. The public component exports and styles are unchanged from 0.32.2.
