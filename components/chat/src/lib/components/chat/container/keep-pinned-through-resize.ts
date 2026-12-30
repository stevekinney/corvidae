/**
 * Where a transcript rests, and keeping it there whenever its layout changes (COR-2725).
 *
 * A transcript nobody has taken away rests in one place, and that place is read from the layout as
 * it is now, never remembered from an earlier one: from its start, at the smallest scroll that puts
 * the end of its last row at the end of the reading box (`startSideRest`; 0 when the rows fit). The
 * same rows in the same box therefore rest at the same scroll position whatever order they, their
 * sizes and the box arrived in. Nothing is remembered but where the transcript was left: one that
 * is where it rests, or at its true end, is rested again; one a person took anywhere else is theirs
 * and is never moved, until it is brought back. The one exception is explicit: a person who took
 * the transcript to its true end (their input, then a scroll that lands there) has it there, and it
 * is followed to its end as it grows, not carried back to the rest (`takenToEnd`).
 *
 * The transcript is rested again whenever its layout changes: its own box (a notice that grows the
 * composer, a keyboard, a smaller window, a phone turned) or the box of any of its rows (a message
 * that arrives or streams, a panel that sizes itself after it loads, code that is highlighted, a
 * font or an image that lands). Nothing else moves by itself when those change, so a rest taken
 * against a layout that was still settling would otherwise stand. This is also the one record of
 * where the transcript rests: every rest the page makes is reported here (`rested`).
 */

import { takeEarlyToggle } from '@lostgradient/foundation/_internal/native-disclosure.svelte.ts';
import { transcriptReadingBox } from './command-failure-reveal.ts';
import { DEFAULT_SCROLL_CONFIGURATION, isAtBottom } from './scroll-utilities.ts';

/** How far apart, in CSS pixels, two positions still count as the same (sub-pixel rounding). */
const REST_TOLERANCE = 2;

/** The record of where a transcript rests, which `keepPinnedThroughResize` returns. */
export interface PinnedThroughResize {
  /** The page rested the transcript itself: it rests where it is now. */
  rested(): void;
  /**
   * Whether a person took the transcript to its true end and it has not left it: it is theirs there,
   * so every rest that follows (a late row, a box that changes, a history stabilization) puts it at
   * its true end, never back to the rest.
   */
  takenToEnd(): boolean;
  /**
   * The page scrolled the transcript to where it rests (Jump to latest), whatever a person pressed
   * to ask for it: that scroll is the page's, so it ends any claim that the person took the
   * transcript to its true end, and creates none.
   */
  pageScrolled(): void;
  /**
   * Whether the transcript rests where the page left it, so the page keeps it there: nobody has
   * taken it away. There is nothing later to jump to then, whatever its distance from its end.
   */
  following(): boolean;
  /**
   * Whether the transcript was left by pressing a disclosure, no scrolling input has followed, and
   * what its last row draws is now below the reading box: the rows the press opened carried it
   * there, and a press is never rested away from (COR-2725). There is
   * something later to jump to then, however near the true end is.
   */
  latestHidden(): boolean;
  /**
   * Whether a person opened or closed a disclosure before the script started, and has not scrolled
   * since: they are reading where they are, or are still owed the next message, so not even the
   * first rest moves them (COR-3685).
   */
  holdsReader(): boolean;
  /**
   * Whether a person who was at the end before a press the script never heard is still owed the
   * next message: the press left them off the end, and nothing moves them until that message.
   */
  owesFollow(): boolean;
  /** Stops looking. */
  stop(): void;
}

/** The keys that scroll a transcript, which is all a key press can do to it. */
const SCROLL_KEYS: ReadonlySet<string> = new Set([
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  ' ',
]);

