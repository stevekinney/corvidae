/**
 * Line numbers and notes for highlighted code.
 *
 * A highlighter hands CodeBlock one HTML string, so the block cannot number its lines while it
 * renders them. `markCodeLines` rewrites the string itself: it finds the line elements the
 * highlighter drew (Shiki wraps each line in `<span class="line">`), marks them as CodeBlock lines
 * so one stylesheet numbers plain and highlighted code alike, and writes each note after its line.
 * It reads no DOM, so the server and the browser draw the same HTML with the same function.
 */
import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
import type { Attachment } from 'svelte/attachments';
import type { CodeBlockAnnotation, CodeBlockAnnotationTone } from './code-block.types.ts';

/** The icon paths for each tone: a triangle for a problem, a circled letter for information. */
const glyphs: Record<CodeBlockAnnotationTone, readonly string[]> = {
  danger: [
    'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3',
    'M12 9v4',
    'M12 17h.01',
  ],
  warning: [
    'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3',
    'M12 9v4',
    'M12 17h.01',
  ],
  info: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 16v-4', 'M12 8h.01'],
};

/** The class a token takes when its text is a numeric literal. */
export const numberTokenClass = 'cinder-code-block__number';

/** A number as a source file writes it: optional sign, digits with a point, an exponent. */
const numericLiteral = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * An attachment that tags the tokens of highlighted code that are numeric literals.
 *
 * A Shiki theme paints a number in the hue it uses for JSON keys, booleans and `null`, so a value
 * never reads as one class of its own. A token carries only an inline color, and a stylesheet
 * cannot read its text, so the text is read here and the token marked; the stylesheet then gives a
 * marked token the number role in dark mode. Only a token that holds nothing but the number is
 * marked, so a string, a comment or an identifier that merely contains digits never is.
 */
export const markNumericTokens: Attachment<HTMLElement> = (container) => {
  const marked: HTMLElement[] = [];
  for (const token of container.querySelectorAll<HTMLElement>('pre code span[style]')) {
    if (token.childElementCount > 0 || token.classList.contains('line')) continue;
    if (!numericLiteral.test(token.textContent.trim())) continue;
    token.classList.add(numberTokenClass);
    marked.push(token);
  }
  return () => {
    for (const token of marked) token.classList.remove(numberTokenClass);
  };
};

/** A command-line flag: one or two hyphens that start a word, then the flag's name. */
const flagPattern = /(?<![\w-])-{1,2}[A-Za-z][\w-]*/g;

/** The class a flag takes so a wrapping block keeps it on one line. */
export const flagClass = 'cinder-code-block__flag';

/**
 * Cuts `text` into runs of plain text and flags. A browser may break a line after a hyphen, so
 * `--notify` can end one line in `--` and begin the next with `notify`; the caller draws each flag
 * in an element that never breaks. The runs joined are exactly `text`.
 */
export function splitFlags(text: string): { text: string; flag: boolean }[] {
  const runs: { text: string; flag: boolean }[] = [];
  let last = 0;
  for (const match of text.matchAll(flagPattern)) {
    if (match.index > last) runs.push({ text: text.slice(last, match.index), flag: false });
    runs.push({ text: match[0], flag: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) runs.push({ text: text.slice(last), flag: false });
  return runs;
}

/**
 * Highlighted code is fresh DOM, so its text nodes can be cut: each flag is wrapped in its own
 * element, and the copied text is unchanged. A token the highlighter splits across two elements is
 * left alone.
 */
export const keepFlagsWhole: Attachment<HTMLElement> = (container) => {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node instanceof Text) nodes.push(node);
  }
  for (const node of nodes) {
    const runs = splitFlags(node.data);
    if (!runs.some((run) => run.flag)) continue;
    const fragment = document.createDocumentFragment();
    for (const run of runs) {
      if (!run.flag) {
        fragment.append(run.text);
        continue;
      }
      const flag = document.createElement('span');
      flag.className = flagClass;
      flag.textContent = run.text;
      fragment.append(flag);
    }
    node.replaceWith(fragment);
  }
};

/** The characters a wrapping block may break after (whitespace is a place to break of its own). */
const BREAK_AFTER = new Set(['/', '.', ':', '-', '"']);

/** The punctuation a break never falls in front of: it stays with the character before it. */
const NEVER_BEFORE = new Set(['/', '.', ':', '-', '"', ',', ';', ')', ']', '}']);

const isSpace = (character: string | undefined): boolean =>
  character === undefined || /\s/.test(character);

