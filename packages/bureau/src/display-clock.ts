import type { RuntimeClock, RuntimeServices } from '@lostgradient/lifecycle';

/**
 * The clocks of a Bureau (COR-3319). `shownClock` is the one a stamp a chat shows, and whatever
 * compares one, reads: the host's display clock, or the runtime's without one. `approvalNow` is the
 * display clock for a toolbox to sign on, and `undefined` without one, so the toolbox keeps its own.
 * Everything else reads `runtime.clock`. `BureauOptions.displayClock` names the messages a chat shows
 * that are not stamped on `shownClock`.
 */
export function bureauClocks(
  displayClock: RuntimeClock | undefined,
  runtime: RuntimeServices,
): {
  readonly displayClock: RuntimeClock | undefined;
  readonly shownClock: RuntimeClock;
  readonly approvalNow: (() => number) | undefined;
  readonly savedAsks: SavedAsks;
} {
  return {
    displayClock,
    shownClock: displayClock ?? runtime.clock,
    approvalNow: displayClock?.now,
    savedAsks: createSavedAsks(displayClock, runtime.clock),
  };
}

/**
 * When the approvals restored from a saved chat were asked: the time the chat was last saved, which
 * is all that is stored of it.
 */
export interface SavedAsks {
  /** That time on the runtime's clock, the one every review inside the Bureau is held on. */
  askedAt(session: { readonly id: string; readonly updatedAt: string }): number;
  /** The time the chat was saved with, for a review {@link SavedAsks.askedAt} gave its time to. */
  savedAt(review: {
    readonly sessionId?: string | undefined;
    readonly requestedAt: number;
  }): number | undefined;
}

/**
 * A chat's `updatedAt` is written on the display clock when the Bureau has one, so it is as long
 * before the runtime's now as it is before the display clock's. That is worked out once for a saved
 * chat: the runtime's clock runs on, and its approval's audit entry and record must hold one time.
 */
function createSavedAsks(
  displayClock: RuntimeClock | undefined,
  runtimeClock: RuntimeClock,
): SavedAsks {
  const askedAtBySave = new Map<string, number>();
  const savedAtByAsk = new Map<string, number>();
  return {
    askedAt: ({ id, updatedAt }) => {
      const now = runtimeClock.now();
      const savedAt = Date.parse(updatedAt) || now;
      if (displayClock === undefined) return savedAt;
      const save = JSON.stringify([id, updatedAt]);
      const known = askedAtBySave.get(save);
      if (known !== undefined) return known;
      const askedAt = now - Math.max(0, displayClock.now() - savedAt);
      askedAtBySave.set(save, askedAt);
      savedAtByAsk.set(JSON.stringify([id, askedAt]), savedAt);
      return askedAt;
    },
    savedAt: ({ sessionId, requestedAt }) =>
      savedAtByAsk.get(JSON.stringify([sessionId, requestedAt])),
  };
}

/**
 * A stored time as a chat shows it: the time itself, or the display clock's reading for one that
 * lies past it, which is one the runtime's clock wrote while the display clock stood still.
 */
export function shownTime(at: number, displayClock: RuntimeClock | undefined): number {
  return displayClock === undefined ? at : Math.min(at, displayClock.now());
}

/**
 * What a conversation the Bureau loads outside a run is built with. These stamp the messages
 * appended to them on the process's own clock, whatever `BureauOptions.runtime` says, and still do:
 * only a host that gave a display clock changes it (COR-3319).
 */
export function displayedConversation(
  displayClock: RuntimeClock | undefined,
): { readonly now: () => string } | undefined {
  return displayClock === undefined ? undefined : { now: () => displayClock.nowISO() };
}
