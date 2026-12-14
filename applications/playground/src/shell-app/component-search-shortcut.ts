/**
 * The "Search components" shortcut and the DOM hooks it shares with the landing
 * entry.
 *
 * Kept apart from the palette's ranking and routing helpers so the early script
 * and the hydrated trigger can share the shortcut checks.
 */

/** Accessible name and visible text of the palette trigger. */
export const COMPONENT_SEARCH_LABEL = 'Search components';

/** Data attribute on the trigger button; the early script finds it by this hook. */
export const COMPONENT_SEARCH_TRIGGER_ATTRIBUTE = 'data-component-search-trigger';

/**
 * Set on the trigger while the hydrated shortcut listener is attached. The
 * early script handles presses until this appears, so
 * no press falls between hydration finishing and the real listener attaching.
 */
export const COMPONENT_SEARCH_LISTENING_ATTRIBUTE = 'data-component-search-listening';

export const COMPONENT_SEARCH_PENDING_ATTRIBUTE = 'data-component-search-pending';

/**
 * True when a keydown should open the palette: Cmd+K or Ctrl+K with no other
 * modifier, not a held-key repeat, not mid IME composition, not while a text
 * control has focus (including one inside a shadow root), and not while any
 * dialog is already open — a demo dialog, or the palette itself.
 */
export function isComponentSearchShortcut(event: KeyboardEvent, document: Document): boolean {
  if (event.defaultPrevented || event.repeat) return false;
  if (event.isComposing || event.key === 'Process') return false;
  if (event.key.toLowerCase() !== 'k') return false;
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return false;
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  if (active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement) return false;
  if (
    active instanceof HTMLInputElement &&
    !/^(button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/.test(active.type)
  )
    return false;
  if (active instanceof HTMLElement && active.isContentEditable) return false;
  // A closed `<dialog aria-modal="true">` — the palette's own, kept mounted between
  // opens — is not an open dialog, so only an open `<dialog>` or a non-dialog
  // element declaring itself modal blocks the shortcut.
  return document.querySelector('dialog[open], [aria-modal="true"]:not(dialog)') === null;
}
