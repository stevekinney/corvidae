# Cinder Native Form Affordance Policy

Native features are preferred when they fit the component contract and can be tokenized without losing required states.

- `field-sizing`: progressive enhancement only. Textarea may use `@supports (field-sizing: content)`; rows plus resize remain the fallback.
- `accent-color`: keep it for native controls that retain native painting. Checkbox, RadioGroup, and Toggle currently keep custom paint because their checked, indeterminate, card, and track states require Cinder-specific shape and contrast control.
- Dialog forms: consumers may place `<form method="dialog">` inside Modal for simple accept/cancel flows. Modal and ConfirmDialog keep controlled callback semantics.
- Native validation pseudo-classes: low-priority fallback only. Explicit Cinder error state and `aria-invalid="true"` always win over `:invalid` or `:user-invalid`.
- Composite fields (Combobox, MultiSelect, TagInput, PinInput, PhoneInput): the server HTML submits what was entered, with one set of markup for the unhydrated and mounted page. A control carries its `name` before mount only where the script replaces it, and reads what was entered before hydration writes over it (`_internal/unhydrated-element.ts`).
- Simple fields: the control a person uses is the native control that submits, in server HTML as after hydration. Where the submitted string differs from the shown one (NumberInput, TimeField, ColorField), the visible control carries `name` in server HTML and hands it to a hidden input after mount. A read-only or pending Toggle and a read-only time zone submit through a hidden input while the visible control has no `name`. A component reads what was entered before hydration with `serverField` while it is being set up. A control that also reports what it took, to its binding or its change callback, carries `data-cinder-takes-early-input`, so a form around it (`SchemaForm`) does not enter the answer a second time.
