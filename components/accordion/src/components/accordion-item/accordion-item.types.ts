import type { Snippet } from 'svelte';

import type { SectionLevel } from '@lostgradient/section/components/section/section.types.ts';

/** Props for the AccordionItem component. */
export type AccordionItemProps = {
  /** Unique identifier matched against Accordion's expandedIds. */
  id: string;
  /** Visible header label for the item. */
  title: string;
  /** Optional non-interactive content rendered after the title in the trigger. */
  meta?: Snippet;
  /** Heading level for the trigger. Inherits the enclosing Accordion's level when omitted. */
  headingLevel?: SectionLevel;
  /**
   * When true, the item cannot be toggled.
   * @default false
   */
  disabled?: boolean;
  /**
   * Mounts the panel content only while the item is expanded. Off by default, so closed content is
   * in the server HTML and a page that never hydrates can open it.
   * @default false
   */
  lazy?: boolean;
  /** Additional CSS class merged with `.cinder-accordion-item`. */
  class?: string;
  /** Inline style string applied to the `.cinder-accordion-item` root. */
  style?: string;
  /** Panel content, hidden while the item is collapsed. */
  children: Snippet;
};

/** Schema generator surface for AccordionItem — excludes snippet props. */
export interface AccordionItemSchemaProps {
  /** Unique identifier matched against Accordion's expandedIds. */
  id: string;
  /** Visible header label for the item. */
  title: string;
  /** Heading level for the trigger. Inherits the enclosing Accordion's level when omitted. */
  headingLevel?: SectionLevel;
  /**
   * When true, the item cannot be toggled.
   * @default false
   */
  disabled?: boolean;
  /**
   * Mounts the panel content only while the item is expanded.
   * @default false
   */
  lazy?: boolean;
  /** Additional CSS class merged with `.cinder-accordion-item`. */
  class?: string;
  /** Inline style string applied to the `.cinder-accordion-item` root. */
  style?: string;
}
