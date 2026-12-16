# Cinder changelog

## Unreleased

- `Table` and `TableCell` accept `verticalAlign` (`'top'` or `'middle'`, the default). A `top` table puts every body cell's first line at the top of its row, and a cell's own value overrides its table's. `TableVerticalAlign` is exported.
- The icon set exports `ArrowDownWideNarrow` and `ArrowUpDown`, for a control that opens a sort menu and a sort whose direction is not chosen yet.

## 0.33.0

- `SettingRow` accepts `labelAsCaption` for read-only values and controls that supply their own accessible name.
- `Combobox` accepts `capNoteVisible` to hide its built-in result count. ScheduleBuilder uses it to show one count in the time zone picker.
- Breadcrumb keyboard focus rings stay visible, including in forced colors.

## 0.32.3

- Include this changelog in the npm package. The public component exports and styles are unchanged from 0.32.2.
