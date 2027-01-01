/**
 * Swallows presses for a moment after the page took something away by itself, such as a question
 * whose cause has gone (COR-3748). A person who was about to press a button of it would otherwise
 * press whatever lies under it, or, with the keyboard, the control that has the focus now.
 */

/** Long enough for a press that was already on its way, and short enough not to be noticed. */
export const PRESS_SHIELD_MILLISECONDS = 500;

const POINTER_EVENTS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'] as const;

/** Swallows clicks, taps, Enter and Space until {@link PRESS_SHIELD_MILLISECONDS} have passed. */
export function shieldPresses(): void {
  const swallow = (event: Event): void => {
    if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const types = [...POINTER_EVENTS, 'keydown', 'keyup'];
  for (const type of types) window.addEventListener(type, swallow, { capture: true });
  // poll-reason: timer
  setTimeout(() => {
    for (const type of types) window.removeEventListener(type, swallow, { capture: true });
  }, PRESS_SHIELD_MILLISECONDS);
}
