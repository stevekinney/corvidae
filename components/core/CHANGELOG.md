# Cinder changelog

## Unreleased

- `Statistic` accepts `loadingCaption`, which keeps a placeholder line for the caption while `loading`, so a captioned statistic is as tall while it loads, and `loadingValueWidth`, a CSS length for the value's placeholder bar (`3rem` by default, as before).

## 0.33.0

- `SettingRow` accepts `labelAsCaption` for read-only values and controls that supply their own accessible name.
- `Combobox` accepts `capNoteVisible` to hide its built-in result count. ScheduleBuilder uses it to show one count in the time zone picker.
- Breadcrumb keyboard focus rings stay visible, including in forced colors.

## 0.32.3

- Include this changelog in the npm package. The public component exports and styles are unchanged from 0.32.2.
