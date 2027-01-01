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

/**
 * The events that only follow the start of a press. A touch sends its `mousedown` once the finger is
 * lifted. A `click` isn't one: a tool that presses a control for a person may send nothing else.
 */
const LATER_EVENTS: readonly string[] = [
  'mousedown',
  'pointerup',
  'mouseup',
  'pointercancel',
  'keyup',
];

/** Whether `event` begins a press. A held key repeats its `keydown`, which begins nothing. */
function begins(event: Event): boolean {
  return (
    event.type === 'pointerdown' ||
    (event.type === 'keydown' && !(event instanceof KeyboardEvent && event.repeat))
  );
}

/**
 * Swallows clicks, taps, Enter and Space from now until a moment after the returned function is
 * called, which the caller does when the thing is gone from the page. The moment counts from the
 * first frame drawn without it, and a press counts from when it was made: a page that is busy
 * drawing what comes next takes nothing from it. A press that began before the end is swallowed to
 * its own end, also one that began before this was called, as a finger already on a button: what
 * shows it is an end whose start was never seen here. The next start is a press at the page again,
 * whether or not the one before it ever ended.
 */
export function shieldPresses(): () => void {
  /** When the moment is over, once the thing is gone from the screen. */
  let end = Number.POSITIVE_INFINITY;
  let told = false;
  /** A press whose end is still to come: it began here, or what was seen of it followed its start. */
  let pressing = false;
  const listening = new AbortController();

  const swallow = (event: Event): void => {
    if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') return;
    const over = event.timeStamp >= end;
    const follows = LATER_EVENTS.includes(event.type);
    if (over && (begins(event) || (!pressing && !follows))) {
      listening.abort();
      return;
    }
    if (begins(event) || follows) pressing = true;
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
    if (told) return;
    told = true;
    requestAnimationFrame(() => {
      end = performance.now() + AFTER_IT_IS_GONE_MILLISECONDS;
    });
  };
}
