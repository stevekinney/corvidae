import type { HTMLAttributes } from 'svelte/elements';
/** A linear mapping, ordered by source position rather than output magnitude. */
export type TransferCurveProps = Omit<HTMLAttributes<HTMLElement>, 'class'> & {
  start: number;
  end: number;
  minimum?: number;
  maximum?: number;
  unit?: string;
  startLabel?: string;
  endLabel?: string;
  label?: string;
  formatValue?: (value: number) => string;
  class?: string;
};
