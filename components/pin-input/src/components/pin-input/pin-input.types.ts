import type { HTMLInputAttributes } from 'svelte/elements';

/**
 * Character set accepted by `<PinInput>`. `'numeric'` accepts only ASCII
 * digits; `'alphanumeric'` accepts ASCII letters and digits.
 */
export type PinInputMode = 'numeric' | 'alphanumeric';

/**
 * Props for `<PinInput>`. Renders one one-time-code input with its character
 * cells drawn behind it, and optional masking. `value` is a bindable string
 * capped at `length` characters and filtered to the configured `mode`.
 */
export type PinInputProps = {
  /** Stable id of the input. */
  id: string;
  /**
   * Bindable code value. Defaults to an empty string.
   *
   * **No write-back normalization.** The bound prop reflects exactly what the
   * consumer set — it is NOT mutated back to the filtered/length-capped value.
   * The displayed and submitted value is normalized via `$derived`, but the
   * binding itself is left untouched. This is intentional: the consumer owns
   * the source of truth, and silent mutation of a bound prop is a surprising
   * side-effect.
   */
  value?: string;
  /**
   * Number of characters, and of cells. Normalized to an integer in `[1, 12]`;
   * non-finite or out-of-range values fall back to `6`.
   */
  length?: number;
  /** Character set the code accepts. Defaults to `'numeric'`. */
  mode?: PinInputMode;
  /** Make the input a password field without changing the emitted value. */
  masked?: boolean;
  /** Visible label rendered above the cells. */
  label?: string;
  /**
   * Whether the `label` is visibly rendered. Set `false` to visually hide it
   * while keeping it programmatically associated.
   * @default true
   */
  labelVisible?: boolean;
  /** Group accessible name when no visible `label` is supplied. */
  'aria-label'?: string;
  /** Space-separated list of ids that label the group when no `label` is supplied. */
  'aria-labelledby'?: string;
  /** Optional description text rendered below the cells. */
  description?: string;
  /** Optional error message; sets `aria-invalid="true"` on the group and the input. */
  error?: string;
  /** Disable the input, so it submits nothing. */
  disabled?: boolean;
  /** Mark the input as required. */
  required?: boolean;
  /** Form-control name of the input, which submits the code. */
  name?: string;
  /**
   * `autocomplete` value of the input. Defaults to
   * `'one-time-code'` so iOS and Android can autofill SMS codes.
   */
  autocomplete?: HTMLInputAttributes['autocomplete'];
  /** Extra class names appended to the root group element. */
  class?: string;
  /**
   * Fires only for user-initiated committed value changes (typing, paste,
   * autofill, backspace). Never fires for external prop synchronization.
   */
  onValueChange?: (value: string) => void;
};
