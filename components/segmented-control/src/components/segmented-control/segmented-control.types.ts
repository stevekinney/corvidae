import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';
import type { SvelteSet } from 'svelte/reactivity';

type ComponentOwnedAttributes =
  | 'id'
  | 'class'
  | 'role'
  | 'tabindex'
  | 'aria-label'
  | 'aria-labelledby'
  | 'aria-disabled'
  | 'aria-orientation'
  | 'onchange'
  | 'onkeydown';

type CommonProps<T extends string> = Omit<HTMLAttributes<HTMLElement>, ComponentOwnedAttributes> & {
  /** Unique identifier for the control. */
  id: string;
  /** Accessible label for the group. */
  label: string;
  /** Native form field name, carried by a radio button or checkbox in each option. Give each single-choice control its own. */
  name?: string | undefined;
  /**
   * Whether the label is visibly rendered. Set `false` to visually hide it
   * while keeping it available to assistive technology.
   * @default true
   */
  labelVisible?: boolean | undefined;
  /** Helper text under the control, wired into the group's `aria-describedby`. */
  description?: string | undefined;
  /** Neutral explanation under the helper text, wired into `aria-describedby`. Not an error and not a warning. */
  note?: string | undefined;
  /** Validation error under the control, with a warning glyph; sets `aria-invalid="true"` on the group. */
  error?: string | undefined;
  /** Rendered after the error message inside the same live region, such as a quiet "Try again". */
  errorAction?: Snippet | undefined;
  /** Disable the whole control. */
  disabled?: boolean | undefined;
  /**
   * Inline padding of each option in an attached horizontal control (COR-2794). `default` keeps
   * `--cinder-space-3` (12px) at `sm` and `md`, which holds a label off the separator between
   * options. `compact` pads `--cinder-space-2` (8px) so a few short labels, such as six tabs, fit
   * one row on a phone. It is an explicit prop, never something the control decides from its
   * width, so a page can predict where its labels sit. Detached, vertical and `lg` options keep
   * their own padding; the resolved value is reflected as `data-cinder-spacing` on the root.
   * @default "default"
   */
  spacing?: 'default' | 'compact' | undefined;
  /** Layout orientation. */
  orientation?: 'horizontal' | 'vertical' | undefined;
  /** Render segments as detached individual buttons instead of a unified strip. */
  detached?: boolean | undefined;
  /** Stretch the control to fill available width. */
  fullWidth?: boolean | undefined;
  /**
   * Draws a short line between two unchosen neighbours of an attached control. Set `false` for no
   * line between options in any state, size or direction; the options keep their size and place,
   * and forced colors draws one outline around the group in place of one on each option. A
   * detached control draws no such line either way.
   * @default true
   */
  divided?: boolean | undefined;
  /** ARIA interaction pattern. Use `navigation` for route-backed links. */
  variant?: 'radiogroup' | 'tablist' | 'navigation' | undefined;
  /**
   * What the control does when its segments are wider than the room it has (COR-2181). `scroll`
   * (the default) keeps the strip and lets it scroll sideways, as it always has. `select` draws the
   * same options as a Select with the same accessible name, so every option stays on screen on a
   * phone; the segments stay in the document, hidden, so the control knows how much room they need
   * and returns to the strip when the room is there. It applies to a single-choice `radiogroup`
   * only.
   * @default "scroll"
   */
  overflow?: 'scroll' | 'select' | undefined;
  /** Additional class names merged with `.cinder-segmented-control`. */
  class?: string | undefined;
  /** Called when the selected value changes (single mode only). */
  onValueChange?: ((value: T) => void) | undefined;
  /** Child `<Segment>` elements. */
  children: Snippet;
};

type SingleProps<T extends string> = CommonProps<T> & {
  /** Selection mode. `"single"` allows exactly one segment to be selected at a time; `"multiple"` allows any number of segments to be selected simultaneously. Default `"single"`. */
  selectionMode?: 'single' | undefined;
  /** Currently selected value. */
  value?: T | undefined;
  /**
   * When true, clicking the already-selected option is a no-op.
   * When false, clicking the selected option clears value to undefined.
   * @default true
   */
  selectionRequired?: boolean | undefined;
};

type MultipleProps<T extends string> = CommonProps<T> & {
  /** Selection mode. `"single"` allows exactly one segment to be selected at a time; `"multiple"` allows any number of segments to be selected simultaneously. Default `"single"`. */
  selectionMode: 'multiple';
  /** Set of selected values. Must be a SvelteSet for reactivity. */
  value?: SvelteSet<T> | undefined;
  /** Not applicable in multiple mode — present for Svelte destructuring compatibility. */
  selectionRequired?: undefined;
  /** Tablist and navigation semantics are only valid for single selection. */
  variant?: 'radiogroup' | undefined;
};

/**
 * The size of the control, as a size or as a density, never both. `density="toolbar"` fixes the
 * control at the compact `sm` step, so a `size` beside it could only be ignored: the type refuses
 * the pair instead of accepting a prop that silently does nothing.
 */
type SizingProps =
  | {
      /**
       * Requested visual size of the control. Defaults to `"md"`. The control's outer height is the
       * shared `--cinder-control-height-*` step for the size (`sm` 28px, `md` 32px, `lg` 40px), the
       * same as a Button or Input of that size. The resolved size is reflected as
       * `data-cinder-size` on the root. `size="md"` option text uses `--cinder-text-sm`;
       * `size="sm"` uses `--cinder-text-xs`; `size="lg"` uses `--cinder-text-sm`.
       */
      size?: 'sm' | 'md' | 'lg' | undefined;
      density?: undefined;
    }
  | {
      /**
       * Opt the control into compact toolbar sizing so it lines up cleanly with sibling `Button`
       * (size="sm"), `Chip` (density="toolbar"), and other toolbar elements. Toolbar density is the
       * compact `"sm"` font and padding scale, so the resolved size (`data-cinder-size`) is `"sm"`
       * and the control's outer height is `--cinder-control-height-sm`. It cannot be combined with
       * `size`.
       */
      density: 'toolbar';
      size?: never;
    };

export type SegmentedControlProps<T extends string = string> = (SingleProps<T> | MultipleProps<T>) &
  SizingProps;