const isWord = (character: string | undefined): boolean =>
  character !== undefined && /[\p{L}\p{N}_]/u.test(character);

/** Whether a wrapping block may break between `text[index]` and the character after it. */
function breaksAfter(text: string, index: number): boolean {
  const character = text[index];
  const next = text[index + 1];
  if (character === undefined || next === undefined || !BREAK_AFTER.has(character)) return false;
  if (isSpace(next) || NEVER_BEFORE.has(next)) return false;
  const before = text[index - 1];
  switch (character) {
    // `://`, `/.well-known` and `a/b` are runs of punctuation: the break falls after the run.
    case '/':
    case ':':
      return true;
    // A dot that ends a name or a number, never a leading dot (`.env`) or an ellipsis.
    case '.':
      return !isSpace(before) && !BREAK_AFTER.has(before ?? ' ');
    // A hyphen inside a word, never a flag's dashes or a minus sign.
    case '-':
      return isWord(before) && isWord(next);
    // A quote that closes a word; one that opens a string stays in front of what it holds.
    default:
      return isWord(before) || before === '/' || before === '.';
  }
}

/**
 * Cuts `text` after each place a wrapping block may break. A browser offers no break after a slash
 * or a colon, so a URL longer than the line is cut wherever the line ends (`…/bureau/m` and `cp`).
 * The places are after `/`, `.`, `:`, `-` and a closing `"`; whitespace needs none. The pieces
 * joined are exactly `text`: nothing is added to the text that is shown and copied.
 */
function breakPoints(text: string): string[] {
  const pieces: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length - 1; index += 1) {
    if (!breaksAfter(text, index)) continue;
    pieces.push(text.slice(start, index + 1));
    start = index + 1;
  }
  pieces.push(text.slice(start));
  return pieces;
}

/** The class a word takes when it has places to break, so a wrapping block keeps it in one box. */
const wordClass = 'cinder-code-block__word';

/** A run of text, the pieces it may break between, and whether it is drawn in a box of its own. */
export interface WordRun {
  readonly text: string;
  readonly pieces: string[];
  readonly boxed: boolean;
}

/** Closing punctuation with nothing else in it: the ` },` that ends `"type": "string" },`. */
const ONLY_CLOSING = /^[,;:.)\]}"'”’»›]+$/u;

/**
 * The same, with the spaces that part it from the word before it on its line. A straight quote or a
 * backtick after a space opens a string and never closes one.
 */
const SPACED_CLOSING = /^[^\S\n]+[,;:.)\]}”’»›]+$/u;