/** The inputs by which a person takes the transcript, as scrolling and not as pressing a control. */
const PERSON_INPUTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/**
 * Where what the transcript's last row draws ends, in viewport pixels; `null` when it draws no row.
 * A row that takes no room draws nothing (the typing line while nobody types, an empty trailing
 * slot, a reconnecting turn's anchor), the sentinel is not a row, and a row's own end padding is
 * room it keeps from the row after it, not something it draws: unless the row draws in it, as a
 * message does with its tray of actions.
 */
function lastRowEnd(transcript: HTMLElement): number | null {
  for (let row = transcript.lastElementChild; row !== null; row = row.previousElementSibling) {
    if (row.classList.contains('chat-bottom-sentinel')) continue;
    const box = row.getBoundingClientRect();
    if (box.height < 0.5) continue;
    const padding = Number.parseFloat(getComputedStyle(row).paddingBottom);
    let end = box.bottom - (Number.isFinite(padding) ? padding : 0);
    // What the row draws in that room counts as drawn. A message's tray of actions (Copy, Quote)
    // hangs under its text on a narrow transcript, inside the padding the row keeps for it: resting
    // the row's text on the end of the reading box would leave the tray under the composer.
    for (const tray of row.querySelectorAll('.chat-message-footer')) {
      const trayBox = tray.getBoundingClientRect();
      if (trayBox.height >= 0.5 && trayBox.bottom > end) end = trayBox.bottom;
    }
    return end;
  }
  return null;
}

/**
 * How far from its start `transcript` rests so its last row ends at the end of its reading box: the
 * smallest scroll that clears the row (0 when it is clear at the start), never past the
 * transcript's end, and the same wherever the transcript is scrolled now. `null` when no row is
 * drawn to rest on (an empty transcript, or one that is not laid out).
 */
export function startSideRest(transcript: HTMLElement): number | null {
  const end = lastRowEnd(transcript);
  if (end === null) return null;
  const hidden = end - transcriptReadingBox(transcript).bottom;
  // A hundredth of a pixel of rounding is not hidden.
  const top = Math.ceil(transcript.scrollTop + hidden - 0.01);
  return Math.min(Math.max(top, 0), Math.max(transcript.scrollHeight - transcript.clientHeight, 0));
}

/**
 * Whether a reader was within `endDistance` of the end before they toggled `disclosure`. What an
 * opened one added under its summary is taken off, while the summary is still on screen: a reader
 * who scrolled on from there is judged by where they are.
 */
function wasAtEnd(
  transcript: HTMLElement,
  disclosure: HTMLDetailsElement,
  endDistance: number,
): boolean {
  const summary = disclosure.querySelector<HTMLElement>(':scope > summary');
  let added = 0;
  if (disclosure.open && summary !== null) {
    const box = transcriptReadingBox(transcript);
    const pressed = summary.getBoundingClientRect();
    if (pressed.top >= box.top - REST_TOLERANCE && pressed.bottom <= box.bottom + REST_TOLERANCE) {
      // Read from the boxes under the summary: a run's `<details>` is `display: contents`, so it
      // has none of its own.
      const bottoms = [...disclosure.children].map((child) => child.getBoundingClientRect().bottom);
      added = Math.max(pressed.bottom, ...bottoms) - pressed.bottom;
    }
  }
  const { scrollTop, scrollHeight, clientHeight } = transcript;
  return isAtBottom({ scrollTop, scrollHeight: scrollHeight - added, clientHeight }, endDistance);
}

/**
 * Looks again whenever the layout of `transcript` changes (its box, or the box of any of its
 * rows), until `stop` is called. While the transcript rests where it was left, `rest` rests it
 * again the way the page does, and is the page's to refuse (no message yet, a refusal kept in
 * view, a person editing, history loading, a smooth scroll the person started). A refusal does not
 * end the rest: it is asked again at the next change.
 *
 * `held` is asked first, at every change: whether something else rests the transcript by a rule of
 * its own (a waiting approval's placement), which it then does there, in the same frame, before
 * anything is painted. While it does, the transcript is wherever that left it, whether or not it
 * is where the pin would rest it, and `rest` is not asked. The move it made there is read as any
 * scroll that is heard is read, so whose the transcript is once the hold is over does not depend
 * on which code made the last scroll.
 *
 * `left` is told when the layout changed under a transcript that is not rested again, so what
 * shows how far it is from its end (Jump to latest) is looked at again, with no scroll to say so.
 */
