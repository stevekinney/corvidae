# DescriptionList — Accessibility Notes

## Semantics

`<dl>` is the correct container for term/definition pairs. The HTML Living Standard permits `<dl>` to contain either (a) bare `<dt>`/`<dd>` pairs, or (b) `<div>` elements where **each row `<div>` must contain only `<dt>`, `<dd>`, and script-supporting elements** — no other flow content.

`DescriptionListItem.definition` may be plain text or rich snippet content. When a snippet is used, the rendered markup still lives inside the `<dd>` content model, so authors can include inline tags like `<code>` or structured UI such as small action chips without falling back to a raw `<dl>`.

This component renders actions **inside `<dd>`** (wrapped in a `<div class="cinder-description-list__actions">`), not as a sibling of `<dd>`. This keeps the row `<div>` strictly conforming to the `<dl>` content model. `<dd>`'s content model is flow content, which permits a `<div>` wrapper — and `<div>` is the right element choice because the consumer's snippet may render block-level UI (button groups, dropdown triggers) that a `<span>` cannot legally contain.

## Lines

The lines between and around rows are decoration and carry no meaning for assistive technology. `divided={false}` removes the row lines in every mode, forced colors included. Forced colors drops a `framed` group's tint, so there the group keeps a `CanvasText` border at every width, which is what shows where it starts and ends. The terms and definitions are read as before.

## Two-Column Variant

Visual columns come from CSS grid placement; DOM order is preserved (term → definition → actions) so screen reader linearization maintains the term/definition pairing. At narrow container widths (< 28rem) the variant collapses to stacked rows via container query — keeping content readable without the consumer needing to switch variants manually.

## Narrow Variant — When to Use It

The `narrow` variant hides the `<dt>` visually using `.cinder-sr-only` (clip-rect technique). The term text **is not removed** from the DOM and **is not `aria-hidden`**; screen readers still announce it.

**Only use `narrow`** when the surrounding context already makes labels obvious — for example, a single-row metadata strip beside a visible heading, or a values-only strip where a column header above already identifies the field.

**Do not use `narrow` as a general compact mode.** For lists like Status / Owner / Updated / Priority, use `default` or `striped` so sighted users can see the labels.

## Action Link Labels

Any interactive element rendered through the `actions` snippet **must** set an `aria-label` that disambiguates the row:

```svelte
{#snippet actions(item)}
  <button type="button" aria-label={`Edit ${item.term}`}>Edit</button>
{/snippet}
```

Bare "Edit" or "Delete" labels violate [WCAG 2.4.4 Link Purpose in Context](https://www.w3.org/WAI/WCAG21/Understanding/link-purpose-in-context.html) when stripped from surrounding text. The `actions` snippet receives the full `DescriptionListItem` to make disambiguation ergonomic.

## Keying and Duplicate Terms

Rows key on `item.id ?? item.term`. Lists with duplicate terms **must** provide explicit `id` values per item — duplicate keys cause Svelte to throw at runtime.

Example:

```svelte
const items = [
  { id: 'email-work', term: 'Email', definition: 'work@example.com' },
  { id: 'email-personal', term: 'Email', definition: 'personal@example.com' },
];
```

## Editable Values

A definition of `{ type: 'editable' }` renders its value as a native `<button>` inside the `<dd>`, so the label stays the row's `<dt>` and the value stays in the second column. An unset value reads as a quiet "Not set" (or the `emptyLabel` you pass, such as "Add") on the same button.

- **Name**: the button is named `Edit <term>: <value>` (`Edit Energy: Not set` when empty), so a screen reader hears the property, its current value and that it can be changed. The visible text is the value, which is part of the name (WCAG 2.5.3 Label in Name).
- **Opening**: Enter or Space, or a click, replaces the button with the `editor` snippet in place. The row's control takes focus: the first focusable element inside the editor. Only one editor is open at a time; opening another row closes the first.
- **Group**: the open editor is wrapped in `role="group"` named `Edit <term>`, so the control's own label is heard inside a named region. Give the control its own accessible label too (a `Select`, `DatePicker` or `DurationField` takes a `label`).
- **Closing**: Escape closes the editor and returns focus to the value button that opened it. A control that uses Escape for its own popup (a listbox, a calendar) should call `preventDefault()` on that key; the list ignores an Escape that was already handled. The editor snippet also receives `close()`, which a control calls once a value is committed; it returns focus the same way.
- **Select, date and duration**: a `Select` closes on `onValueChange`, a `DatePicker` once a date is chosen, and a `DurationField` on Enter in its number field (the example closes on that key). Do not close on blur: the number field's blur fires when focus moves to the unit select, which would unmount the editor and keep a keyboard user from changing the unit. Escape closes it from either part. Each keeps its own keyboard behavior (arrow keys in a listbox, typing in a date or duration input); see that component's notes.
- **Not a live region**: the new value is read when focus returns to the button, whose name now carries it. No extra announcement is added.
