/**
 * Types for the Milkdown editor integration.
 *
 * This module defines the public API surface for the editor,
 * including configuration, handle interface, and selection state.
 *
 * Placeholder types (DEP-582/DEP-583) live in `@lostgradient/markdown`'s
 * `templates/types.ts` — split from this module when `@cinder/editor` was
 * dissolved, since they are consumed by the headless template pipeline too.
 */

import type { Root } from '@lostgradient/markdown';
import type { MilkdownPlugin } from '@milkdown/ctx';
import type { Editor } from '@milkdown/kit/core';
import type { EditorView } from '@milkdown/kit/prose/view';
import type { PlaceholderEditorConfiguration } from './template-placeholder-configuration.ts';

/**
 * Source coordinate for a position in markdown text.
 */
export type SourcePosition = {
  /** 1-indexed line number */
  line: number;
  /** 1-indexed column number */
  column: number;
  /** 0-indexed UTF-16 character offset */
  offset: number;
};

/** Options for one reference scheme. */
export interface ReferenceSchemeOptions {
  /**
   * What the scheme names, such as `Session` or `Tool`. A chip's accessible name is its kind
   * followed by its label (`Session Planning`); without a kind it is the label alone.
   */
  kind?: string;
}

/**
 * The reference schemes an editor turns into chips, by scheme. Schemes are case-insensitive. A
 * scheme that names a web resource (`http`, `https`, `mailto`, `tel`, `javascript` and the
 * like) is ignored: those links always stay ordinary links.
 */
export type ReferenceSchemes = Readonly<Record<string, ReferenceSchemeOptions>>;

/**
 * A reference chip's content. It is stored in Markdown as `[label](scheme:id)`. The editor shows
 * the label and nothing else about what the reference points to.
 */
export interface EditorReference {
  /** The text the chip shows. One line. */
  label: string;
  /** A configured reference scheme. */
  scheme: string;
  /** Everything after `scheme:` in the stored link. No whitespace. */
  id: string;
}

/** What replaces the text before the caret: plain text, or a reference chip. */
export type CaretReplacement = string | EditorReference;

/**
 * What a host needs to know about the caret to drive completion. Positions in
 * `textBeforeCaret` are UTF-16 offsets into the text block, and a reference chip or a hard
 * break counts as one character (U+FFFC and a newline), so its length is the length
 * `replaceBeforeCaret` takes.
 */
export interface CaretContext {
  /** The text of the text block the caret is in, up to the caret. Empty when there is none. */
  textBeforeCaret: string;
  /** Whether the caret is inside a code block or inline code. */
  inCode: boolean;
  /** Whether the selection is collapsed to a caret. */
  collapsed: boolean;
}

/**
 * Editor configuration options.
 */
export interface EditorConfig {
  /** Initial markdown content */
  initialContent?: string;
  /** Read-only mode (no editing allowed) */
  readonly?: boolean;
  /** Accessible label for the editor (applied to ProseMirror element) */
  ariaLabel?: string;
  /** Debounce interval for onchange callback (ms) */
  changeDebounceMs?: number;
  /** Callback when content changes (debounced) */
  onchange?: (markdown: string) => void;
  /** Called as each edit made in the editor lands, before the debounced `onchange` reports it */
  ondocumentedit?: () => void;
  /** Callback when selection changes */
  onselectionchange?: (selection: EditorSelection | null) => void;
  /** Callback when link keyboard shortcut (Mod-k) is pressed */
  onlinkshortcut?: () => void;
  /** Callback when comment shortcut (Ctrl-Alt-c) is pressed (DEP-47) */
  onCommentShortcut?: () => void;
  /**
   * Additional Milkdown plugins to load.
   *
   * Use this for comment anchoring, decorations, and other extensions.
   * Plugins are applied after the core plugins (commonmark, gfm, history, listener).
   *
   * @example
   * ```typescript
   * plugins: [createAnchorPlugin(threads)]
   * ```
   */
  plugins?: MilkdownPlugin[];

