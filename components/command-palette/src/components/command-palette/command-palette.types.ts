import type { Snippet } from 'svelte';

/**
 * What a palette status is about. `error` is announced as an alert; every other kind is announced
 * politely. `loading` draws a spinner, `info` is plain text, and the rest draw their own glyph.
 */
export type CommandPaletteStatusKind = 'loading' | 'info' | 'success' | 'warning' | 'error';

/** A short message the palette shows under its rows, such as "Searching…" or a failed search. */
export type CommandPaletteStatus = {
  /** What the message is about, which decides its glyph and how it is announced. */
  kind: CommandPaletteStatusKind;
  /** The message, such as "Search didn’t load". */
  title: string;
  /** A second line that says what to do next. */
  description?: string;
  /** A button beside the message, such as "Try again". Focus returns to the search field first. */
  action?: { label: string; onSelect: () => void };
};

export type CommandPaletteProps = {
  /**
   * Bindable open state. The component mutates `open = false` on Escape,
   * backdrop click, or any explicit close path, then fires `onOpenChange`.
   */
  open: boolean;
  /** Placeholder rendered inside the search input. */
  placeholder?: string;
  /** Accessible name for the dialog, wired via `aria-label`. */
  label?: string;
  /**
   * Bindable search query. Mutated by the input's oninput handler.
   * Exposed to the items snippet so consumers can filter.
   * Reset to an empty string each time the palette opens.
   */
  query?: string;
  /** Called with the new state when the palette closes itself. Not called when the parent sets `open`. */
  onOpenChange?: (open: boolean) => void;
  /**
   * Called once a close has fully finished and the palette has left the page, whoever closed it. A
   * reopen before then cancels the call.
   */
  onExitComplete?: () => void;
  /** Element to restore focus to on close. Falls back to `captureFocus()`. */
  triggerRef?: HTMLElement | null;
  /** Receives the current query so consumers can filter. */
  items: Snippet<[{ query: string }]>;
  /** Rendered when no items match. `clear` restores the full list and focuses the search field. */
  empty?: Snippet<[{ clear: () => void }]>;
  /** Optional footer, e.g. for keybinding hints. Not part of the listbox. */
  footer?: Snippet;
  /**
   * A message shown under the rows while they stay usable: loading, nothing else matched, failed,
   * offline or done. An `error` is an alert and the rest are polite, and each is announced once.
   * The query and the selected row stay as they are. While it is set, `empty` is not shown.
   */
  status?: CommandPaletteStatus | undefined;
  /** Accessible name of the list of results, such as "Results". The list is unnamed without it. */
  listLabel?: string | undefined;
  /**
   * Shift and Return pressed in the search field, as an action of its own, whatever the query or
   * the rows are. Return still chooses the selected row. Without this, Shift and Return act like
   * Return.
   */
  onShiftEnter?: ((details: { query: string }) => void) | undefined;
  /**
   * Viewport width below which the palette opens as a bottom sheet instead of a centred panel: it
   * docks to the bottom edge with a grabber, a search field with a Close button, 44px rows, and a
   * height capped so the list scrolls inside it. It rides above the on-screen keyboard and
   * respects the bottom safe area. A CSS length such as `"640px"`, or `false` to keep the centred
   * panel at every width.
   * @default "640px"
   */
  sheetBelow?: string | false;
  /**
   * The key hint at the end of the search field, drawn as a `Kbd` ("esc"), which says how to close
   * the palette. `false` leaves it out. The bottom sheet shows a Close button instead and never
   * the hint.
   * @default "esc"
   */
  escapeHint?: string | false;
  /**
   * Accessible name of the Close button beside the search field, and its visible text in the sheet
   * form.
   * @default "Close"
   */
  closeLabel?: string;
  /**
   * Whether every form of the palette closes with an icon button at the end of the search row,
   * which gives the key in its tooltip, "Close (esc)". It takes the place of the centred panel's
   * key hint and of the sheet's text button.
   * @default false
   */
  closeButtonVisible?: boolean;
  /** Class merged onto the palette panel. */
  class?: string;
};
