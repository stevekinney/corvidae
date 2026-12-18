import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

import type { SectionLevel } from '@lostgradient/section/components/section/section.types.ts';

/** One open position. */
export type JobListingItem = {
  /** A unique, stable id. A repeat is dropped. */
  id: string;
  /** The position's title. It is a link to `href`. */
  title: string;
  /** Where the position's page is. */
  href: string;
  /** The team the position is on. It is shown as a badge, or it names the position's group. */
  department?: string;
  /** Where the position is based, such as "Remote, Europe". */
  location?: string;
  /** The kind of employment, such as "Full time". */
  employmentType?: string;
  /** One or two sentences about the position. */
  description?: string;
};

/** Whether the positions are one list, or a list for each department. */
export type JobListingGroupBy = 'none' | 'department';

/** The heading level of each position's title, or of each department when grouped. */
export type JobListingHeadingLevel = SectionLevel;

/** Props for the JobListing component. */
export type JobListingProps = Omit<HTMLAttributes<HTMLElement>, 'class' | 'children'> & {
  /** Custom class merged with `.cinder-job-listing`. */
  class?: string;
  /** The open positions, in reading order. */
  items: JobListingItem[];
  /**
   * `department` draws a heading for each department, in the order they first appear, with its
   * positions beneath. A position with no department goes in a final "Other" group.
   * @default "none"
   */
  groupBy?: JobListingGroupBy;
  /**
   * The heading level of each position's title. When grouped, it is the level of each department
   * heading and the titles sit one level deeper, to `h6`.
   * @default 3
   */
  headingLevel?: JobListingHeadingLevel;
  /**
   * Content above the positions, such as a Section heading or a filter. It is inset by the rows'
   * own padding, so it starts on the same edge as the position titles and group headings.
   */
  header?: Snippet;
  /**
   * What is shown when there are no positions.
   * @default "No open positions right now."
   */
  emptyMessage?: string;
};
