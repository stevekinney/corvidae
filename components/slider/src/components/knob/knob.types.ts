import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';
/** Rotary numeric input with reversible preview gestures. */
export type KnobProps = Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'class'> & {
  /** Accessible and visible name. */
  label: string;
  /** Bindable numeric value. Defaults to the minimum. */
  value?: number;
  /** Minimum value. Default 0. */
  min?: number;
  /** Maximum value. Default 100. */
  max?: number;
  /** Discrete step, or 0 for continuous input. Default 1. */
  step?: number;
  /** Page key increment. Defaults to ten arrow increments. */
  pageStep?: number;
  /** Accessible value formatter. */
  valueText?: (value: number) => string;
  /** Visible value formatter. */
  displayValue?: (value: number) => string;
  /** Whether the label is visible. Hidden labels remain accessible. */
  labelVisible?: boolean;
  /** Whether the current value is visible. Hidden values remain accessible. */
  valueVisible?: boolean;
  /**
   * Icon drawn above the dial, before the label. Decorative: it is hidden from assistive
   * technology, so `label` stays the name. With `labelVisible={false}` it stands in for the text.
   */
  icon?: Snippet;
  /** Disable all interaction. */
  disabled?: boolean;
  /** Additional wrapper classes. */
  class?: string;
  /** Preview each changed value. */
  onValueChange?: (value: number) => void;
  /** Settle a changed gesture once. */
  onValueCommit?: (value: number) => void;
  /** Restore the initial value of an abandoned gesture. */
  onValueCancel?: (value: number) => void;
  /** Request precise editing with Enter or double-click. */
  onEdit?: () => void;
  /** Request assignment through the context menu. */
  onAssign?: () => void;
};
