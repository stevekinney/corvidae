import type { HTMLAttributes } from 'svelte/elements';
/** Independently named and bounded axis. */
export interface XyPadAxis {
  /** Accessible name of the axis. */
  label: string;
  /** Minimum axis value. */
  min?: number;
  /** Maximum axis value. */
  max?: number;
  /** Positive step, or 0 for continuous input. */
  step?: number;
  /** Change made by a page step. */
  pageStep?: number;
  /** Formats the accessible value. */
  valueText?: (value: number) => string;
  /** Formats the visible value. */
  displayValue?: (value: number) => string;
}
/** Position in native axis units. */
export interface XyPadValue {
  /** Horizontal position in axis units. */
  x: number;
  /** Vertical position in axis units. */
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
