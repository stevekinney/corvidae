import type { HTMLAttributes } from 'svelte/elements';

export type DatePickerGranularity = 'day' | 'hour' | 'minute' | 'second';

export type DatePickerProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  'class' | 'children' | 'onchange'
> & {
  /** Stable id for label/input/error wiring. */
  id: string;
  /** Controlled value as local ISO string. Bindable. */
  value?: string | undefined;
  /** Field label text. */
  label?: string;
  /**
   * Whether the label is visibly rendered. Set `false` to visually hide it
   * while keeping it available to assistive technology.
   * @default true
   */
  labelVisible?: boolean;
  /** Placeholder shown when empty. */
  placeholder?: string;
  /** Date-time precision. Defaults to day. */
  granularity?: DatePickerGranularity;
  /** Minimum allowed value (same format as `value`). */
  min?: string | undefined;
  /** Maximum allowed value (same format as `value`). */
  max?: string | undefined;
  /**
   * Helper text under the field. Left unset, the field names the format it accepts ("Format:
   * YYYY-MM-DD") so the hint stays on the page once a value hides the placeholder; it is not shown
   * when a custom `placeholder` is set.
   */
  description?: string;
  /** Optional validation error text. */
  error?: string;
  /** Disable interaction. */
  disabled?: boolean;
  /**
   * Submits the visible text under this name in a native form, including server HTML that never
   * hydrates. The text is the value, such as `2026-06-29`, or what the person typed when that is
   * not a date, so validate it on the server.
   */
  name?: string;
  /** Marks the field required, so the browser blocks an empty submission. */
  required?: boolean;
  /** Additional classes for the root. */
  class?: string;
  /** Called when the value changes. */
  onValueChange?: (value: string | undefined) => void;
};
