import type { Snippet } from 'svelte';

import type { SectionLevel } from '@lostgradient/section/components/section/section.types.ts';

/** Shape of the context object provided to AccordionItem children. */
export type AccordionContext = {
  /** Default heading level inherited by items without an explicit level. */
  readonly headingLevel: SectionLevel;
  readonly expandedIds: string[];
  /** The native `name` a single-open accordion's `<details>` share, so the browser closes the rest. */
  readonly groupName: string | undefined;
  toggle: (id: string) => void;
};

/** Props for the Accordion component. */
export type AccordionProps = {
  /**
   * When true, multiple items may be expanded simultaneously.
   * @default false
   */
  multiple?: boolean;
  /**
   * Heading level inherited by items without an explicit level.
   * @default 3
   */
  headingLevel?: SectionLevel;
  /** The currently expanded item IDs. Bindable. */
  expandedIds: string[];
  /** Called with the new IDs when a person opens or closes an item. Not called when the parent sets `expandedIds`. */
  onExpandedIdsChange?: (expandedIds: string[]) => void;
  /** Additional CSS class merged with `.cinder-accordion`. */
  class?: string;
  /** AccordionItem children. */
  children: Snippet;
};

/** Schema generator surface for Accordion — excludes snippet/binding props. */
export interface AccordionSchemaProps {
  /**
   * When true, multiple items may be expanded simultaneously.
   * @default false
   */
  multiple?: boolean;
  /**
   * Heading level inherited by items without an explicit level.
   * @default 3
   */
  headingLevel?: SectionLevel;
  /** Additional CSS class merged with `.cinder-accordion`. */
  class?: string;
}

// Re-export the AccordionItem public type so consumers importing from
// `@lostgradient/cinder` (root barrel) can access it.
export type { AccordionItemProps } from '../accordion-item/accordion-item.types.ts';
