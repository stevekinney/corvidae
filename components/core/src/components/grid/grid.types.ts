import type { NonVoidHTMLElementTagName } from '@lostgradient/foundation/utilities/html-element-types.ts';
import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

/** Column definition accepted by Grid. */
export type GridColumns = number | string;

/** Props for the Grid component. */
export type GridProps = Omit<HTMLAttributes<HTMLElement>, 'class'> & {
  /**
   * Positive integer number of equal-width columns or a full CSS `grid-template-columns` value.
   * Numeric values render as `repeat(<columns>, minmax(0, 1fr))`.
   */
  columns?: GridColumns | undefined;
  /**
   * Row and column gap. One value sets both; two values, as in the CSS `gap` shorthand, set the
   * row gap and then the column gap, such as `"var(--cinder-space-4) var(--cinder-space-8)"`.
   */
  gap?: string | undefined;
  /** Row gap override. Wins over `gap` for rows. */
  rowGap?: string | undefined;
  /** Column gap override. Wins over `gap` for columns. */
  columnGap?: string | undefined;
  /**
   * Enables a single-column fallback when the Grid element's border-box width is 48rem or less
   * and resets direct Grid.Item placement to auto flow.
   * @default false
   */
  narrowCollapseEnabled?: boolean | undefined;
  /**
   * Minimum item width for an intrinsic auto-fill grid. When present, this takes
   * precedence over `columns`.
   */
  minItemWidth?: string;
  /** Rendered HTML tag. */
  as?: NonVoidHTMLElementTagName;
  /** Custom class merged with `.cinder-grid`. */
  class?: string;
  /** Grid contents. */
  children: Snippet;
};
