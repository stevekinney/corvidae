import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';
/**
 * Visual + semantic variants for {@link Callout}.
 *
 * Matches `banner.svelte` so both components draw from the same semantic
 * tokens (`--cinder-status-info-solid`, `--cinder-status-success-solid`, `--cinder-status-warning-solid`,
 * `--cinder-status-danger-solid`). `alert.svelte` uses `error` instead of `danger`;
 * that divergence is tracked in `banner.a11y.md`.
 *
 * `'neutral'` is the default: a note that is not a status, drawn as the same card as every tone
 * (a sunken fill, a hairline, the shared inset), for explaining a state, such as why a goal
 * ended. The status variants are tinted, so keep them for a warning or a
 * blocking condition, at most one tinted box on a screen; a caller that wants the old tinted
 * default passes `variant="info"`.
 */
export type CalloutVariant = 'neutral' | 'info' | 'success' | 'warning' | 'danger';
/**
 * Root semantics for {@link Callout}.
 *
 * - `'aside'` keeps the historical `<aside>` behavior and may expose a
 *   `complementary` landmark depending on where the callout is placed.
 * - `'note'` renders a static `<div role="note">` for explanatory notes that
 *   should not appear in landmark navigation.
 */
export type CalloutSemantic = 'aside' | 'note';
/** JSON-expressible component props. The runtime also accepts a title snippet. */
type CalloutSchemaProps = {
  /** Visual + semantic variant. Default `'neutral'`, a quiet note of an icon and muted text with no tint; the status variants are tinted, so keep them for a warning or a blocking condition. */
  variant?: CalloutVariant;
  /** Root semantics. Default `'aside'`; use `'note'` for static note semantics without a complementary landmark. */
  semantic?: CalloutSemantic;
  /**
   * Optional title rendered in a paragraph. In Svelte, a title snippet must emit phrasing content.
   * The string title or its plain-text equivalent names the root unless an ARIA label takes precedence.
   */
  title?: string;
  /** Plain text for a snippet title. Used as the accessible name after `aria-labelledby` and `aria-label`. */
  titleText?: string;
  /** Layout for the action slot. Default `'inline'`: one compact action at the trailing end of the message while it fits, wrapping under the message at its start edge when it cannot. `stacked` always puts the action under the message, at the trailing edge. `stacked-start` puts it under the message, at the leading edge, for a notice whose action is the next step and should lead. `beside` keeps one icon-only or one-word action at the trailing end of the message at every width, and the message wraps beside it, so a phone's callout is not made a row taller by a small button. `fit` is `inline` that keeps its action beside the message at every width, a phone's too, while both fit in one row, and drops it under the message, at the trailing edge, only when they cannot. */
  actionLayout?: 'stacked' | 'stacked-start' | 'inline' | 'beside' | 'fit';
  /** Accessible name of the dismiss button. Default `'Dismiss'`. */
  dismissLabel?: string;
  /** Extra classes appended to the root element. */
  class?: string;
};

/**
 * Props for the {@link Callout} component — an inline admonition block
 * for documentation and long-form content. See `callout.a11y.md` for
 * the full accessibility model.
 *
 * Callout is the static, prose-embedded sibling of:
 *
 * - `banner.svelte` — page-level, dismissible, `role="region"` landmark.
 * - `alert.svelte` — dynamic notification with `role="alert"` that
 *   announces to assistive tech when it appears or updates. Use that
 *   component when the message is added to the page in response to a
 *   user action and screen-reader users need to be notified.
 *
 * Callout is intentionally **not** a live region. It is static content
 * rendered as part of the document, analogous to Markdown admonitions
 * (note / tip / warning / danger). Use `semantic="note"` when the visual
 * surface should expose `role="note"` instead of an `<aside>`. The type omits
 * `role`, `aria-live`, `aria-atomic`, `aria-relevant`, and `aria-busy` from
 * the underlying `HTMLAttributes` so a consumer cannot silently turn a
 * callout into an alert/status live region or arbitrary landmark. The runtime
 * also scrubs those attributes from rest props for defense in depth — see
 * banner.svelte for the analogous pattern.
 *
 * The default root is `<aside>`. When placed directly inside `<body>`,
 * `<main>`, or another sectioning landmark, `<aside>` is exposed as a
 * `complementary` landmark; inside `<article>` or `<section>` the landmark
 * role is suppressed and the element behaves as generic sectioning content.
 * When the callout lands at landmark level, supply `title` (used as the
 * accessible name) or pass `aria-label` / `aria-labelledby` so the landmark
 * has a meaningful name.
 */
export type CalloutProps = Omit<
  HTMLAttributes<HTMLElement>,
  | 'children'
  | 'class'
  | 'title'
  | 'role'
  | 'aria-live'
  | 'aria-atomic'
  | 'aria-relevant'
  | 'aria-busy'
> &
  Omit<CalloutSchemaProps, 'title'> &
  (
    | { title?: string }
    | ({
        /** Title rendered in a paragraph. The snippet must emit phrasing content. */
        title: Snippet;
      } & ({ titleText: string } | { 'aria-label': string } | { 'aria-labelledby': string }))
  ) & {
    /**
     * Decorative icon rendered inside an `aria-hidden` wrapper.
     *
     * The icon is a second visual channel alongside variant color — it
     * helps satisfy WCAG 1.4.1 (Use of Color) by ensuring the variant is
     * conveyed by more than color alone. Every status variant (`info`,
     * `success`, `warning`, `danger`) draws its own glyph by default: pass a
     * snippet to draw another, or `false` to draw none. A `neutral` callout
     * draws an icon only when given one. The accessible meaning still
     * lives in `title` and/or `children`; the icon must not be the only
     * carrier of information.
     */
    icon?: Snippet | false;
    /**
     * Optional action rendered under the message, usually one `Link` or `Button`, such as "Open
     * attempt 5". Several actions sit in a row that wraps, and a button label never wraps. It is
     * interactive content, so it is the one part of a callout a person can act on; the callout
     * itself stays static.
     */
    action?: Snippet;
    /**
     * Optional progress line rendered under the message inside the content column, usually a small
     * `Progress`. It is decorative to the callout: give the Progress its own accessible name.
     */
    progress?: Snippet;
    /**
     * When set, a compact dismiss button renders at the trailing end and calls this on activation.
     * The callout stays static: the caller removes it.
     */
    onDismiss?: () => void;
    /** Callout body content. */
    children: Snippet;
  };
