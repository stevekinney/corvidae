/**
 * Swallows presses while something the page took away by itself leaves the screen, such as a
 * question whose cause has gone (COR-3748). A person who was about to press a button of it would
 * otherwise press whatever lies under it, or, with the keyboard, the control that has the focus now.
 */

/**
 * How long presses are still swallowed once the thing is gone: a press made at what a person just
 * saw arrives within it, and a press at the page they see now rarely does.
 */
const AFTER_IT_IS_GONE_MILLISECONDS = 300;

const PRESS_EVENTS = [
  'pointerdown',
  'mousedown',
  'pointerup',
  'mouseup',
  'pointercancel',
  'click',
  'keydown',
  'keyup',
] as const;

/** The events a press is over with. */
const LAST_EVENTS: readonly string[] = ['click', 'pointercancel', 'keyup'];

/** Whether `event` begins a press. A held key repeats its `keydown`, which begins nothing. */
function begins(event: Event): boolean {
  return (
    event.type === 'pointerdown' ||
    (event.type === 'keydown' && !(event instanceof KeyboardEvent && event.repeat))
  );
}

/**
 * Swallows clicks, taps, Enter and Space from now until a moment after the returned function is
 * called, which the caller does when the thing is gone from the screen. A press that began before
 * that is swallowed to its end.
 */
export function shieldPresses(): () => void {
  let over = false;
  let pressing = false;
  let clock: ReturnType<typeof setTimeout> | undefined;
  const listening = new AbortController();

  const swallow = (event: Event): void => {
    if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') return;
    if (over && (!pressing || begins(event))) {
      listening.abort();
      return;
    }
    if (begins(event)) pressing = true;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!LAST_EVENTS.includes(event.type)) return;
    pressing = false;
    if (over) listening.abort();
  };
  for (const type of PRESS_EVENTS) {
    window.addEventListener(type, swallow, { capture: true, signal: listening.signal });
  }

  return () => {
    // poll-reason: timer
    clock ??= setTimeout(() => {
      over = true;
      if (!pressing) listening.abort();
    }, AFTER_IT_IS_GONE_MILLISECONDS);
  };
}
