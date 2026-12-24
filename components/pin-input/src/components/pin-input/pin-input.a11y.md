# PinInput Accessibility

## ARIA Roles and Attributes

- The outer container is a `role="group"` that owns the accessible group name. The accessible name source is, in order: the `label` prop, the wrapping `<FormField>` label, `aria-labelledby`, then `aria-label`. Development builds warn when none of these are present.
- The group holds one native `<input maxlength={length}>`, so the browser handles caret, selection, IME and autofill. It has the field's `id`, so the visible label is its `<label for>`, and it takes the same name as the group. It carries the field's `name` and submits the code itself.
- The character cells drawn behind it are `aria-hidden`: assistive technology meets one text field, not one per character.
- `description` and `error` ids compose into the input's `aria-describedby`.
- `error` sets `aria-invalid="true"` on the group and the input and colors the cells' borders, so the invalid state is communicated by both attribute and visual style.

## Keyboard Interactions

The input is native, so arrows, Home, End, selection, Backspace and Delete behave as in any text field.

| Key                  | Behaviour                                                        |
| -------------------- | ---------------------------------------------------------------- |
| Type an allowed char | Writes the character at the caret and moves the caret on.        |
| Type in a full code  | Replaces the character at the caret.                             |
| Paste                | Filters to the mode's characters and writes them from the caret. |

A character outside the mode is refused. Autofill writes the whole code into the input.

## Focus Behaviour

While the input has focus, the cell holding the caret wears the standard cinder focus ring (`box-shadow` ring plus a `forced-colors` outline fallback). In server HTML that no script has hydrated, the ring is drawn around the whole row.

## Disabled State

`disabled` (or a wrapping `<FormField disabled>`) disables the input. The group element receives `aria-disabled="true"`.

## Autocomplete

The input carries `autocomplete="one-time-code"` by default so iOS Safari and Android Chrome offer SMS-code autofill. Consumers can override `autocomplete` for codes that should not be filled (for example a memorized backup code).

## Visual Style

The input uses a monospace font and letter spacing so each character sits in its cell. The masked mode renders it as `type="password"` for sensitive codes (PINs, backup codes); the emitted `value` is unchanged.

## Color Contrast

- Code text uses `--cinder-text-default`, satisfying WCAG AA 4.5:1 against the cell surface in both light and dark modes.
- Error borders use `--cinder-status-danger-solid` as a redundant visual cue alongside `aria-invalid="true"`. The `error` text below the cells provides the message in every case.