  /**
   * Placeholder configuration installed when the editor is created: either
   * high-level `definitions` or the low-level `completion`/`decoration`
   * options, never both. Replace it later with
   * {@link EditorState.setPlaceholderConfiguration}.
   */
  placeholders?: PlaceholderEditorConfiguration;

  /** ID for the placeholder completion listbox; option IDs append `-${path}`. */
  placeholderListboxId?: string;

  /** Receives text for a persistent polite status region describing completion results. */
  onPlaceholderStatusChange?: (message: string) => void;

  /**
   * Reference schemes whose `[label](scheme:id)` links load as reference chips. Read when the
   * editor is created. With none configured, links stay ordinary links.
   */
  referenceSchemes?: ReferenceSchemes;

  /**
   * Read a bare address (GFM's literal autolink) as the text it is, as typing it leaves it, so a
   * document set to `https://example.com/a_b` sends it back as given. A message composer turns
   * this on; by default a bare address loads as a link. Read when the editor is created.
   */
  bareAddressesAsText?: boolean;

  /**
   * Called after every change of the caret context: the text before the caret, whether the caret
   * is in code, or whether the selection is collapsed. Called synchronously while the editor
   * updates, so do not dispatch to the editor from it; read, and defer any edit.
   */
  oncaretcontextchange?: (context: CaretContext) => void;

  /**
   * Called with every `keydown` in the editor before the editor's own keymaps and completion
   * handle it. Return `true` to take the key: the editor ignores it and prevents its default
   * action. Propagation is not stopped, so the host's own listeners still see it.
   */
  onbeforekeydown?: (event: KeyboardEvent) => boolean | void;
}

/**
 * Selection state exposed to consumers.
 * Used for comment anchoring (DEP-39) and suggested edits (DEP-43).
 */
export interface EditorSelection {
  /** ProseMirror start position */
  from: number;
  /** ProseMirror end position */
  to: number;
  /** Is the selection collapsed (cursor only)? */
  isCollapsed: boolean;
  /** Mapped to mdast position via bridge (when available) */
  sourcePosition?: SourcePosition | null;
}

/**
 * Imperative handle for external control of the editor.
 * Exposed via bind:this on the component.
 */
export interface EditorHandle {
  /** Focus the editor */
  focus(): void;

  /** Get current markdown content */
  getMarkdown(): string;

  /** Set markdown content (replaces entire document) */
  setMarkdown(content: string): void;

  /** Get current mdast AST (via DEP-35 pipeline) */
  getAst(): Root;

  /** Get current selection state */
  getSelection(): EditorSelection | null;

  /** Get the caret context a host drives completion from */
  getCaretContext(): CaretContext | null;

  /** Get the caret's viewport rectangle, or `null` when it has none */
  getCaretRect(): DOMRect | null;

  /** Get the editable element: the one that receives keys and carries the editor's role */
  getEditableElement(): HTMLElement | null;

  /**
   * Replace the `length` characters of text ending at the caret with plain text or a reference
   * chip, as one undo step, leaving the caret after the inserted content. Returns `false`, and
   * changes nothing, when it cannot.
   */
  replaceBeforeCaret(length: number, replacement: CaretReplacement): boolean;

  /**
   * Direct access to ProseMirror EditorView.
   * Advanced use only - for DEP-39/43 integration.
   */
  readonly view: EditorView | null;

  /**
   * Direct access to Milkdown Editor instance.
   * Advanced use only.
   */
  readonly editor: Editor | null;
}

/**
 * Internal state for the editor attachment.
 */
