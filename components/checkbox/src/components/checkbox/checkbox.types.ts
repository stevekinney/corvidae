import type { HTMLInputAttributes } from 'svelte/elements';
/**
 * Props for the Checkbox component.
 *
 * Backed by a native `<input type="checkbox">` so it participates in form
 * submission and reset without extra wiring. The component owns the
 * label/description/error wrapper but delegates state, `name`, `value`,
 * and `disabled` semantics to the native element.
 *
 * `indeterminate` is a DOM property, not an attribute — Svelte's effect
 * sets it imperatively each time the prop changes, then clears it once
 * the user toggles `checked`.
 */
export type CheckboxProps = Omit<HTMLInputAttributes, 'class'> & {
  /**
   * Unique identifier for label association and ARIA wiring. Optional: when omitted,
   * a stable id is generated via `$props.id()` (or inherited from a FormField context),
   * matching Input/Autocomplete. Provide it when you need a known id to reference.
   */
  id?: string;
  /** Bound checked state. */
  checked?: boolean;
  /** Intercept a proposed checked state before the bindable value is written. Return a replacement value to transform it. */
  onCheckedChangeRequest?: (next: boolean) => boolean | void;
  /** Notify after the bindable value has been committed. */
  onCheckedChange?: (next: boolean) => void;
  /** Bound indeterminate state. Mutually exclusive with `checked` visually. */
  indeterminate?: boolean;
  /** Visible label rendered in a `<label>` element associated via `for`. */
  label?: string;
  /**
   * Whether the label is visibly rendered. Set `false` for an icon-only checkbox, such as a
   * card's selection box: the label is hidden visually and stays the accessible name.
   * Inside a `FormField` that supplies its own label this changes nothing.
   * @default true
   */
  labelVisible?: boolean;
  /** Helper text displayed below the checkbox; wired via `aria-describedby`. */
  description?: string;
  /** Validation error message; sets `aria-invalid="true"` and `aria-describedby`. */
  error?: string | undefined;
  /** Disables the checkbox. */
  disabled?: boolean;
  /**
   * Marks a checkbox that changes something. Inside a stale `<StaleRegion>` it goes inert:
   * `aria-disabled`, still focusable, a press is undone, and the region's reason describes it.
   * It returns by itself when the region stops being stale.
   * @default false
   */
  mutating?: boolean;
  /**
   * Drawing of the control. `default` is the square 18px box; `task` is the round 20px control
   * of a task list, with the same checked fill and check glyph. Either way the hit area is at
   * least 24px, and at least 44px under a coarse pointer, without changing the drawn size.
   * @default "default"
   */
  variant?: 'default' | 'task';
  /** Extra class names merged with `.cinder-checkbox`. */
  class?: string;
};
