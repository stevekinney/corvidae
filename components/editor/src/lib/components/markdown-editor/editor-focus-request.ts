/**
 * A focus asked for before the rich editor exists, kept until it does. The engine loads after the
 * component mounts, and by then the person may be somewhere else: focus that has moved to another
 * element in between, or a press elsewhere, ends the request, so the editor never takes it back.
 *
 * What the page itself focuses in the same turn does not count as the person: a dialog opened
 * together with the request focuses its own body, and the field still gets the focus asked for.
 */

/** Where a focus puts the caret: before the first character, after the last, or where it was. */
type RequestedCaret = 'start' | 'end' | undefined;

/** What `createEditorFocusRequest` returns. */
export type EditorFocusRequest = {
  /** Remember that the editor is to be focused, replacing an earlier request. */
  ask(caret: RequestedCaret): void;
  /** Take the request, if it still stands, and forget it. */
  take(): { caret: RequestedCaret } | null;
  /** Forget the request. */
  cancel(): void;
};

/** `surface` is the element the editor mounts in: focus inside it is the editor's own. */
export function createEditorFocusRequest(surface: () => HTMLElement | null): EditorFocusRequest {
  let standing: { caret: RequestedCaret; stop: () => void } | null = null;

  function cancel(): void {
    standing?.stop();
    standing = null;
  }

  function ask(caret: RequestedCaret): void {
    cancel();
    const element = surface();
    if (element === null) return;
    const listening = new AbortController();
    const root = element.getRootNode();
    // What holds the focus the request is measured against. A window that gets its focus back
    // reports it on this element again, which is no move.
    let holder: EventTarget | null = (root instanceof ShadowRoot ? root : document).activeElement;
    let laterTurn = false;
    const endTurn = (): void => {
      laterTurn = true;
    };
    const timer = setTimeout(endTurn);
    const onFocus = (event: Event): void => {
      const path = event.composedPath();
      if (path.includes(element) || path[0] === holder) return;
      if (laterTurn) cancel();
      else holder = path[0] ?? null;
    };
    const options = { capture: true, signal: listening.signal };
    // A press or a key is a person's, however soon it comes. A press elsewhere ends the request even
    // where nothing takes the focus, such as an empty part of the page.
    const onPress = (event: Event): void => {
      if (!event.composedPath().includes(element)) cancel();
    };
    document.addEventListener('pointerdown', onPress, options);
    document.addEventListener('keydown', endTurn, options);
    // Focus that moves inside one shadow tree is not reported outside it.
    for (const target of new Set<EventTarget>([document, root])) {
      target.addEventListener('focusin', onFocus, options);
    }
    standing = {
      caret,
      stop: () => {
        clearTimeout(timer);
        listening.abort();
      },
    };
  }

  function take(): { caret: RequestedCaret } | null {
    const request = standing;
    cancel();
    return request === null ? null : { caret: request.caret };
  }

  return { ask, take, cancel };
}
