import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

/** Where a section sits in the stack, passed to the `section` snippet. */
export type StackedSectionsContext = {
  /** Zero-based position of the section in `items`. */
  index: number;
  /** Number of sections in the stack. */
  count: number;
};

/** Props for the StackedSections component. */
export type StackedSectionsProps<TItem = unknown> = Omit<
  HTMLAttributes<HTMLDivElement>,
  'aria-label' | 'children' | 'class' | 'role'
> & {
  /** Ordered items; each becomes one pinned section of the stack. */
  items: readonly TItem[];
  /** Renders one section's content from its item and its place in the stack. */
  section: Snippet<[TItem, StackedSectionsContext]>;
  /** Returns a stable key for an item. Defaults to its index. */
  getKey?: (item: TItem, index: number) => string | number;
  /**
   * Shrinks each covered section toward its top edge while the next section
   * rises over it. Turn it off for plain sticky stacking. Reduced motion
   * always turns it off. @default true
   */
  scaleCovered?: boolean;
  /** How much of each covered section stays visible above the next one (valid CSS length). Put the section's name in that strip. */
  offset?: string;
  /** How far each covered section's side edges step in per section stacked above it, as a `px` or `rem` length. */
  inset?: string;
  /** Distance from the top of the scroll container at which sections pin (valid CSS length), such as the height of a fixed bar above them. @default "0px" */
  top?: string;
  /** Gap between sections before they stack (valid CSS length). */
  gap?: string;
  /**
   * Scroll space after the last section. A CSS length keeps the last section
   * pinned for that much longer. `"auto"` measures the scroll container and
   * leaves just enough room for the last section to pin, so the stack always
   * finishes stacking, at the cost of blank space after it. @default "0px"
   */
  runway?: string | 'auto';
  /** Accessible region label for the stack. */
  label?: string;
  /** Custom class merged with `.cinder-stacked-sections`. */
  class?: string;
};
