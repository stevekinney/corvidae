import type {
  DataAttributes,
  WithoutDataAttributes,
} from '@lostgradient/foundation/_internal/union-props.ts';
import type { HTMLAttributes } from 'svelte/elements';

// `data-*` is restored once, outside the union below (see `union-props.ts`).
type SharedHtmlAttributes = WithoutDataAttributes<Omit<HTMLAttributes<HTMLElement>, 'class'>>;

/**
 * The three ways to use Pagination: buttons, links by page number and links by cursor. Each arm
 * names every mode prop, so a prop from another mode is a type error.
 */
type PaginationMode =
  | {
      buildHref?: undefined;
      // `never`, not `undefined`: passing either, even as `undefined`, selects cursor links.
      previousHref?: never;
      nextHref?: never;
      /** Total number of pages. Omit when only previous/next availability is known. Required with `buildHref`. */
      totalPages?: number;
      /**
       * Called with the new page when a person moves to it. Not called when the parent sets
       * `currentPage`, and never in callback mode, where `onPrevious` and `onNext` report instead.
       * Not for the link modes.
       */
      onCurrentPageChange?: (page: number) => void;
      /**
       * Whether a previous page is available. When totalPages is unknown, defaults to currentPage > 1.
       * In callback mode (`onPrevious` or `onNext` given) Previous is enabled only when `onPrevious` is
       * given and this is true. Not for the link modes.
       */
      hasPreviousPage?: boolean;
      /**
       * Whether a next page is available. When totalPages is unknown, defaults to false. In callback
       * mode (`onPrevious` or `onNext` given) Next is enabled only when `onNext` is given and this is
       * true. Not for the link modes.
       * @default false
       */
      hasNextPage?: boolean;
      /**
       * Called when the user asks for the previous page. Giving this or `onNext` puts the component
       * in callback mode: `currentPage` is never changed by the component, Previous is enabled when
       * this is given and `hasPreviousPage` is true, and no page-number buttons render. Keep the offset
       * or cursor in the caller. Not for the link modes.
       */
      onPrevious?: () => void;
      /**
       * Called when the user asks for the next page. Giving this or `onPrevious` puts the component
       * in callback mode: `currentPage` is never changed by the component, Next is enabled when this
       * is given and `hasNextPage` is true, and no page-number buttons render. When `totalPages` is given the
       * controls show "Page N of M". Not for the link modes.
       */
      onNext?: () => void;
    }
  | {
      /**
       * The URL of a page, from its number. It draws previous, next and every page number as links
       * and needs `totalPages`. Following a link is left to the browser or the application's router.
       */
      buildHref: (page: number) => string;
      totalPages: number;
      previousHref?: undefined;
      nextHref?: undefined;
      onCurrentPageChange?: undefined;
      hasPreviousPage?: undefined;
      hasNextPage?: undefined;
      onPrevious?: undefined;
      onNext?: undefined;
    }
  | {
      buildHref?: undefined;
      /**
       * The URL of the previous page, for a caller that has cursors. Passing this or `nextHref`,
       * even as `undefined`, draws previous and next as links with no page numbers; a missing URL
       * leaves that step unavailable.
       */
      previousHref?: string | undefined;
      /** The URL of the next page, for a caller that has cursors. See `previousHref`. */
      nextHref?: string | undefined;
      totalPages?: number;
      onCurrentPageChange?: undefined;
      hasPreviousPage?: undefined;
      hasNextPage?: undefined;
      onPrevious?: undefined;
      onNext?: undefined;
    };

export type PaginationProps = SharedHtmlAttributes &
  DataAttributes & {
    /**
     * Current page number (1-indexed). Bindable in button mode; the link modes never change it. In
     * callback mode and with cursor links it only feeds the "Page N of M" label, so cursor paging can
     * omit it.
     * @default 1
     */
    currentPage?: number;
    /** Optional total record count; formatted with formatNumber when provided. */
    totalCount?: number;
    /**
     * Formats the `totalCount` text in place of the default "N results". Receives the raw count,
     * so format it with your own locale rules.
     */
    countLabel?: (count: number) => string;
    /** Custom class merged with `.cinder-pagination`. */
    class?: string;
  } & PaginationMode;
