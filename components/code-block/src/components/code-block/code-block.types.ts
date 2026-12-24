import type { Highlighter } from '@lostgradient/foundation/utilities/highlighter.ts';

/** How loud a note on a line is. A note on a line that is wrong is `danger`; the default. */
export type CodeBlockAnnotationTone = 'danger' | 'warning' | 'info';

/**
 * A note that belongs to one line of the code, drawn under it.
 *
 * The line's row takes the tone's tint, and the message sits directly beneath with a glyph, so a
 * file problem is read at the line it names. It is presentation only: the copied text is the
 * code, without line numbers or notes.
 */
export interface CodeBlockAnnotation {
  /** The one-based line the note belongs to. A line past the end of the code is ignored. */
  line: number;
  /** The note shown under the line. */
  message: string;
  /** The tone of the tint and the glyph. Defaults to `'danger'`. @default 'danger' */
  tone?: CodeBlockAnnotationTone;
}

/**
 * Props for the CodeBlock component.
 *
 * Renders preformatted code in a `<pre><code>` element. The plain (un-highlighted)
 * path is Svelte-text-interpolated, so HTML entities are escaped automatically.
 *
 * CodeBlock imports no highlighter of its own. When `language` is set it
 * highlights with its `highlighter` prop, else with the highlighter an ancestor
 * published through `setCodeHighlighterContext`, and with neither it renders
 * the escaped plain fallback. A highlighter that returns a string runs during
 * server rendering, so the server HTML is highlighted, and so does
 * `highlightedHtml`. A highlighter that returns a promise leaves the server HTML
 * plain and highlights after mount: colorization may appear after first paint,
 * but the stable viewport keeps the block's layout from moving. Pass
 * `highlight={false}` to keep `language` semantics (the language label) with
 * zero highlighting.
 */
export type CodeBlockProps = {
  /** The code to render. */
  code: string;
  /** Optional language label rendered above the code (there is no header bar); also selects the grammar for highlighting. */
  language?: string;
  /**
   * Whether to highlight. Defaults to `true` whenever `language` is set and a
   * highlighter resolves from the `highlighter` prop or from context.
   *
   * `highlight={false}` is an absolute off switch: it disables ALL
   * highlighting — including `highlightedHtml`, an explicit `highlighter` prop
   * and a context highlighter. The block renders the escaped plain
   * `<pre><code>` fallback while keeping the `language` label. With an
   * asynchronous highlighter, colorization may appear after first paint, but
   * the block keeps stable layout metrics.
   */
  highlight?: boolean;
  /**
   * Highlighter for this instance. Receives `(code, language)` and returns an
   * HTML string (sync or async). Takes precedence over a highlighter an
   * ancestor published through `setCodeHighlighterContext`; with neither, the
   * block renders unhighlighted.
   *
   * @security The returned string is rendered VERBATIM via `{@html}` — it is a
   * trusted-HTML boundary. The highlighter MUST escape any user- or
   * caller-provided `code` before returning markup, or it opens an
   * HTML-injection / XSS hole. cinder's only safety guarantee is that the
   * bundled `@lostgradient/cinder` adapter WITH DEFAULT OPTIONS escapes
   * code text; a custom `highlighter` (and Shiki with custom transformers /
   * decorations / raw-HTML options) is caller-owned and not vouched for. Use
   * `highlight={false}` when you want guaranteed-escaped plaintext.
   */
  highlighter?: Highlighter;
  /**
   * HTML highlighted ahead of time, such as by Shiki at build time. It wins over `highlighter`,
   * which is then never called, and needs no `language`. An empty string counts as not given. It is
   * ignored while `streaming` and with
   * `highlight={false}`. Line numbers and notes need one `<span class="line">` per line, as Shiki
   * draws. The code that is copied is still `code`.
   *
   * @security Trusted and NOT sanitized: the string is inserted VERBATIM via `{@html}`. Pass only
   * HTML that your own highlighter produced, with the code escaped.
   */
  highlightedHtml?: string;
  /**
   * `'theme'` gives the whole block the highlighter's own background and text color, read from the
   * inline style of the highlighted `<pre>`, so a dark theme stays dark on a light page. Code that
   * is not highlighted keeps the default surface. Defaults to `'default'`. @default 'default'
   */
  surface?: 'default' | 'theme';
  /** When true, render an icon-only copy button above the code. The block has no header bar or frame. */
  copyable?: boolean;
  /**
   * Float the copy button (and the language label, when shown) over the top inline-end corner of
   * the code instead of giving them a row above it. Unset, the copy button floats whenever no
   * language label is visible, so a block with only Copy has no header row; with a visible
   * language label it shares a row with it. Pass `true` or `false` to choose either way.
   */
  copyFloating?: boolean;
  /**
   * The accessible name of the copy button, also its tooltip. Defaults to "Copy code", or "Copy
   * SQL code" when `language` is set, an acronym such as JSON or SQL in its canonical spelling.
   * Say what is copied when the page has more than one block ("Copy the Claude Code command").
   */
  copyLabel?: string;
  /**
   * Whether to render the language label above the code. Default `true`.
   * Pass `false` to keep `language`-driven highlighting without the visible
   * label; with `copyable` also unset, nothing renders above the code.
   */
  languageLabelVisible?: boolean;
  /**
   * The code is still arriving, as in a streamed reply with an open fence. A caret follows the
   * final character, `streamingLabel` shows where the copy button will be, the copy button is
   * withheld, and the bottom edge is dashed. Highlighting waits until it is `false`. Defaults to
   * `false`. @default false
   */
  streaming?: boolean;
  /** The status shown while `streaming`. Defaults to `'Writing…'`. @default 'Writing…' */
  streamingLabel?: string;
  /**
   * Adds the shared scroll-driven fade classes to the horizontal (inline) edges of the code
   * viewport. Every block that overflows already ends in a cue at its end edge, whatever this is:
   * the block reports (`data-cinder-overflows-inline-end`) that code runs past that edge, so no
   * line is cut mid-glyph without a sign that it continues. Presentation-only. Defaults to
   * `false`.
   */
  scrollFadeVisible?: boolean;
  /**
   * Number each line of the code. The numbers are drawn in the left gutter, kept out of the copied
   * text and out of the accessibility tree, and a wrapped line is numbered once. Defaults to
   * `false`. @default false
   */
  lineNumbers?: boolean;
  /**
   * Notes drawn under specific lines, such as the line a file problem points at. Works with
   * highlighted and plain code alike. Pass a new array to change them.
   */
  annotations?: readonly CodeBlockAnnotation[];
  /**
   * The name of the file the code is from, shown in a header with the language label and copy
   * button (the copy button does not float over a named block). A name too wide for the header is
   * shortened in the middle, so its last segment stays visible, and its full text names the block.
   */
  filename?: string;
  /**
   * The lines to mark with a bar and a background: numbers and `[start, end]` pairs, one-based and
   * inclusive, counting the lines of `code`. A range that is backwards, reaches outside the code or
   * is not whole numbers is ignored, with a warning in development.
   */
  highlightedLines?: readonly (number | readonly [number, number])[];
  /**
   * Wrap a line longer than the block instead of scrolling it sideways. Defaults to `false`, which
   * keeps the block a fixed-width box that scrolls inside itself with a visible scrollbar.
   * @default false
   */
  wrap?: boolean;
  /** Additional class names merged with `.cinder-code-block`. */
  class?: string;
};
