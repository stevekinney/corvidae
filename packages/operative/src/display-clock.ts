/**
 * The display clock (COR-3319): the clock of the times a person reads, apart from the one that
 * decides anything.
 *
 * `RuntimeServices.clock` stamps every record and measures every lease, claim, timer, backoff and
 * deadline. A host that makes screenshots needs its shown times to be the same on every boot, and
 * holding that clock still would stop the leases and timers with it. A display clock is named
 * beside the runtime instead, and only what a person reads takes it. Omitted, nothing changes: each
 * stamp reads the clock it always read.
 *
 * Two rules keep the two clocks apart. Nothing that decides ownership or waits on time reads the
 * display clock, and whatever compares a stamp made on it compares it with the same clock.
 *
 * @module display-clock
 */
import {
  createDefaultRuntimeServices,
  type RuntimeClock,
  type RuntimeServices,
} from '@lostgradient/lifecycle';

/** The clocks a run is given. */
export interface RunClocks {
  readonly runtime?: RuntimeServices | undefined;
  readonly displayClock?: RuntimeClock | undefined;
}

/**
 * What a run's conversation is built with: the run's runtime, with its messages stamped on the
 * display clock when the run has one. A parked durable run does not use it for the rows it appends as
 * it continues (`durable/run-workflow-park.ts`), so those are stamped on the runtime's clock.
 */
export function runConversationEnvironment(clocks: RunClocks): {
  readonly runtime: RuntimeServices;
  readonly now?: () => string;
} {
  const { displayClock } = clocks;
  return {
    runtime: clocks.runtime ?? createDefaultRuntimeServices(),
    ...(displayClock === undefined ? {} : { now: () => displayClock.nowISO() }),
  };
}

/**
 * How far past the display clock's reading a stamp issued while it stood still may lie: such stamps
 * are one millisecond apart, so this is sixty thousand of them, and it is under the minute a
 * listing shows.
 */
const HELD_STAMP_WINDOW_MILLISECONDS = 60_000;

/**
 * The next `updatedAt` on a display clock that may be standing still. Records are listed by this
 * time, and two of the same time by their ids, which say nothing about which came first. So a stamp
 * the clock would repeat is one millisecond later than the newest already issued at that reading,
 * read from the stored stamps themselves: the order holds after a restart, and no stored field is
 * added for it.
 */
export function nextDisplayStamp(displayClock: RuntimeClock, issued: Iterable<string>): string {
  const now = displayClock.now();
  let next = now;
  for (const stamp of issued) {
    const at = Date.parse(stamp);
    if (at >= next && at < now + HELD_STAMP_WINDOW_MILLISECONDS) next = at + 1;
  }
  return new Date(next).toISOString();
}
