import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

/** Props for the EdgeToEdgeList component. */
export type EdgeToEdgeListProps = Omit<HTMLAttributes<HTMLDivElement>, 'class' | 'children'> & {
  /**
   * The page's inline gutter, as a CSS length expression. Below 640px the wrapper pulls out of the
   * page by this much on both sides and insets the list rows' content by the same amount, so the
   * hairlines reach the screen edges while row text stays on the page's own edge.
   * @default 'var(--cinder-pad-page)'
   */
  gutter?: string | undefined;
  /** Custom class merged with `.cinder-edge-to-edge-list`. */
  class?: string;
  /** The list or list placeholder to run edge to edge. */
  children: Snippet;
};
