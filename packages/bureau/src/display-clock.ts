import type { RuntimeClock, RuntimeServices } from '@lostgradient/lifecycle';

/**
 * The clocks of a Bureau (COR-3319). `shownClock` is the one a stamp a chat shows, and whatever
 * compares one, reads: the host's display clock, or the runtime's without one. `approvalNow` is the
 * display clock for a toolbox to sign on, and `undefined` without one, so the toolbox keeps its own.
 * Everything else reads `runtime.clock`.
 */
export function bureauClocks(
  displayClock: RuntimeClock | undefined,
  runtime: RuntimeServices,
): {
  readonly displayClock: RuntimeClock | undefined;
  readonly shownClock: RuntimeClock;
  readonly approvalNow: (() => number) | undefined;
} {
  return {
    displayClock,
    shownClock: displayClock ?? runtime.clock,
    approvalNow: displayClock?.now,
  };
}

/**
 * When a chat was last saved, on the runtime's clock: the time an approval restored from it was
 * asked. Its `updatedAt` is written on the display clock when the Bureau has one, so a reading ahead
 * of the runtime's is taken as the runtime's now (COR-3319).
 */
export function askedWhenSaved(
  updatedAt: string,
  clocks: {
    readonly displayClock: RuntimeClock | undefined;
    readonly runtimeServices: RuntimeServices;
  },
): number {
  const now = clocks.runtimeServices.clock.now();
  const savedAt = Date.parse(updatedAt) || now;
  return clocks.displayClock === undefined ? savedAt : Math.min(savedAt, now);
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
