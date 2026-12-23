/** What every entry does to a host's text and times before showing them. */

/** Directional marks, overrides and isolates, which reorder the text around them. */
const directionalControls = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Text for a place that cannot isolate direction, such as `aria-label` or `title`. Anything that
 * is not text reads as empty.
 */
export function plainText(value: unknown): string {
  return typeof value === 'string' ? value.replace(directionalControls, '').trim() : '';
}

/** `value` when a date can hold it, otherwise `undefined`. */
export function instant(value: unknown): number | undefined {
  return typeof value === 'number' && !Number.isNaN(new Date(value).getTime()) ? value : undefined;
}

/** `entries` without the holes a host's list may have; anything that is not a list is empty. */
export function present<Entry>(entries: readonly Entry[] | undefined): Entry[] {
  return Array.isArray(entries)
    ? (entries as readonly Entry[]).filter((entry) => typeof entry === 'object' && entry !== null)
    : [];
}
