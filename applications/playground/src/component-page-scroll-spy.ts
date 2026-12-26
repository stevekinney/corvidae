/**
 * Pure scroll-spy helpers for the component documentation page.
 *
 * The active-section calculation is split out from the Svelte component so it
 * can be unit-tested without a real layout: feed it section offsets and the
 * scroll position, assert which section id is active. The component only wires
 * the listener and supplies `getBoundingClientRect`-derived numbers.
 */

/** A section's id paired with its top offset from the top of the document. */
export type SectionOffset = {
  id: string;
  /** Distance from the document top to the section's top edge, in pixels. */
  top: number;
};

/** How far down the screen a reader is taken to be reading, as a share of its height. */
const READING_LINE = 1 / 3;

/**
 * Determine which section a reader is in at the current scroll position.
 *
 * A section is current once its top passes the reading line, a third of the way down the screen, so
 * a tab never names a section that has all but left. The last sections of a page can be too short to
 * reach that line, so over the last screen of scrolling the line slides to the bottom of the screen:
 * each of them gets its turn, and the last one is current at the end of the page.
 *
 * @param sections - Section offsets in document order.
 * @param scrollY - Current vertical scroll position (`window.scrollY`).
 * @param viewportHeight - Visible viewport height (`window.innerHeight`).
 * @param documentHeight - Full scrollable document height (`body.scrollHeight`).
 * @returns The id of the current section, or `null` when `sections` is empty.
 */
export function computeActiveSection(
  sections: SectionOffset[],
  scrollY: number,
  viewportHeight: number,
  documentHeight: number,
): string | null {
  if (sections.length === 0) return null;

  const range = Math.max(0, documentHeight - viewportHeight);
  // The scrolling over which the line slides: the last screen, or all of a page shorter than two.
  const slide = Math.min(range, viewportHeight);
  const remaining = Math.max(0, range - scrollY);
  const slid = slide === 0 ? 0 : 1 - Math.min(1, remaining / slide);
  const line = scrollY + viewportHeight * (READING_LINE + (1 - READING_LINE) * slid);

  let active = sections[0]!.id;
  for (const section of sections) {
    if (section.top <= line) active = section.id;
  }
  return active;
}
