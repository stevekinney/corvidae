/**
 * The end-to-end server's `Date`, moved to the capture clock for the whole process during a
 * design-review capture (COR-3319). The hosts stamp what the Chat shows (a message, an approval, a
 * reply, a step) through several clocks: the host's runtime, and the real-globals defaults that
 * Conversationalist and the Operative runners fall back to when no runtime reaches them. Passing a
 * runtime to the host left those defaults on the wall clock, so one transcript read "Today 10:44 AM"
 * beside "Dec 21, 2:29 PM" and a day divider fell in the middle of it. Moving `Date` itself puts
 * every one of them on one clock.
 *
 * The clock starts a lead before the sample world's "now" and runs on in real time: a lease or a
 * deadline that compares two readings still lapses when it should. Outside a capture the module does
 * nothing. The server's entry installs it before it starts a host; the clocks read `Date` when they
 * are called, not when their module loads.
 *
 * @module capture-date
 */
import { SAMPLE_NOW_MILLISECONDS } from '~/fixtures/sample-now.ts';

import { captureClock } from './capture-clock.ts';
import { FIXTURE_ENGINE_LEAD_MILLISECONDS } from './capture-host-clock.ts';

/**
 * A `Date` constructor that reads `offset` milliseconds from the one it wraps: `new Date()`,
 * `Date.now()` and `Date()` move, and a date built from an argument is the real one.
 */
export function offsetDate(real: DateConstructor, offset: number): DateConstructor {
  return new Proxy(real, {
    construct(target, args, newTarget) {
      if (args.length === 0) return Reflect.construct(target, [target.now() + offset], newTarget);
      return Reflect.construct(target, args, newTarget);
    },
    apply(target) {
      return new target(target.now() + offset).toString();
    },
    get(target, property, receiver) {
      if (property === 'now') return () => target.now() + offset;
      return Reflect.get(target, property, receiver);
    },
  });
}

/** Moves the global `Date` to the capture clock in a capture; otherwise leaves it alone. */
export function installCaptureDate(
  capturing: boolean = captureClock() !== undefined,
  realNow: () => number = Date.now,
): void {
  if (!capturing) return;
  const offset = SAMPLE_NOW_MILLISECONDS - FIXTURE_ENGINE_LEAD_MILLISECONDS - realNow();
  globalThis.Date = offsetDate(globalThis.Date, offset);
}
