import type { Snippet } from 'svelte';

import type { PopoverPlacement } from '@lostgradient/popover/components/popover/popover.types.ts';

export type CommandMenuTriggerMatch = {
  active: true;
  query: string;
  start: number;
  end: number;
};

export type CommandMenuSelection = {
  value: string;
  query: string;
};

/**
 * Emitted when the user accepts inline ghost-text completion (see
 * `command-menu.a11y.md`). `remainder` is the exact substring the ghost span
 * rendered (`value.slice(query.length)`, cased as the active item's raw
 * `value`) — hosts should append it at the caret rather than replacing the
 * whole typed token with `value`, which would silently normalize the user's
 * typed casing.
 */
export type CommandMenuCompletion = {
  /** The active item's full raw value the completion was drawn from. */
  value: string;
  /** The query text as it was at the moment of acceptance. */
  query: string;
  /** `value.slice(query.length)` — append this at the caret. */
  remainder: string;
};

export type CommandMenuState = {
  listboxId: string;
  activeItemId: string | null;
};

/**
 * An anchor that is not a text field: a `contenteditable` editor, or any host that measures its
 * own caret. The menu cannot read such a host's text or selection, so the host supplies the two
 * things the menu needs. `element` receives the keys and carries the combobox attributes while
 * the menu is open; `getCaretRect` returns the caret's viewport rectangle (a collapsed
 * `Range`'s `getBoundingClientRect()` for a `contenteditable`), or `null` when it has none, in
 * which case the menu falls back to `element`'s own box. The menu reads it on every reposition
 * and again on each input, click, key release and selection change from `element`; hand it a
 * new source object to force an immediate read.
 */
export type CommandMenuCaretSource = {
  /** The editing surface. It keeps focus while the menu is open. */
  element: HTMLElement;
  /** The caret's viewport rectangle, read live. */
  getCaretRect: () => DOMRectReadOnly | null;
};

/** Props every anchor kind shares. */
type CommandMenuSharedProps = {
  /** Stable listbox id. Defaults to a generated component id. */
  listboxId?: string;
  /** Open state. Bindable. Default `false`. */
  open?: boolean;
  /** Query text after the trigger character. Bindable. Default `''`. */
  query?: string;
  /** Render command items for the current query. */
  items: Snippet<[{ query: string }]>;
  /** Optional empty state rendered after item registration settles. */
  empty?: Snippet;
  /** Caret-relative placement. Default `'bottom-start'`. */
  placement?: PopoverPlacement;
  /** Distance in px between the caret and menu. Default `6`. */
  offset?: number;
  /** Accessible listbox label. Default `'Commands'`. */
  label?: string;
  /** Invoked when an enabled command is activated. */
  onSelect?: (detail: CommandMenuSelection) => void;
  /** Called with the new state when the menu closes itself. Not called when the parent sets `open`. */
  onOpenChange?: (open: boolean) => void;
  /** Invoked when Escape or outside pointerdown dismisses the menu. */
  onDismiss?: () => void;
  /** One-way state output for host-owned field ARIA. */
  onStateChange?: (state: CommandMenuState) => void;
  /** Class merged with `.cinder-command-menu`. */
  class?: string;
};

/** The menu anchored to an `<input>` or `<textarea>`. */
type CommandMenuTextFieldProps = CommandMenuSharedProps & {
  /**
   * The caret-position anchor: a text field, or a caret source (`{ element, getCaretRect }`) for
   * a `contenteditable` or any host that measures its own caret. `caretIndex` and `onComplete`
   * are for text fields only.
   */
  anchor: HTMLInputElement | HTMLTextAreaElement | null;
  /**
   * Caret offset within the anchor value. Optional — when omitted, it's
   * derived from the anchor's live `selectionEnd`. Consumers that already
   * track trigger-relative caret state (e.g. from `detectTrigger`) may keep
   * passing it explicitly; the derivation exists for hosts that don't need
   * anything more precise than "where the caret currently is."
   */
  caretIndex?: number;
  /**
   * Invoked when the user accepts inline ghost-text completion. Passing this
   * prop is what enables the feature — omit it and no ghost text ever
   * renders. See `command-menu.a11y.md` for the full keyboard model.
   */
  onComplete?: (detail: CommandMenuCompletion) => void;
};

/**
 * The menu anchored to a caret source. Ghost-text completion is a text field feature, so
 * `onComplete` is a type error here, and `caretIndex` has no meaning without a text value.
 */
type CommandMenuCaretSourceProps = CommandMenuSharedProps & {
  /** The host's key-receiving element and caret rectangle. */
  anchor: CommandMenuCaretSource | null;
  caretIndex?: never;
  onComplete?: never;
};

export type CommandMenuProps = CommandMenuTextFieldProps | CommandMenuCaretSourceProps;
