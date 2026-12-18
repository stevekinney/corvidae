import type { HTMLAttributes } from 'svelte/elements';

import type { SectionLevel } from '@lostgradient/section/components/section/section.types.ts';

/** One question and its answer. */
export type FaqItem = {
  /** A unique, stable id. An accordion uses it to track which question is open. */
  id: string;
  /** The question. It is the heading of its item. */
  question: string;
  /** The answer, as plain text. */
  answer: string;
};

/** How the questions are presented: as disclosure panels, or all open as a list. */
export type FaqPresentation = 'accordion' | 'list';

/** How many columns a `list` of questions fills once it is wide enough. */
export type FaqColumns = 1 | 2 | 3;

/** How each item of a `list` is laid out: the answer under its question, or beside it. */
export type FaqLayout = 'stacked' | 'side-by-side';

/** The heading level of each question, from `h2` to `h6`. */
export type FaqHeadingLevel = SectionLevel;

/** Props for the Faq component. */
export type FaqProps = Omit<HTMLAttributes<HTMLElement>, 'class' | 'children'> & {
  /** Custom class merged with `.cinder-faq`. */
  class?: string;
  /** The questions and answers, in reading order. Each `id` must be unique; a repeat is dropped. */
  items: FaqItem[];
  /**
   * `accordion` folds each answer into a disclosure panel; `list` prints every question and answer.
   * @default "accordion"
   */
  presentation?: FaqPresentation;
  /**
   * Whether an `accordion` lets more than one answer be open at once. A `list` ignores it.
   * @default false
   */
  multiple?: boolean;
  /**
   * How many columns a `list` fills once the FAQ is wide enough. An `accordion` and a
   * `side-by-side` list are always one column.
   * @default 1
   */
  columns?: FaqColumns;
  /**
   * `side-by-side` sets each question beside its answer, one row per item with a rule between
   * rows, and stacks them when the FAQ is narrow. Only a `list` has it.
   * @default "stacked"
   */
  layout?: FaqLayout;
  /**
   * The heading level of each question. Pick the level under the FAQ's own title.
   * @default 3
   */
  headingLevel?: FaqHeadingLevel;
};
