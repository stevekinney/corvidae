/**
 * What the context meter says about a window: how much of it the next prompt fills, and how worried
 * to look about it. The numbers are the host's; this only turns them into a fraction and a tone, so
 * the bar and its breakdown agree.
 *
 * @module
 */

/** How full the window is, for the color of the meter. */
export type ChatWindowTone = 'normal' | 'warning' | 'danger' | 'unknown';

/** From this share of the window, the meter warns. */
export const WINDOW_WARNING_FRACTION = 0.7;
/** From this share of the window, the meter says the window is nearly full. */
export const WINDOW_DANGER_FRACTION = 0.9;

/** The share of the window a report fills. */
export type ChatWindowUse = {
  /** The tokens the next prompt would send, estimated. */
  readonly used: number;
  /** The window, `null` when the model is not known. */
  readonly max: number | null;
  /** The share filled, in whole percent and uncapped; `null` when the window is not known. */
  readonly percent: number | null;
  /** The share to draw, from 0 to 1; `0` when the window is not known. */
  readonly drawn: number;
  /** Meter tone derived from the used share, or unknown when the limit is unavailable. */
  readonly tone: ChatWindowTone;
};

/** What `usedTokens` fills of a window of `maxTokens`; a window of `null` or `0` is not known. */
export function windowUse(usedTokens: number, maxTokens: number | null): ChatWindowUse {
  if (maxTokens === null || maxTokens === 0) {
    return { used: usedTokens, max: null, percent: null, drawn: 0, tone: 'unknown' };
  }
  const fraction = usedTokens / maxTokens;
  return {
    used: usedTokens,
    max: maxTokens,
    percent: Math.round(fraction * 100),
    drawn: Math.min(1, fraction),
    tone:
      fraction >= WINDOW_DANGER_FRACTION
        ? 'danger'
        : fraction >= WINDOW_WARNING_FRACTION
          ? 'warning'
          : 'normal',
  };
}

/** One part of the segmented bar: a category, or the capacity still free. */
export type ChatWindowPart = {
  /** The category's id; `free` for the capacity still free. */
  readonly id: string;
  readonly label: string;
  readonly tokens: number;
  /** The share of the window (of the estimate when the window is not known), in whole percent. */
  readonly percent: number;
  /** Which of Cinder's chart series colours the part takes, from 1; `null` for free capacity. */
  readonly series: number | null;
};

/** How many chart series colours Cinder has; a ninth category starts over from the first. */
const SERIES_COUNT = 8;

/**
 * The parts of the bar, in the order given and then free capacity (the window less the estimate,
 * never below zero). A window not known has no free part, and the shares are of the estimate.
 */
export function windowParts(
  categories: readonly { readonly id: string; readonly label: string; readonly tokens: number }[],
  usedTokens: number,
  maxTokens: number | null,
  freeLabel: string,
): readonly ChatWindowPart[] {
  const known = maxTokens !== null && maxTokens > 0;
  const whole = known ? Math.max(maxTokens, usedTokens) : Math.max(usedTokens, 1);
  const percentOf = (tokens: number): number => Math.round((tokens / whole) * 100);
  const parts: ChatWindowPart[] = categories.map((category, index) => ({
    id: category.id,
    label: category.label,
    tokens: category.tokens,
    percent: percentOf(category.tokens),
    series: (index % SERIES_COUNT) + 1,
  }));
  if (known) {
    const free = Math.max(0, maxTokens - usedTokens);
    parts.push({
      id: 'free',
      label: freeLabel,
      tokens: free,
      percent: percentOf(free),
      series: null,
    });
  }
  return parts;
}

const NUMBER = new Intl.NumberFormat('en-US');

/** A token count with thousands separators. */
export function formatTokens(tokens: number): string {
  return NUMBER.format(tokens);
}

/** A token count as a short number for a tooltip: `76K` for 75,800, and the plain count below 1,000. */
export function formatCompactTokens(tokens: number): string {
  return tokens < 1000 ? NUMBER.format(tokens) : `${NUMBER.format(Math.round(tokens / 1000))}K`;
}