export interface EditorState {
  editor: Editor;
  view: EditorView;
  focus(): void;
  getMarkdown(): string;
  /** Whether a live document change is awaiting the debounced onchange callback. */
  hasPendingInternalChange(): boolean;
  setMarkdown(content: string): void;
  /**
   * Take a live document change that is still waiting for its debounced
   * `onchange`: cancel that notification and return the serialized Markdown,
   * or `null` when nothing is pending. Milkdown's listener may still report
   * the same document afterwards; that late report never reaches `onchange`.
   */
  flushPendingChange(): string | null;
  /**
   * Replace the document as a new baseline: the undo history is emptied, the
   * caret moves to the end, pending and late change notifications are
   * dropped, and the current placeholder configuration stays installed. No
   * `onchange` fires.
   */
  resetDocument(content: string): void;
  /**
   * Replace the placeholder configuration without recreating the editor.
   * Installs it with a metadata-only transaction that adds no undo history,
   * leaves the document and selection unchanged and fires no content
   * callback. Passing the object that is already installed does nothing.
   */
  setPlaceholderConfiguration(configuration: PlaceholderEditorConfiguration | undefined): void;
  /** The caret context at the current selection. */
  getCaretContext(): CaretContext;
  /** The caret's viewport rectangle, or `null` when the editor has no layout for it. */
  getCaretRect(): DOMRect | null;
  /**
   * Replace the `length` characters of text ending at the caret with plain text or a reference
   * chip, as one undo step, leaving the caret after the inserted content. Returns `false`, and
   * changes nothing, when the selection is not a caret, `length` reaches before the start of
   * the text block, the editor is readonly, or the reference is not a configured scheme with a
   * one-line label and an id without whitespace.
   */
  replaceBeforeCaret(length: number, replacement: CaretReplacement): boolean;
  /** Clear any pending debounce timers (called on destroy) */
  clearPendingTimers(): void;
  /** Mark the editor as destroyed to prevent callbacks from firing after cleanup */
  markDestroyed(): void;
}

/**
 * Options for the editor attachment factory.
 */
export interface EditorAttachmentOptions {
  /** Get initial markdown value */
  getInitialValue: () => string;
  /** Get current readonly state */
  getReadonly: () => boolean;
  /** Get accessible label for the editor */
  getAriaLabel: () => string;
  /** Called when editor is ready */
  onready?: (state: EditorState) => void;
  /** Called when document changes (debounced) */
  onchange?: (markdown: string) => void;
  /** Called as each edit made in the editor lands, before `onchange` reports it */
  ondocumentedit?: () => void;
  /** Called when selection changes */
  onselectionchange?: (selection: EditorSelection | null) => void;
  /** Called when link keyboard shortcut (Mod-k) is pressed */
  onlinkshortcut?: () => void;
  /** Called when comment shortcut (Ctrl-Alt-c) is pressed (DEP-47) */
  onCommentShortcut?: () => void;
  /** Debounce delay for onchange in ms */
  debounceMs?: number;
  /**
   * Additional Milkdown plugins to load.
   * Used for comment anchoring (DEP-39), decorations, and other extensions.
   */
  getPlugins?: () => MilkdownPlugin[];

  /**
   * Get the placeholder configuration. Read when the editor is created and
   * tracked afterwards: each new configuration object is installed in the
   * live editor without recreating it.
   */
  getPlaceholderConfiguration?: () => PlaceholderEditorConfiguration | undefined;

  /** ID for the placeholder completion listbox. */
  placeholderListboxId?: string;

  /** Receives text for a persistent polite status region describing completion results. */
  onPlaceholderStatusChange?: (message: string) => void;

  /** Get the reference schemes. Read when the editor is created. */
  getReferenceSchemes?: () => ReferenceSchemes | undefined;

  /** Called after every change of the caret context. */
  oncaretcontextchange?: (context: CaretContext) => void;

  /** Called with every `keydown` before the editor's keymaps; return `true` to take the key. */
  onbeforekeydown?: (event: KeyboardEvent) => boolean | void;
}

/** Default debounce for content changes (matches DiffViewer) */
export const DEFAULT_DEBOUNCE_MS = 300;
