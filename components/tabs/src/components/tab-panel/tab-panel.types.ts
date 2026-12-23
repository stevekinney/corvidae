import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';
export type TabPanelProps = Omit<HTMLAttributes<HTMLDivElement>, 'class' | 'children'> & {
  /** Identifier — matches the value of the corresponding Tab. */
  value: string;
  /**
   * Override the `aria-labelledby` target. By default the panel points at the
   * context-derived Tab id (`${baseId}-tab-${value}`). Supply this only when you
   * have overridden the paired Tab's `id` prop — pass that same custom id here so
   * the ARIA tab→panel relationship stays wired to a real element.
   */
  ariaLabelledby?: string;
  /** Additional class names merged with `.cinder-tab-panel`. */
  class?: string;
  /**
   * Mount the content only while this panel's tab is active. Otherwise every panel is in the page,
   * the inactive ones hidden until found, so a page without script and find-in-page can reach them.
   * @default false
   */
  lazy?: boolean;
  /** Panel content. */
  children: Snippet;
};
