/**
 * The smallest scale a covered section shrinks to, however deep the stack:
 * 14 pixel body text stays above 11 pixels.
 */
const smallestCoveredScale = 0.8;

/**
 * The scale a section settles at once the next section covers it. Each
 * section that will end up above it pulls both side edges in by one step, so
 * the covered edges step evenly. The step is `inset`, shrunk when the stack is
 * too deep for the width, so the deepest section lands exactly on the smallest
 * scale and every level stays distinct. The last section is never covered and
 * stays at full size.
 */
function coveredScale(index: number, count: number, inset: number, width: number): number {
  const depth = Math.max(0, count - 1 - index);
  if (depth === 0 || !(width > 0)) return 1;
  const deepest = count - 1;
  const step = Math.min(inset, (width * (1 - smallestCoveredScale)) / (2 * deepest));
  return 1 - (2 * step * depth) / width;
}

/**
 * How far the next section has risen over this one, from `0` (the next
 * section is still a full section away) to `1` (it is pinned on top).
 *
 * `separation` is how far the next section still has to rise before it pins,
 * and `distance` is how far it rises in all. Both are measured in the same
 * on-screen units, so a transformed ancestor scales them equally and the
 * ratio is unaffected.
 */
export function coverProgress(separation: number, distance: number): number {
  if (!(distance > 0)) return separation <= 0 ? 1 : 0;
  return Math.min(1, Math.max(0, 1 - separation / distance));
}

/** Where a section sits and how wide it is, in pixels, for working out its scale. */
export type SectionScaleInput = {
  index: number;
  count: number;
  /** How far each covered edge steps in per section above it. */
  inset: number;
  /** The section's unscaled width. */
  width: number;
  /** Cover progress from {@link coverProgress}. */
  progress: number;
};

/** The scale for a section at the given cover progress. */
export function sectionScale({ index, count, inset, width, progress }: SectionScaleInput): number {
  return 1 - (1 - coveredScale(index, count, inset, width)) * progress;
}

/**
 * Reads a CSS length given in `px` or `rem` as pixels; anything else gives
 * `fallback`. Custom properties compute to the authored length with every
 * `var()` substituted, so a spacing token arrives as, for example, `1rem`.
 */
export function readLength(value: string, rootFontSize: number, fallback: number): number {
  const match = /^\s*(-?\d*\.?\d+)(px|rem)\s*$/u.exec(value);
  if (!match) return fallback;
  const amount = Number(match[1]);
  return match[2] === 'rem' ? amount * rootFontSize : amount;
}
