import type { HTMLAttributes } from 'svelte/elements';
/** Independently named and bounded axis. */
export interface XyPadAxis {
  label: string;
  min?: number;
  max?: number;
  /** Positive step, or 0 for continuous input. */
  step?: number;
  pageStep?: number;
  valueText?: (value: number) => string;
  displayValue?: (value: number) => string;
}
/** Position in native axis units. */
export interface XyPadValue {
  x: number;
  y: number;
}
/** Two-axis input with separate accessible sliders. */
export type XyPadProps = Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'class'> & {
  label: string;
  x: XyPadAxis;
  y: XyPadAxis;
  value?: XyPadValue;
  disabled?: boolean;
  class?: string;
  onValueChange?: (value: XyPadValue) => void;
  onValueCommit?: (value: XyPadValue) => void;
  onValueCancel?: (value: XyPadValue) => void;
};
