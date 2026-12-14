import type { CodexTimers } from './connection.ts';

interface PendingTimer {
  readonly callback: () => void;
  readonly milliseconds: number;
}

/** A clock a test advances by hand: a timer fires only when the test says so, so nothing waits in real time. */
export class ManualTimers implements CodexTimers {
  /** The timers that were set and neither fired nor cleared. */
  readonly pending = new Map<number, PendingTimer>();
  #next = 1;

  setTimeout(callback: () => void, milliseconds: number): number {
    const handle = this.#next++;
    this.pending.set(handle, { callback, milliseconds });
    return handle;
  }

  clearTimeout(handle: unknown): void {
    this.pending.delete(handle as number);
  }

  /** The delays of the pending timers, in the order they were set. */
  get delays(): number[] {
    return [...this.pending.values()].map((timer) => timer.milliseconds);
  }

  /** Fires every pending timer set for `milliseconds`, or every one when none is named. */
  fire(milliseconds?: number): void {
    for (const [handle, timer] of this.pending) {
      if (milliseconds !== undefined && timer.milliseconds !== milliseconds) continue;
      this.pending.delete(handle);
      timer.callback();
    }
  }
}
