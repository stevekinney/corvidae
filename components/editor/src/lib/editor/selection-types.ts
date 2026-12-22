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
 * Active marks at the current selection.
 */
export interface ActiveMarks {
  bold: boolean;
  italic: boolean;
  code: boolean;
  strikethrough: boolean;
  link: boolean;
}

/**
 * Current block type at the selection.
 *
 * Uses a discriminated union to ensure type safety - you can't have
 * a paragraph with a headingLevel or a blockquote with a listType.
 */
export type ActiveBlockType =
  | { type: 'paragraph' }
  | { type: 'heading'; headingLevel: 1 | 2 | 3 | 4 | 5 | 6 }
  | { type: 'blockquote' }
  | { type: 'codeBlock' }
  | { type: 'listItem'; listType?: 'bullet' | 'ordered' | 'task' }
  | { type: 'unknown' };
