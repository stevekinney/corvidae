/**
 * Which fixture components the component screenshot sweep renders. Terminal and Chat stress capture
 * their own cases outside it (the terminal suite, `scripts/capture-chat-stress.ts`), so the sweep
 * renders no image for either. A fixture comparison renders only what the sweep renders, so the
 * evidence plan and the comparison's selection read this too, and never ask for either.
 */

const CAPTURED_OUTSIDE_THE_SWEEP: ReadonlySet<string> = new Set(['terminal', 'chat-stress']);

/** Whether the component screenshot sweep renders the fixtures of the component `slug`. */
export function sweepRendersComponent(slug: string): boolean {
  return !CAPTURED_OUTSIDE_THE_SWEEP.has(slug);
}
