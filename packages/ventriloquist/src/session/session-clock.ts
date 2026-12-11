/** Cancels a scheduled callback. Calling it after the callback ran, or twice, does nothing. */
export type CancelTimer = () => void;

/**
 * The only source of time the session core uses. Every deadline (input acknowledgement, liveness,
 * drain and cleanup) is a one-shot relative timer, so a host or a test supplies this one method
 * and nothing in the core reads a wall clock. The neutral program has no timer globals, which is
 * why the clock is injected rather than assumed. `now` is the one reading the core takes, for the
 * time a session has run (RES-4, RES-5): milliseconds on any monotonic scale, whose differences are
 * the elapsed time.
 */
export interface SessionClock {
  schedule(callback: () => void, delayMilliseconds: number): CancelTimer;
  /** The current time in milliseconds on a monotonic scale. Only differences between readings mean anything. */
  now(): number;
}

/**
 * The longest delay a single timer is asked for. `setTimeout` keeps its delay in a signed 32-bit
 * integer and treats anything above this (about 24.8 days) as 1 millisecond, so a longer wait is
 * made in steps of at most this much.
 */
export const MAXIMUM_TIMER_DELAY_MILLISECONDS = 2_147_483_647;

type TimerGlobals = {
  setTimeout(callback: () => void, delayMilliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
  performance?: { now(): number };
};

/** A clock backed by the host's timers, for production use. Tests inject a manual clock instead. */
export const systemClock: SessionClock = {
  schedule(callback, delayMilliseconds) {
    const timers = globalThis as unknown as TimerGlobals;
    const handle = timers.setTimeout(callback, delayMilliseconds);
    return () => timers.clearTimeout(handle);
  },
  now() {
    const host = globalThis as unknown as TimerGlobals;
    return host.performance?.now() ?? Date.now();
  },
};