/** Quotes that end a run of text and open the string after it: at its start, or after `(` or a space. */
const OPENING_QUOTES = /(?<=^|[\s([{=:,])["'`]+$/;

/**
 * Cuts `text` into its words and the whitespace between them, each word with the pieces it may break
 * between: a word with one piece has no place to break and is drawn as plain text, and one with
 * more is drawn in a box of its own (`wordClass`). Closing punctuation that ends a line after a space
 * shares the box of the word before it, so it never wraps to a row of its own. The runs joined are
 * exactly `text`.
 */
export function splitWords(text: string): WordRun[] {
  const parts = text.split(/(\s+)/).filter((run) => run !== '');
  const runs: WordRun[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index] ?? '';
    if (/^\s/.test(part)) {
      runs.push({ text: part, pieces: [part], boxed: false });
      continue;
    }
    const pieces = breakPoints(part);
    // A line can close more than once (`"done." } },`), so every closing part up to its end counts.
    let end = index + 1;
    while (SPACED_CLOSING.test((parts[end] ?? '') + (parts[end + 1] ?? ''))) end += 2;
    const endsLine = parts[end]?.includes('\n') ?? true;
    if (end > index + 1 && endsLine && !ONLY_CLOSING.test(part)) {
      const closing = parts.slice(index + 1, end).join('');
      const last = pieces.pop() ?? '';
      runs.push({ text: part + closing, pieces: [...pieces, last + closing], boxed: true });
      index = end - 1;
      continue;
    }
    runs.push({ text: part, pieces, boxed: pieces.length > 1 });
  }
  return runs;
}

/** Text a block must leave as it is: a flag (one atomic box) and a note (prose, not code). */
const KEEP_WHOLE = `.${flagClass}, small`;

/**
 * Highlighted code is fresh DOM, so each word that has places to break can be put in a box of its
 * own with a break opportunity (`<wbr>`, which adds no character to the copied text) after each
 * piece. A wrapping block uses it so a long URL that fits a row moves to it whole, and one that is
 * wider than a row breaks at a slash or a dot, never inside a word. Flags and notes are left alone.
 */
export const allowBreaksAtPunctuation: Attachment<HTMLElement> = (container) => {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node instanceof Text && node.parentElement?.closest(KEEP_WHOLE) == null) nodes.push(node);
  }
  const boxes: HTMLElement[] = [];
  for (const [position, node] of nodes.entries()) {
    const next = nodes[position + 1];
    // The next token closes this one after a space (`"string"`, then ` }`): its last word needs a box
    // for that token to join.
    const closes = next !== undefined && sameLine(node, next) && SPACED_CLOSING.test(next.data);
    const split = splitWords(node.data);
    const runs = split.map((run, index) =>
      closes && index === split.length - 1 && /\S$/.test(run.text) ? { ...run, boxed: true } : run,
    );
    if (!runs.some((run) => run.boxed)) continue;
    const fragment = document.createDocumentFragment();
    for (const run of runs) {
      if (!run.boxed) {
        fragment.append(run.text);
        continue;
      }
      const box = document.createElement('span');
      box.className = wordClass;
      for (const [index, piece] of run.pieces.entries()) {
        box.append(piece);
        if (index < run.pieces.length - 1) box.append(document.createElement('wbr'));
      }
      boxes.push(box);
      fragment.append(box);
    }
    node.replaceWith(fragment);
  }
  const moves: Move[] = [];
  for (const box of boxes) {
    const opening = takeOpeningQuotes(container, box);
    if (opening !== undefined) moves.push(opening);
  }
  for (const box of boxes) {
    // A line can close in more than one token (` }`, then `,`), so each one that follows joins.
    for (
      let move = joinClosingPunctuation(container, box);
      move !== undefined;
      move = joinClosingPunctuation(container, box)
    ) {
      moves.push(move);
    }
  }
  return () => {
    for (const { node, parent, before, copy } of moves.toReversed()) {
      parent.insertBefore(node, before);
      copy?.parentNode?.removeChild(copy);
    }
    // Merged only once every move is undone: merging removes text nodes a move refers to.
    for (const { parent } of moves) parent.normalize();
    for (const box of boxes) box.replaceWith(box.textContent);
  };
};

/** Punctuation that closes what comes before it, with no letter, digit or space: `,`, `);`, `"]`. */
const CLOSING_PUNCTUATION = /^[^\s\p{L}\p{N}]+/u;

/** A node moved into a box, and where the cleanup puts it back. */
interface Move {
  readonly node: Node;
  readonly parent: Node;
  readonly before: Node | null;
  /** The token made to carry it, which the cleanup removes. */
  readonly copy?: Node;
}

/** Whether two text nodes are on one line of highlighted code. */
const sameLine = (first: Text, second: Text): boolean =>
  !first.data.includes('\n') &&
  first.parentElement?.closest('.line') === second.parentElement?.closest('.line');

/**
 * A highlighter may give the quote that opens a string a token of its own, outside the box of the
 * string's text, where a row can end between the two. Moves it to the front of `box`, in its own
 * token so it keeps its color.
 */
function takeOpeningQuotes(container: HTMLElement, box: HTMLElement): Move | undefined {
  let first: Node | null = box.firstChild;
  while (first?.firstChild != null) first = first.firstChild;
  if (!(first instanceof Text)) return undefined;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  walker.currentNode = first;
  const previous = walker.previousNode();
  if (!(previous instanceof Text) || !sameLine(previous, first)) return undefined;
  if (previous.parentElement?.closest(`${KEEP_WHOLE}, .${wordClass}`)) return undefined;
  const match = OPENING_QUOTES.exec(previous.data);
  if (match === null) return undefined;
  // The quote is cut from whatever leads it.
  const quote = match.index > 0 ? previous.splitText(match.index) : previous;
  return moveIntoBox(container, box, quote, 'prepend');
}

/**
 * A highlighter gives a comma after a string a token of its own, outside the string's box. A URL
 * wider than the row fills its box, so that token could only start the next row, alone. Moves the
 * punctuation that directly follows `box`, or closes it after a space, into it, in its own token so
 * it keeps its colour, and says where it came from so the cleanup can put it back.
 */
function joinClosingPunctuation(container: HTMLElement, box: HTMLElement): Move | undefined {
  let last: Node | null = box.lastChild;
  while (last?.lastChild != null) last = last.lastChild;
  if (last === null) return undefined;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  walker.currentNode = last;
  const next = walker.nextNode();
  if (!(next instanceof Text) || next.parentElement?.closest(KEEP_WHOLE)) return undefined;
  if (last instanceof Text && !sameLine(last, next)) return undefined;
  // A token that closes a string and its line (`') };`) has a box of its own with no word in it,
  // which a row can end in front of: the whole box joins.
  const closingBox = next.parentElement?.closest(`.${wordClass}`);
  if (closingBox != null) {
    // A box that already holds this one has this text in it: there is nothing to move.
    if (closingBox.contains(box)) return undefined;
    if (/[\p{L}\p{N}]/u.test(closingBox.textContent)) return undefined;
    return moveIntoBox(container, box, closingBox, 'append');
  }
  // A quote that opens the next string, as in `('`, stays with that string.
  const punctuation = (CLOSING_PUNCTUATION.exec(next.data) ??
    SPACED_CLOSING.exec(next.data))?.[0].replace(/(?<=[([{=:,])["'`]+$/, '');
  if (punctuation === undefined || punctuation === '') return undefined;
  if (punctuation.length < next.data.length) next.splitText(punctuation.length);
  return moveIntoBox(container, box, next, 'append');
}

/**
 * Moves `content`, the text or box next to `box` in reading order and never a node that holds it, to
 * one end of `box`, in the color it was drawn in: its token goes along when it holds nothing else,
 * and a copy of the token goes along when it does.
 */
function moveIntoBox(
  container: HTMLElement,
  box: HTMLElement,
  content: ChildNode,
  place: 'append' | 'prepend',
): Move | undefined {
  const token = content.parentElement;
  const alone = token !== null && token !== container && token.childNodes.length === 1;
  const node = alone ? token : content;
  const parent = node.parentNode;
  if (parent === null) return undefined;
  const before = node.nextSibling;
  const copy =
    !alone && token?.matches('span[style]:not(.line)') === true
      ? token.cloneNode(false)
      : undefined;
  copy?.appendChild(node);
  box[place](copy ?? node);
  return copy === undefined ? { node, parent, before } : { node, parent, before, copy };
}

/**
 * How far a line is indented, in the two units a stylesheet can measure: spaces, and tabs (a tab is
 * as wide as `--cinder-type-tab-size`). A wrapped line hangs its further rows from this, so they sit
 * under the line's own text and not left of it.
 */
export function leadingIndent(text: string): { spaces: number; tabs: number } {
  const indent = /^[ \t]*/.exec(text)?.[0] ?? '';
  const tabs = indent.split('\t').length - 1;
  return { spaces: indent.length - tabs, tabs };
}

/**
 * An attachment that records the indent of each line of highlighted code, for the hanging indent of
 * a wrapping block (plain code records its own, in the markup).
 */
export const hangWrappedLines: Attachment<HTMLElement> = (container) => {
  const lines = [...container.querySelectorAll<HTMLElement>('pre code > .line, code > .line')];
  for (const line of lines) {
    const { spaces, tabs } = leadingIndent(line.textContent ?? '');
    line.style.setProperty('--_cinder-code-block-indent-spaces', String(spaces));
    line.style.setProperty('--_cinder-code-block-indent-tabs', String(tabs));
  }
  return () => {
    for (const line of lines) {
      line.style.removeProperty('--_cinder-code-block-indent-spaces');
      line.style.removeProperty('--_cinder-code-block-indent-tabs');
    }
  };
};

/** The class a line takes when a note of this tone belongs to it. */
export function lineToneClass(tone: CodeBlockAnnotationTone): string {
  return `cinder-code-block__line--${tone}`;
}

/** The class a line takes when `highlightedLines` names it. */
export const highlightedLineClass = 'cinder-code-block__line--highlighted';

/** The class a note takes inside a highlighted range: its line and the next are both highlighted. */
export const highlightedNoteClass = 'cinder-code-block__annotation--highlighted';

/** The class a note takes for its tone. */
export function annotationToneClass(tone: CodeBlockAnnotationTone): string {
  return `cinder-code-block__annotation--${tone}`;
}

const escapedCharacters = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&#39;'],
]);

const escapeText = (text: string): string =>
  text.replaceAll(/[&<>"']/g, (character) => escapedCharacters.get(character) ?? character);

/**
 * A message as Svelte draws one in plain code: whatever a JavaScript caller passes is read as text,
 * and `null` or `undefined` as nothing.
 */
const messageText = (message: unknown): string => [message].join('');

/** The note's markup. A message is text, and a tone outside the three is drawn as `danger`. */
function annotationMarkup(annotation: CodeBlockAnnotation, inRange: boolean): string {
  const tone = toneOf(annotation);
  const paths = glyphs[tone].map((data) => `<path d="${data}"></path>`).join('');
  // A `<small>` and not a `<span>`: the stylesheet that keeps Shiki's own span backgrounds and
  // colors off the code (and swaps token colors in dark mode) targets every span in the block.
  return (
    `<small class="${classNames('cinder-code-block__annotation', annotationToneClass(tone), inRange && highlightedNoteClass)}" role="note">` +
    '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" ' +
    'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${paths}</svg>` +
    `<bdi>${escapeText(messageText(annotation.message))}</bdi></small>`
  );
}

function toneOf(annotation: CodeBlockAnnotation): CodeBlockAnnotationTone {
  const tone = annotation.tone ?? 'danger';
  return Object.hasOwn(glyphs, tone) ? tone : 'danger';
}

/** A tag (with its quoted attribute values, which may hold `>`) or a comment. */
const markupPattern = /<!--[\s\S]*?-->|<(\/?)([A-Za-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;

const attributePattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

const voidElements = new Set(['area', 'br', 'col', 'embed', 'hr', 'img', 'input', 'wbr']);

/** One line element of highlighted HTML: its opening tag, and where its closing tag ends. */
interface LineElement {
  readonly start: number;
  readonly openEnd: number;
  end: number;
}

function hasClass(attributes: string, name: string): boolean {
  for (const match of attributes.matchAll(attributePattern)) {
    if (match[1]?.toLowerCase() !== 'class') continue;
    return (match[2] ?? match[3] ?? match[4] ?? '').split(/\s+/).includes(name);
  }
  return false;
}

/** The elements with the class `line` that are children of a `<code>` element, in order. */
function findLines(html: string): LineElement[] {
  const lines: LineElement[] = [];
  const open: { name: string; line?: LineElement }[] = [];
  for (const match of html.matchAll(markupPattern)) {
    const [tag, slash, rawName, attributes = ''] = match;
    if (rawName === undefined) continue;
    const name = rawName.toLowerCase();
    const end = match.index + tag.length;
    if (slash === '/') {
      const position = open.findLastIndex((element) => element.name === name);
      if (position === -1) continue;
      // Only its own closing tag ends a line: one a parent's tag closes is left unended.
      const closed = open.splice(position)[0];
      if (closed?.line) closed.line.end = end;
      continue;
    }
    if (voidElements.has(name) || attributes.trimEnd().endsWith('/')) continue;
    const line =
      open.at(-1)?.name === 'code' && hasClass(attributes, 'line')
        ? { start: match.index, openEnd: end, end: -1 }
        : undefined;
    if (line) lines.push(line);
    open.push(line ? { name, line } : { name });
  }
  return lines;
}

/** `tag` with `classes` added to its class attribute. */
function addClasses(tag: string, classes: readonly string[]): string {
  return tag.replace(
    /(\sclass\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i,
    (_match, lead: string, double?: string, single?: string, bare?: string) =>
      `${lead}"${[double ?? single ?? bare ?? '', ...classes].join(' ')}"`,
  );
}

/** How many lines `code` has: the newline that ends it starts no further line. */
export function countLines(code: string): number {
  return (code.endsWith('\n') ? code.slice(0, -1) : code).split('\n').length;
}

/**
 * The one-based line numbers `ranges` names in code of `lineCount` lines. A number or a
 * `[start, end]` pair (inclusive) that is backwards, outside the code or not whole is left out and
 * reported to `ignore`.
 */
export function selectLines(
  ranges: readonly (number | readonly [number, number])[],
  lineCount: number,
  ignore: (range: number | readonly [number, number]) => void,
): Set<number> {
  const selected = new Set<number>();
  for (const range of ranges) {
    // A JavaScript caller can hand over `null` or an object, which is ignored like any bad range.
    const [start = Number.NaN, end = Number.NaN] = Array.isArray(range) ? range : [range, range];
    const valid =
      Number.isInteger(start) &&
      Number.isInteger(end) &&
      start >= 1 &&
      start <= end &&
      end <= lineCount;
    if (!valid) {
      ignore(range);
      continue;
    }
    for (let line = start; line <= end; line += 1) selected.add(line);
  }
  return selected;
}

/** A last segment this long or shorter is never shortened inside itself. */
const WHOLE_SEGMENT = 16;

/** How much of the end of a longer last segment stays visible: its extension and a little more. */
const SEGMENT_END = 10;

/**
 * Cuts a filename for shortening in the middle: the `directory` gives way first, then the `stem`
 * (the start of a long last segment), and the `end` is always shown. The parts joined are exactly
 * `filename`.
 */
export function splitFilename(filename: string): { directory: string; stem: string; end: string } {
  // The last separator with something after it, so a trailing slash stays with its segment.
  const separator = /[\\/](?=[^\\/]+[\\/]?$)/.exec(filename)?.index ?? -1;
  // Too short a directory to hold an ellipsis stays with the segment.
  const directory = separator > 3 ? filename.slice(0, separator) : '';
  // By code point, so a pair of surrogates is never cut apart.
  const rest = Array.from(filename.slice(directory.length));
  const kept = rest.length <= WHOLE_SEGMENT ? rest.length : SEGMENT_END;
  return {
    directory,
    stem: rest.slice(0, rest.length - kept).join(''),
    end: rest.slice(rest.length - kept).join(''),
  };
}

/**
 * Highlighted `html` with its lines marked as CodeBlock lines and each of `annotations` written after
 * its line, or `null` when the highlighter drew no line elements (one `<code>` element, say), which
 * leaves nothing to number.
 *
 * Shiki draws an empty line after a trailing newline. `code` says it has one, and that line stays
 * unmarked, so highlighted code numbers the same lines plain code does.
 */
export function markCodeLines(
  html: string,
  code: string,
  annotations: readonly CodeBlockAnnotation[] | undefined,
  highlightedLines?: ReadonlySet<number>,
): string | null {
  const lines = findLines(html);
  // A line with no closing tag of its own is markup too broken to write notes into.
  if (lines.length === 0 || lines.some((line) => line.end === -1)) return null;
  const last = lines.at(-1);
  if (
    code.endsWith('\n') &&
    lines.length === code.split('\n').length &&
    last !== undefined &&
    // Empty of text: Shiki's plain languages end with an empty span inside the empty line.
    html.slice(last.start, last.end).replaceAll(/<[^>]*>/g, '') === ''
  ) {
    lines.pop();
  }

  const notes = lines.map((): CodeBlockAnnotation[] => []);
  for (const annotation of annotations ?? [])
    notes[Math.trunc(annotation.line) - 1]?.push(annotation);

  let marked = '';
  let copied = 0;
  for (const [index, line] of lines.entries()) {
    const own = notes[index] ?? [];
    const classes = new Set([
      'cinder-code-block__line',
      ...own.map((annotation) => lineToneClass(toneOf(annotation))),
      ...(highlightedLines?.has(index + 1) ? [highlightedLineClass] : []),
    ]);
    marked += html.slice(copied, line.start);
    marked += addClasses(html.slice(line.start, line.openEnd), [...classes]);
    marked += html.slice(line.openEnd, line.end);
    const inRange = highlightedLines?.has(index + 1) === true && highlightedLines.has(index + 2);
    marked += own.map((annotation) => annotationMarkup(annotation, inRange)).join('');
    copied = line.end;
  }
  return marked + html.slice(copied);
}

/**
 * The background and text color a highlighter painted its `<pre>` with, as CSS values: Shiki writes
 * one pair inline, or a light and a dark pair as custom properties. `null` when it painted neither.
 */
export function readThemeColors(html: string): { background: string; text: string } | null {
  const attributes = /<pre\b((?:"[^"]*"|'[^']*'|[^'">])*)>/i.exec(html)?.[1] ?? '';
  const style = /\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attributes);
  const declarations = new Map(
    (style?.[1] ?? style?.[2] ?? '').split(';').map((declaration) => {
      const colon = declaration.indexOf(':');
      return [declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim()] as const;
    }),
  );
  const pair = (light: string, dark: string): string | undefined => {
    const first = declarations.get(light);
    const second = declarations.get(dark);
    return first && second ? `light-dark(${first}, ${second})` : undefined;
  };
  const background =
    pair('--shiki-light-bg', '--shiki-dark-bg') || declarations.get('background-color');
  const text = pair('--shiki-light', '--shiki-dark') || declarations.get('color');
  return background && text ? { background, text } : null;
}
