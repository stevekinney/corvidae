/** Single-value or `[min, max]` tuple. */
export type SliderValue = number | [number, number];
/** Mode of the slider — `single` thumb or two-thumb `range`. */
export type SliderMode = 'single' | 'range';
type SliderBaseProps = {
  /** Minimum value. Default `0`. */
  min?: number;
  /** Maximum value. Default `100`. */
  max?: number;
  /** Step increment for arrow keys. Default `1`. Use 0 for continuous pointer input. */
  step?: number;
  /** Step increment for Page Up/Down. Default `step * 10`. */
  pageStep?: number;
  /** Optional Shift+arrow increment for continuous input. Also enables incremental pointer dragging with tenfold slower movement while Shift is held. */
  fineStep?: number;
  /** Visible label / accessible name for the slider. Required. */
  label: string;
  /** Formats the numeric value for `aria-valuetext`. */
  valueText?: (value: number) => string;
  /** Optional unit displayed with the current value, such as `%` or `ms`. */
  unit?: string;
  /**
   * Optional tick marks. `true` renders one per `step`. An array marks those values and, unless
   * `snapToTicks` is off, limits pointer and keyboard input to them.
   */
  ticks?: boolean | number[];
  /**
   * Whether a `ticks` array limits input to its values. Default `true`. When `false` the array only
   * draws marks, and input follows `step`, `pageStep` and `fineStep`. No effect without an array.
   */
  snapToTicks?: boolean;
  /** Disables interaction. */
  disabled?: boolean;
  /** Form field name. The thumb itself submits it; a range slider submits `name.min` and `name.max`. */
  name?: string;
  /** Extra class names merged with `.cinder-slider`. */
  class?: string;
  /**
   * Whether the header row renders the visible label span. Default `true`.
   * Hides only the label — the visible value text always stays, with no
   * layout gap left behind — and never affects the thumbs' accessible
   * names, which come from `label` regardless.
   *
   * This composes with, rather than replaces, the automatic label
   * suppression a Slider already performs inside `<FormField>` (the field
   * owns the label there via `aria-labelledby`, so Slider's own label span
   * is omitted independent of this prop). Setting `headerVisible={false}`
   * inside a FormField is a no-op for the label — it's already hidden —
   * but still governs the value span the same way it does standalone.
   */
  headerVisible?: boolean;
  /**
   * Whether the track is filled up to the thumb, or between the thumbs in range mode.
   * Default `true`. Turn it off when the value is a position, such as a tuner or a timeline,
   * where a fill suggests an amount that isn't there.
   */
  rangeVisible?: boolean;
};
/**
 * Props for the single-thumb slider. `value` is a scalar and `onValueChange`
 * receives a scalar.
 */
export type SliderSingleProps = SliderBaseProps & {
  /** Slider mode. `"single"` renders one thumb and emits a scalar value; `"range"` renders two thumbs and emits a `[low, high]` tuple. Default `"single"`. */
  mode?: 'single';
  value?: number;
  onValueChange?: (value: number) => void;
  /** Called once when a changed pointer or keyboard gesture completes. */
  onValueCommit?: (value: number) => void;
  /** Called with the starting value when a changed gesture is abandoned or returns to its start. Restore preview here. */
  onValueCancel?: (value: number) => void;
  /**
   * Formats the visible value text shown in the header. Replaces only the
   * value display — the `valueText` ARIA formatter is untouched. Absent a
   * formatter, the value renders with the current unit-based formatting.
   */
  displayValue?: (value: number) => string;
};
/**
 * Props for the two-thumb range slider. `value` is a `[low, high]` tuple and
 * `onValueChange` receives the same tuple shape.
 */
export type SliderRangeProps = SliderBaseProps & {
  /** Slider mode. `"single"` renders one thumb and emits a scalar value; `"range"` renders two thumbs and emits a `[low, high]` tuple. Default `"single"`. */
  mode: 'range';
  value?: [number, number];
  onValueChange?: (value: [number, number]) => void;
  /** Called once when a changed pointer or keyboard gesture completes. */
  onValueCommit?: (value: [number, number]) => void;
  /** Called with the starting value when a changed gesture is abandoned or returns to its start. Restore preview here. */
  onValueCancel?: (value: [number, number]) => void;
  /**
   * Formats the visible value text shown in the header from the full
   * `[low, high]` tuple (for example, `'0–22'` or `'7 notes, C4–B4'`).
   * Replaces only the value display — the per-thumb `valueText` ARIA
   * formatter is untouched. Absent a formatter, the value renders with the
   * current unit-based formatting joined by an en dash.
   */
  displayValue?: (value: [number, number]) => string;
};
/**
 * Props for the Slider component.
 *
 * Each thumb is its own native `<input type="range">` with an accessible name
 * from either `aria-label` or `aria-labelledby`, and optional `aria-valuetext`.
 * A range thumb's `aria-valuemin` or `aria-valuemax` follows the other thumb
 * once mounted.
 *
 * `value` is bindable. `onValueChange` previews each keyboard step or pointer update.
 * `onValueCommit` settles a changed gesture once; `onValueCancel` provides its starting value.
 *
 * Distinct from `progress.svelte` (passive read-only progress) and from
 * the internal sliders inside `color-picker.svelte` (specialized for
 * color manipulation).
 */
export type SliderProps = SliderSingleProps | SliderRangeProps;
