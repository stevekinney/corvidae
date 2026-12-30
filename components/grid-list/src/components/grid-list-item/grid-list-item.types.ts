import type { Snippet } from 'svelte';
import type { HTMLAnchorAttributes, HTMLAttributes } from 'svelte/elements';
/** The most lines a card's subtitle takes before it ends in an ellipsis. */
type GridListItemLines = 1 | 2;
/** The `aria-current` values a card's link can carry. */
type GridListItemCurrent = 'page' | 'step' | 'location' | 'date' | 'time' | 'true';
type LiEventAttribute = Extract<keyof HTMLAttributes<HTMLLIElement>, `on${string}`>;
type GridListItemBase = Omit<
  HTMLAttributes<HTMLLIElement>,
  'title' | 'class' | 'role' | 'tabindex' | LiEventAttribute
> & {
  /** Additional class merged onto the `.cinder-grid-list__item` root element. */
  class?: string;
  /**
   * Draws a checkbox on the card, named "Select" and the `title`, so the item can be selected. It
   * sits in the image's top corner, or beside the title when there is no image. A press on the
   * checkbox toggles selection and never follows `href`. The checkbox is always visible, so a
   * selectable card never shows a blank gutter.
   * @default false
   */
  selectable?: boolean;
  /**
   * The word before the title in the selection checkbox's accessible name, so the box is named
   * "Select Sunrise" and not "Sunrise", which is the link's name. Translate it for another
   * language.
   * @default 'Select'
   */
  selectLabel?: string;
  /**
   * Bindable selection state. Applies only when `selectable`. A selected item sets
   * `data-cinder-selected` and draws its outline.
   * @default false
   */
  selected?: boolean;
  /** Return the final selection state before the checkbox writes it. Omit the return to accept the proposal. */
  onSelectedChangeRequest?: (selected: boolean) => boolean | void;
  /** Called with the new state after the checkbox toggles. */
  onSelectedChange?: (selected: boolean) => void;
  /**
   * Marks an item that wants attention, such as one just uploaded: sets `data-cinder-highlighted`
   * and draws the border in the accent color with a solid accent bar across the card's top edge,
   * so the mark is a shape as well as a color. Say why the item stands out in text or a `Badge`.
   * A selected item's outline wins over the highlight.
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
   * The most lines the `subtitle` takes, at every width, before it ends in an ellipsis. It caps
   * how tall a card can grow, so a long subtitle cannot stretch one card far past its neighbours;
   * it does not give every card one height. Sets `data-cinder-subtitle-lines` and
   * `--cinder-grid-list-subtitle-lines` on the subtitle wrapper. The full text stays in the DOM,
   * so assistive technology reads all of it; pass `subtitleTooltip` so a pointer can read what the
   * clamp cut. Left unset, the subtitle wraps unclamped.
   */
  subtitleLines?: GridListItemLines;
  /**
   * The subtitle's full text, drawn as the card's one native tooltip. The tooltip is on the card
   * rather than on the subtitle, so a pointer reads it anywhere on a linked card, where the link's
   * cover lies over the subtitle.
   */
  subtitleTooltip?: string;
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
  current?: never;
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
  /**
   * Marks the one card whose item is being viewed. Sets `aria-current` on the card's link, `"true"`
   * for `true` or the value given, sets `data-cinder-current` on the card and draws an accent
   * outline. It is not selection: it draws no checkbox, and a card that is also `selected` keeps its
   * tinted fill and has a thicker outline.
   * @default false
   */
  current?: boolean | GridListItemCurrent;
};
export type GridListItemProps = GridListItemStatic | GridListItemLinked;
