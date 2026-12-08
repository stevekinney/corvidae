/**
 * Whether the viewport is narrower than a desktop, which the Audit page reads to show a long value
 * whole and to stack its table over its detail. The phone reading in `~/src/lib/phone-viewport` is
 * the model; only the Audit page needs this width, so it lives beside the page.
 */
import { MediaQuery } from 'svelte/reactivity';

/** The width, in pixels, below which a table has too little room to cut a value short. */
export const COMPACT_BREAKPOINT = 1024;

let compactQuery: MediaQuery | undefined;
let compactQuerySource: typeof window.matchMedia | undefined;

/**
 * A reactive reading of whether the viewport is narrower than a desktop (under 1024px), a phone
 * included. A table that cuts a long value short with an ellipsis on a desktop shows it whole here,
 * because the cut is the only place the person can read it. Read as the phone's is: where
 * `matchMedia` is missing it reads `false`.
 */
export const compactViewport: { readonly current: boolean } = {
  get current() {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    if (compactQuery === undefined || compactQuerySource !== window.matchMedia) {
      compactQuery = new MediaQuery(`(width < ${String(COMPACT_BREAKPOINT)}px)`, false);
      compactQuerySource = window.matchMedia;
    }
    return compactQuery.current;
  },
};
