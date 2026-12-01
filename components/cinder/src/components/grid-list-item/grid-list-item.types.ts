import type { Snippet } from 'svelte';
import type { HTMLAnchorAttributes, HTMLAttributes } from 'svelte/elements';
type LiEventAttribute = Extract<keyof HTMLAttributes<HTMLLIElement>, `on${string}`>;
type GridListItemBase = Omit<
  HTMLAttributes<HTMLLIElement>,
  'title' | 'class' | 'role' | 'tabindex' | LiEventAttribute
> & {
  /** Additional class merged onto the `.cinder-grid-list__item` root element. */
  class?: string;
  /**
   * Draws a checkbox in the card's corner, named by the `title`, so the item can be selected.
   * A press on the checkbox toggles selection and never follows `href`. The checkbox shows on
   * hover, on focus, under a coarse pointer, and on every item while any item in the list is
   * selected.
   * @default false
   */
  selectable?: boolean;
  /**
   * Bindable selection state. Applies only when `selectable`. A selected item sets
   * `data-cinder-selected` and draws its outline.
   * @default false
   */
  selected?: boolean;
  /** Called with the new state after the checkbox toggles. */
  onSelectedChange?: (selected: boolean) => void;
  /**
   * Marks an item that wants attention, such as one just uploaded: sets `data-cinder-highlighted`
   * and draws the border in the accent color. Color is never the only signal, so pair it with
   * text or a `Badge`. A selected item's outline wins over the highlight.
   * @default false
   */
  highlighted?: boolean;
  /**
   * Runs the `image` slot to the card's left, right and top edges, with the card's radius on its
   * top corners, instead of insetting it by the card's padding. Sets `data-cinder-media-bleed`.
   * Title, subtitle, meta and actions keep their padding.
   * @default false
   */
  mediaBleed?: boolean;
  /**
   * Clamps the `subtitle` to this many lines (a positive integer) and ends it with an ellipsis, so
   * cards in one row keep one height. Sets `data-cinder-subtitle-lines` and
   * `--cinder-grid-list-subtitle-lines` on the subtitle wrapper. The full text stays in the DOM,
   * so assistive technology reads all of it. Unset, or anything but a positive integer, leaves
   * the subtitle unclamped.
   */
  subtitleLines?: number;
  /** Optional image region (avatar, thumbnail). */
  image?: Snippet;
  /** Primary label. Provides the accessible name for the stretched link when `href` is set. */
  title?: Snippet;
  /** Secondary description. */
  subtitle?: Snippet;
  /** Tertiary metadata (badges, supplementary text). */
  meta?: Snippet;
  /**
   * Action buttons. This wrapper is lifted above the stretched-link overlay
   * via `position: relative; z-index: 1` so buttons remain clickable.
   */
  actions?: Snippet;
};
/** Non-linkified item — no stretched-link overlay. */
type GridListItemStatic = GridListItemBase & {
  href?: never;
  target?: never;
  rel?: never;
};
/**
 * Linkified item — `title` becomes a stretched link covering the entire card
 * via a pseudo-element overlay. Only `actions` (and descendants marked with
 * `data-cinder-stretched-link-escape`) remain pointer-operable above the overlay.
 *
 * `title` is required when `href` is set: it provides the accessible name for
 * the stretched-link anchor. An item with `href` but no `title` would render a
 * pseudo-element overlay with no reachable `<a>` and no accessible name.
 */
type GridListItemLinked = GridListItemBase & {
  /** Destination URL. When set, the `title` snippet is rendered as a stretched `<a>` anchor covering the entire tile. */
  href: string;
  /** Required when href is set — provides the accessible name for the anchor. */
  title: Snippet;
  /**
   * When `target` matches `"_blank"` (case-insensitive), the component
   * automatically composes `rel="noopener noreferrer"` with any
   * consumer-supplied `rel` tokens to prevent reverse-tabnapping.
   */
  target?: HTMLAnchorAttributes['target'];
  /** `rel` attribute forwarded to the stretched-link anchor; `noopener noreferrer` is merged automatically when `target="_blank"`. */
  rel?: HTMLAnchorAttributes['rel'];
};
export type GridListItemProps = GridListItemStatic | GridListItemLinked;
