/**
 * The pending reviews of a Bureau with a display clock (COR-3319).
 *
 * Inside the Bureau every review is asked, aged, audited and recorded on the runtime's clock, so an
 * audit entry and the resolved review beside it hold the same time. A pending review is what a chat
 * shows, so its time is put on the display clock here, where it leaves the Bureau, for every kind of
 * review alike: a list of them then sorts by times of one clock. Nothing converted here is stored.
 */
import type { CompletableEventTarget, RuntimeClock } from '@lostgradient/lifecycle';

import type { BureauReviews, PendingReview } from '../bureau-types/reviews';
import { type SavedAsks, shownTime } from '../display-clock';
import {
  type BureauEventMap,
  ReviewApprovedEvent,
  ReviewCanceledEvent,
  ReviewDeniedEvent,
  ReviewExpiredEvent,
  ReviewRejectedEvent,
  ReviewRequestedEvent,
  ReviewRevokedEvent,
} from '../events';

/** Both clocks when a review was announced, and the display time it was given then. */
type Asked = {
  readonly shownAt: number;
  readonly displayNow: number;
  readonly runtimeNow: number;
};

/** What ends a review. A superseded approval waits on under its id, and is not announced again. */
const CLOSED = [
  ReviewApprovedEvent,
  ReviewCanceledEvent,
  ReviewDeniedEvent,
  ReviewExpiredEvent,
  ReviewRejectedEvent,
  ReviewRevokedEvent,
] as const;

/** Reviews asked at one held reading are a millisecond apart, all inside the minute a page shows. */
const HELD_MINUTE_MILLISECONDS = 60_000;

/** `reviews` with each pending one's time on `displayClock`; `reviews` itself without one. */
export function displayReviews(
  reviews: BureauReviews,
  events: Pick<CompletableEventTarget<BureauEventMap>, 'addEventListener'>,
  runtimeClock: RuntimeClock,
  clocks: { readonly displayClock: RuntimeClock | undefined; readonly savedAsks: SavedAsks },
): BureauReviews {
  const { displayClock, savedAsks } = clocks;
  if (displayClock === undefined) return reviews;
  const asked = new Map<string, Asked>();
  let latest = Number.NEGATIVE_INFINITY;
  events.addEventListener(ReviewRequestedEvent.type, ({ reviewId }) => {
    const displayNow = displayClock.now();
    latest =
      latest >= displayNow && latest < displayNow + HELD_MINUTE_MILLISECONDS
        ? latest + 1
        : displayNow;
    asked.set(reviewId, { shownAt: latest, displayNow, runtimeNow: runtimeClock.now() });
  });
  for (const { type } of CLOSED) {
    events.addEventListener(type, ({ reviewId }) => asked.delete(reviewId));
  }

  function shown<Review extends PendingReview>(review: Review): Review {
    if (review.status !== 'pending') return review;
    const now = displayClock!.now();
    const { shownAt, displayNow, runtimeNow } = asked.get(review.id) ?? {
      shownAt: now,
      displayNow: now,
      runtimeNow: runtimeClock.now(),
    };
    // An approval restored from a saved chat has the time that chat shows. Any other review asked
    // before the display clock stopped keeps its own time, and one asked since, or on a runtime the
    // display clock is ahead of, has the time it was given.
    const savedAt = savedAsks.savedAt(review);
    const keepsItsOwn = runtimeNow >= displayNow && review.requestedAt < displayNow;
    const requestedAt =
      savedAt === undefined
        ? keepsItsOwn
          ? review.requestedAt
          : shownAt
        : shownTime(savedAt, displayClock);
    return { ...review, requestedAt, ageMilliseconds: Math.max(0, now - requestedAt) };
  }

  return {
    ...reviews,
    list: () => reviews.list().map(shown),
    listPending: async () => {
      const pending = await reviews.listPending();
      return pending.map(shown);
    },
    pendingOf: async (taskId) => {
      const pending = await reviews.pendingOf(taskId);
      return pending.map(shown);
    },
    get: async (id) => {
      const review = await reviews.get(id);
      return review === undefined ? undefined : shown(review);
    },
  };
}
