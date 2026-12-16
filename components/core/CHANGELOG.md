# Cinder changelog

## Unreleased

- FilterBar's `FacetOption` accepts `code`, as `SelectOption` does, for an option whose label is an identifier. A select facet draws it in the monospace face in its list and on its control, and a choice facet's popover row and the Filter menu draw its label so too.

## 0.33.0

- `SettingRow` accepts `labelAsCaption` for read-only values and controls that supply their own accessible name.
- `Combobox` accepts `capNoteVisible` to hide its built-in result count. ScheduleBuilder uses it to show one count in the time zone picker.
- Breadcrumb keyboard focus rings stay visible, including in forced colors.

## 0.32.3

- Include this changelog in the npm package. The public component exports and styles are unchanged from 0.32.2.
