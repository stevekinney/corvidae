import type { Snippet } from 'svelte';
import type { HTMLAnchorAttributes } from 'svelte/elements';

export type LinkUnderline = 'always' | 'hover' | 'none';
export type LinkColor = 'primary' | 'inherit';
/**
 * The form of a link: `inline` sits in running text at the text's own size, and `more` is the
 * quiet way out of a section or an empty row to the page that holds the rest ("Open Reviews ›").
 */
export type LinkVariant = 'inline' | 'more';

/**
 * Props for the Link component.
 *
 * Link is an inline text link for use within body text and prose content.
 * For page navigation links in sidebars or nav bars, use NavigationItem instead.
 *
 * When `disabled` is true, the component renders a `<span aria-disabled="true">` instead
 * of an `<a>` — the href is never emitted, pointer-events are disabled, and the element
 * carries `aria-disabled` for assistive technology.
 *
 * When `external` is true, `target="_blank"` and `rel="noopener noreferrer"` are merged
 * with any consumer-supplied `target` and `rel` values (consumer values are kept unless
 * the component needs to add to them).
 */
export type LinkProps = Omit<HTMLAnchorAttributes, 'class' | 'href' | 'target' | 'rel'> & {
  /**
   * The URL the link points to. Optional ONLY because a `disabled` link renders a
   * `<span>` with no href. For any enabled (non-disabled) link you must provide it —
   * an `<a>` without `href` is not keyboard-focusable and is not exposed as a link to
   * assistive technology, so an enabled Link without `href` is a bug, not a feature.
   */
  href?: string;
  /**
   * Controls text-decoration behavior.
   * - `'always'` — underline is always visible (default).
   * - `'hover'` — underline appears on hover and focus, for a link whose position or chevron already
   *   marks it as one; the default of the `more` variant.
   * - `'none'` — underline is never shown. Use it only where the surrounding layout (a card, a
   *   tag) is the cue; colour alone does not mark a link.
   * @default "always" ("hover" for `variant="more"`)
   */
  underline?: LinkUnderline;
  /**
   * Controls the link color.
   * - `'primary'` — uses the accent/primary color token.
   * - `'inherit'` — inherits the surrounding text color.
   * @default "primary"
   */
  color?: LinkColor;
  /**
   * The link's form.
   * - `'inline'` — a link in running text, at the text's own size and weight.
   * - `'more'` — a link out to the page that holds the rest, such as "Open Reviews" beside a
   *   section's title or at the end of an empty row: small regular text with a chevron after it,
   *   on one line, and a 44px hit area under a coarse pointer that takes no layout.
   * @default "inline"
   */
  variant?: LinkVariant;
  /**
   * Extends the hit area of a link that stands alone on one line, such as a table cell
   * or description value, without adding padding. Leave it off for prose links that can
   * wrap. The `more` variant already includes a larger hit area.
   * @default false
   */
  touchTarget?: boolean;
  /**
   * When true, automatically adds `target="_blank"` and merges `rel="noopener noreferrer"`
   * with any consumer-supplied `rel`. Consumer-supplied `target` is preserved if provided.
   * @default false
   */
  external?: boolean;
  /**
   * What screen readers hear after the words of an `external` link that opens a new tab. Pass it to
   * translate it.
   * @default '(opens in a new tab)'
   */
  newTabLabel?: string;
  /**
   * When true, renders a `<span aria-disabled="true">` instead of `<a>`. The href is not
   * emitted and pointer-events are disabled. Use to show a link that is contextually
   * unavailable without removing it from the visual layout.
   * @default false
   */
  disabled?: boolean;
  /** Forwarded to the rendered `<a>`. `external` supplies `"_blank"` only when no target is given. */
  target?: HTMLAnchorAttributes['target'];
  /**
   * Forwarded to the rendered `<a>`. `"noopener noreferrer"` is merged in whenever the link
   * opens in a new tab — `external` is true OR the resolved target is `"_blank"`
   * (case-insensitive) — and the whole value is de-duplicated case-insensitively.
   */
  rel?: HTMLAnchorAttributes['rel'];
  /** Additional class names merged with `.cinder-link`. */
  class?: string;
  /** The link text or composed content. Required. */
  children: Snippet;
};