export function keepPinnedThroughResize(
  transcript: HTMLElement,
  rest: () => void,
  held: () => boolean = () => false,
  left: () => void = () => {},
  endDistance: number = DEFAULT_SCROLL_CONFIGURATION.bottomThreshold,
): PinnedThroughResize {
  if (typeof ResizeObserver === 'undefined') {
    return {
      rested: () => {},
      takenToEnd: () => false,
      pageScrolled: () => {},
      following: () => false,
      latestHidden: () => false,
      holdsReader: () => false,
      owesFollow: () => false,
      stop: () => {},
    };
  }
  const reach = (): number => transcript.scrollHeight - transcript.clientHeight;
  // Everything the transcript holds, the clear space at its end too, is inside a box that is laid out.
  const fitsWhole = (): boolean => transcript.clientHeight > 0 && reach() <= REST_TOLERANCE;
  const atTrueEnd = (): boolean => reach() - transcript.scrollTop <= REST_TOLERANCE;
  // Where a transcript nobody took can be found: where it rests from its start, or at its true end
  // (a placement, Jump to latest or the person put it there, and it is rested again from there).
  const atRest = (): boolean => {
    if (atTrueEnd()) return true;
    const side = startSideRest(transcript);
    return side !== null && Math.abs(transcript.scrollTop - side) <= REST_TOLERANCE;
  };

  // The transcript's box and the extent of its rows: what the browser scrolls it by as they change.
  const layoutNow = (): string =>
    `${transcript.scrollHeight}:${transcript.clientHeight}:${transcript.clientWidth}`;

  // Where the transcript was last left, and whether it rests there (nobody took it away). One that
  // is first seen at its start has not been taken.
  let restingTop = transcript.scrollTop;
  let following = restingTop <= REST_TOLERANCE || atRest();
  // The layout the transcript was last left in, by a rest or a scroll that was heard; none while it
  // is not laid out, which says nothing about a layout to change from.
  let leftIn = transcript.clientHeight > 0 ? layoutNow() : undefined;

  // A scroll says whose the transcript is, from where it is now. One that leaves it where it was
  // left says nothing new, whatever the layout has become since: a rest's own scroll is heard a
  // frame late, often after the layout has changed again.
  //
  // Nor does one toward the end heard under a layout other than the one the transcript was left
  // in, with no input from the person in the transcript since (`touched`): the browser scrolls a transcript itself as its box or
  // its rows change (holding a row in place as the rows above it grow), and that scroll can be
  // heard before the observers say the layout changed. Read as the person's, it ended the rest,
  // and the rest the observers asked for next did nothing: a reply's time and Branch row that came
  // with a smaller composer were left under it, too near the end for Jump to latest (COR-3110). A
  // scroll toward the end is never anyone taking the transcript away from it; one toward the start
  // (a lift of a waiting item, a scroll to the top or to an earlier message) still is. It only
  // keeps a rest, and the rest the observers ask for next puts the transcript where it rests.
  const heard = (): void => {
    const top = transcript.scrollTop;
    const layout = layoutNow();
    const browsers = !touched && leftIn !== undefined && layout !== leftIn && top > restingTop;
    leftIn = layout;
    if (fitsWhole()) following = true;
    else if (Math.abs(top - restingTop) > REST_TOLERANCE && !(browsers && following)) {
      following = atRest();
      // A person who took the transcript to its true end has it there: a scroll that lands at the
      // end, after their input and before the page rested it again, is theirs, and one that leaves
      // the end gives it back.
      if (!atTrueEnd()) toEnd = false;
      else if (input) toEnd = true;
    }
    restingTop = top;
  };
  // A person's scrolling input in the transcript since the page last rested it. Not a timer: a
  // scroll heard after the input is the person's, and the page's own rest ends the claim. Pressing
  // a control in the transcript (a button, a link) is not scrolling it, and neither is a key that
  // does not scroll.
  let input = false;
  // Any input from the person in the transcript since the page last rested it, a press on a
  // control or any key too: what follows it (a panel that docks, a row that opens, the scroll the
  // browser makes as they lay out) is theirs, and a scroll heard then is never the browser's alone.
  let touched = false;
  // Whether a person took the transcript to its true end, and it has not left it since.
  let toEnd = false;
  // The disclosure a person pressed, until they scroll or the page rests the transcript again.
  let opened: Element | null = null;
  // A press before the script started was never heard: the server's markup tells of it, and it
  // leaves the transcript the person's, as a press heard here does. One who was at the end before
  // that press is followed all the same: the next message takes them there, and until then they
  // are left where they are.
  const early = takeEarlyToggle(transcript);
  const earlyAtEnd = early !== null && (atRest() || wasAtEnd(transcript, early, endDistance));
  let readingEarly = early !== null && !fitsWhole() && !earlyAtEnd;
  if (readingEarly) {
    following = false;
    opened = early?.querySelector(':scope > summary') ?? null;
  }
  let owed = earlyAtEnd && !following;
  let revealFrame = 0;
  const personInput = (event: Event): void => {
    touched = true;
    if (event.type === 'pointerdown' && event.target !== transcript) return;
    if (event.type === 'keydown') {
      const key = 'key' in event ? event.key : undefined;
      if (typeof key !== 'string' || !SCROLL_KEYS.has(key)) return;
    }
    input = true;
    readingEarly = false;
    owed = false;
    opened = null;
    cancelAnimationFrame(revealFrame);
  };
  // A person pressing a disclosure in the transcript (a row that expands, a summary that opens) is
  // reading what is there: the rows it grows are theirs, and the control they pressed stays under
  // their finger. The transcript is not rested again for that growth, which would carry the control
  // away; it is followed again once they bring it back to where it rests.
  const pressed = (event: Event): void => {
    if (!(event.target instanceof Element)) return;
    const control = event.target.closest('[aria-expanded], summary');
    if (control === null) return;
    following = false;
    toEnd = false;
    opened = control;
    cancelAnimationFrame(revealFrame);
    if (control.matches('.chat-tool-call-row[aria-controls]')) {
      revealFrame = requestAnimationFrame(() => {
        revealFrame = 0;
        if (opened === control && !held()) revealOutput();
      });
    }
  };
  // Jump to latest can take space from the transcript after the disclosure opens. Keep
  // its output clear of the new edge until the reader scrolls or the page takes over.
  const revealOutput = (): void => {
    const control = opened;
    if (!control?.matches('.chat-tool-call-row[aria-controls]')) return;
    if (control.closest('details')?.open !== true) return;
    const id = control.getAttribute('aria-controls');
    const details = id === null ? null : transcript.ownerDocument.getElementById(id);
    // Plain code, or the highlighted markup that takes its place.
    const code = details?.querySelector(
      '.cinder-code-block__pre code, .cinder-code-block__highlighted code',
    );
    if (!code || !transcript.contains(code)) return;
    const range = transcript.ownerDocument.createRange();
    range.selectNodeContents(code);
    const firstLine = range.getClientRects()[0];
    if (!firstLine) return;
    const panel = code.closest('.cinder-code-block');
    if (!panel) return;
    const box = transcriptReadingBox(transcript);
    const controlTop = control.getBoundingClientRect().top;
    const panelBottom = panel.getBoundingClientRect().bottom;
    // A short panel fits with its control; a long one reveals its first line without taking
    // the control away. An earlier disclosure already above the reading box stays put.
    const target =
      panelBottom - controlTop <= box.bottom - box.top ? panelBottom : firstLine.bottom;
    const shift = Math.min(target - box.bottom, controlTop - box.top);
    if (shift > 0) transcript.scrollTop += Math.ceil(shift);
  };
  // How far below the reading box what the last row draws now is.
  const hiddenBelow = (): number => {
    const side = startSideRest(transcript);
    return side === null ? 0 : side - transcript.scrollTop;
  };
  // The layout changed. A transcript that rests where it was left is rested again; one that has
  // been taken back toward its start in this frame, with its scroll not heard yet, is not (the
  // browser pulling it back to the end of a box that grew, or holding the end of the content in
  // place, is no one taking it).
  const settle = (): void => {
    if (held()) {
      // What holds the transcript has just rested it, in this callback. That scroll is never heard
      // as a move: when its scroll event comes, the transcript is already where it was left. So
      // it is read here, as a heard scroll is. Otherwise a transcript the holder left at its own
      // position was still followed if this callback made the last move, and the person's if a
      // pass in an animation frame or a host's observer did. The holder placed against the layout
      // as it is now, so its scroll is not the browser's.
      leftIn = layoutNow();
      heard();
      return;
    }
    if (fitsWhole()) following = true;
    else if (following && transcript.scrollTop < restingTop - REST_TOLERANCE && !atRest()) {
      following = false;
    }
    if (following) rest();
    else {
      revealOutput();
      left();
    }
    restingTop = transcript.scrollTop;
    leftIn = layoutNow();
  };

  // The transcript's own box is watched by what it has room for (its content box: its size, and
  // the room a header laid over its start takes). A row is watched by what it takes from the rows
  // after it (its border box), so one that only gains padding, as a row does when its styles land
  // after it is drawn, is seen too.
  const layout = new ResizeObserver(settle);
  layout.observe(transcript);
  const watch = (row: Element): void => layout.observe(row, { box: 'border-box' });
  for (const row of transcript.children) watch(row);
  // Rows come and go: each new one is watched (and resting again is asked for as it is first
  // measured), and one taken away changes no box that is watched, so it is looked at here.
  const rows =
    typeof MutationObserver === 'undefined'
      ? null
      : new MutationObserver((records) => {
          let removed = false;
          for (const record of records) {
            for (const node of record.addedNodes) {
              if (node instanceof Element) watch(node);
            }
            for (const node of record.removedNodes) {
              if (!(node instanceof Element)) continue;
              layout.unobserve(node);
              removed = true;
            }
          }
          if (removed) settle();
        });
  rows?.observe(transcript, { childList: true });
  transcript.addEventListener('scroll', heard, { passive: true });
  for (const type of PERSON_INPUTS)
    transcript.addEventListener(type, personInput, { passive: true });
  transcript.addEventListener('click', pressed, { passive: true });

  return {
    rested: () => {
      restingTop = transcript.scrollTop;
      leftIn = layoutNow();
      following = true;
      input = false;
      touched = false;
      owed = false;
      opened = null;
    },
    latestHidden: () =>
      !following && opened !== null && opened.isConnected && hiddenBelow() > REST_TOLERANCE,
    takenToEnd: () => toEnd,
    following: () => following,
    pageScrolled: () => {
      restingTop = transcript.scrollTop;
      leftIn = layoutNow();
      following = true;
      input = false;
      touched = false;
      toEnd = false;
      readingEarly = false;
      owed = false;
      opened = null;
    },
    holdsReader: () => readingEarly || owed,
    owesFollow: () => owed,
    stop: () => {
      cancelAnimationFrame(revealFrame);
      layout.disconnect();
      rows?.disconnect();
      transcript.removeEventListener('scroll', heard);
      for (const type of PERSON_INPUTS) transcript.removeEventListener(type, personInput);
      transcript.removeEventListener('click', pressed);
    },
  };
}
