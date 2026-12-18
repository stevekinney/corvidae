/**
 * Whether the waiting tool step's label and status both take a tap near the top of the step once it
 * is scrolled into view: a chat rests at its end, where a tall approval card can leave the step
 * under the translucent header at 320 by 640, and what matters is that nothing fixed covers it where
 * a person scrolls to it.
 *
 * Every box the scroll moved is put back before this returns, in the same task, so the transcript
 * is where it stood when the browser next reports a scroll. Once the arrival of the approval that
 * waits there has settled, Chat takes a scroll no placement made for the person taking the
 * transcript and places the card no more (COR-3110): left scrolled, this check, which a capture runs
 * before every screen, left each screen after it with the card out of place and its reminder drawn.
 * Runs in the page, so it names nothing outside it; `root` is the page's document unless a test
 * passes its own.
 */
export function waitingStepReachable(root: Document = document): boolean {
  const row = root.querySelector('[data-cinder-tool-call-status="waiting"] .chat-tool-call-row');
  const label = row?.querySelector('.chat-tool-call-label');
  const status = row?.querySelector('.chat-tool-call-status');
  if (!row || !label || !status) return false;
  const positions: Array<{ readonly box: Element; readonly top: number; readonly left: number }> =
    [];
  for (let box = row.parentElement; box !== null; box = box.parentElement) {
    positions.push({ box, top: box.scrollTop, left: box.scrollLeft });
  }
  try {
    row.scrollIntoView({ block: 'center' });
    return [label, status].every((part) => {
      const box = part.getBoundingClientRect();
      const hit = root.elementFromPoint(box.left + box.width / 2, box.top + 3);
      return hit !== null && row.contains(hit);
    });
  } finally {
    for (const { box, top, left } of positions) {
      if (box.scrollTop !== top) box.scrollTop = top;
      if (box.scrollLeft !== left) box.scrollLeft = left;
    }
  }
}
