import type { Snippet } from 'svelte';
/** Heading level for the rendered section title. Sections nest, so this is
 *  the consumer's responsibility — there is no sensible global default beyond
 *  `2`, which suits a single-level section inside an `<h1>` page.
 *
 *  Deeper levels (`5`, `6`) are intentionally excluded: this primitive targets
 *  top-level section headers in page bodies, and very deep nesting usually
 *  signals a structural problem. Expand the union additively if needed later. */
export type SectionHeadingLevel = 1 | 2 | 3 | 4;
export type SectionHeadingProps = {
  /** Section title text. Rendered inside the dynamic heading element. */
  title: string;
  /** Optional supporting description. Supplementary body text, not a heading
   *  subtitle — rendered after the heading but outside `<hgroup>`. */
  description?: string;
  /** Heading level for the title element. Defaults to `2`. The correct level
   *  relative to the surrounding document outline is the consumer's responsibility.
   *  Level `1` is the page's own title and is set at the page-title size, as a PageHeader's is. */
  level?: SectionHeadingLevel;
  /** Additional class names merged onto the root `<div>`. */
  class?: string;
  /** Optional small sentence-case "eyebrow" label. When present, the label is
   *  rendered as a `<p>` inside an `<hgroup>` that also contains the heading.
   *
   *  The `<hgroup>` content model only permits `<p>` elements plus one
   *  heading element, so the snippet **must render phrasing content only** —
   *  plain text, `<span>`, `<strong>`, `<em>`, `<a>`, icons, etc. Do not
   *  render block elements (`<div>`, `<nav>`, `<button>` wrappers, additional
   *  headings) into this snippet; doing so produces invalid HTML inside
   *  `<hgroup>`. */
  label?: Snippet;
  /** Optional trailing actions (buttons, menus). Rendered on the same row
   *  as the title at wide viewports. */
  actions?: Snippet;
  /** Optional tablist. When both `actions` and `tabs` are present, `tabs`
   *  sits on a second row inside the shared root container. */
  tabs?: Snippet;
  /** Short status text shown as a neutral Badge right after the title, such as "10/20 seats". It
   *  describes the section, so keep it to a few words. It renders inside the heading element and
   *  is read together with the title as part of the heading text ("Seats 10/20 seats"). Empty or
   *  whitespace-only text renders nothing. */
  badge?: string;
};
