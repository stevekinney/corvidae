/**
 * Keeps a press in a served panel from the `<label>` around its field (COR-3717).
 *
 * A `<label>` hands a click on anything in it to its first control, unless the click is on a control
 * or a link. A served panel stays where it is written, so inside a label a click on an option, a
 * heading or its padding would press the panel's own trigger, and open or close the panel.
 */
import type { Attachment } from 'svelte/attachments';

/** What a label leaves alone, itself included. */
const TAKES_ITS_OWN_CLICK = 'a[href], button, input, select, textarea, summary, label';

export const keepPressesFromLabel: Attachment<HTMLElement> = (panel) => {
  const label = panel.parentElement?.closest('label');
  if (!label) return;
  let pressBegan = false;
  const onmousedown = (event: MouseEvent): void => {
    pressBegan = event.target instanceof Node && panel.contains(event.target);
  };
  const onclick = (event: MouseEvent): void => {
    // A panel that closes on the press is gone when the button comes up, so the click is on what
    // was under it, or on the label.
    const began = pressBegan;
    pressBegan = false;
    if (!(event.target instanceof Element) || !(began || panel.contains(event.target))) return;
    if (event.target.closest(TAKES_ITS_OWN_CLICK) === label) event.preventDefault();
  };
  label.addEventListener('mousedown', onmousedown);
  label.addEventListener('click', onclick);
  return () => {
    label.removeEventListener('mousedown', onmousedown);
    label.removeEventListener('click', onclick);
  };
};
