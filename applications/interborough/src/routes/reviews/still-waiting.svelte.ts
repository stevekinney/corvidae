/**
 * The reviews that wait at this moment, wherever the waiting list is read: the Reviews page and its
 * Waiting count, the navigation's badge and Home. An approval whose time is up leaves all of them
 * then, whether or not the list has been read again.
 */
import { flushSync } from 'svelte';

import type { ListedReview } from '~/src/lib/bureau-reviews.ts';
import { deadlineOf, stillWaits } from './review-items.ts';

/** The longest delay a timer takes; a longer one would fire at once. */
const LONGEST_DELAY = 2 ** 31 - 1;

/**
 * `reviews` without those whose time is up, kept true while the component is on the page. Call it
 * while a component initializes, because it starts a clock.
 */
export function useStillWaiting(
  reviews: () => readonly ListedReview[] | undefined,
): () => readonly ListedReview[] | undefined {
  let turnedAt = $state(Date.now());
  const waiting = $derived.by(() => {
    // The clock turns only at a deadline, and a list read since is judged by the time it was read.
    const now = Math.max(turnedAt, Date.now());
    return reviews()?.filter((review) => stillWaits(review, now));
  });
  $effect(() => {
    const next = Math.min(...(waiting ?? []).map((review) => deadlineOf(review) ?? Infinity));
    if (next === Infinity) return;
    const delay = Math.min(Math.max(next - Date.now(), 0), LONGEST_DELAY);
    // Drawn at once, so an open review's own clock, due at the same moment, never reads one that left.
    // poll-reason: clock
    const clock = setTimeout(() => flushSync(() => (turnedAt = Date.now())), delay);
    return () => clearTimeout(clock);
  });
  return () => waiting;
}
