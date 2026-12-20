import type { Snippet } from 'svelte';
import type { HTMLFieldsetAttributes } from 'svelte/elements';
/** Ordered output values at source minimum and maximum; descending and flat pairs are valid. */
export type MappingRangeProps = Omit<HTMLFieldsetAttributes, 'class' | 'onchange'> & {
  start: number;
  end: number;
  minimum?: number;
  maximum?: number;
  unit?: string;
  startLabel?: string;
  endLabel?: string;
  label?: string;
  formatValue?: (value: number) => string;
  onValueChange?: (value: { start: number; end: number }) => void;
  /** Optional source selector placed before the endpoint controls. */
  children?: Snippet;
  class?: string;
};
