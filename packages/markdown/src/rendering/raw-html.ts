/**
 * What becomes of the raw HTML in a document (COR-3575).
 *
 * Raw HTML is never rendered. By default its nodes are removed, words and all.
 * With `rawHtml: 'words'` each node is replaced by the words inside it, as a
 * Markdown text node. With `rawHtml: 'source'` each node stays, and the renderer
 * turns it into a text node holding the markup itself (COR-3699). Text is
 * always escaped, so nothing taken from the markup can become an element, an
 * attribute or a link again.
 *
 * @module
 */

import { decodeNamedCharacterReference } from 'decode-named-character-reference';
import type { Html, Nodes, Paragraph, Root, Text } from 'mdast';
import { decodeNumericCharacterReference } from 'micromark-util-decode-numeric-character-reference';
import { htmlBlockNames } from 'micromark-util-html-tag-name';
import { visit } from 'unist-util-visit';
import type { RenderOptions } from './types.js';

/** Elements whose edges separate words, so `<p>one</p><p>two</p>` stays two. */
const SEPARATING_ELEMENTS: ReadonlySet<string> = new Set([
  ...htmlBlockNames,
  'br',
  'pre',
  'textarea',
]);

/** The parents whose children are blocks, where bare text needs a paragraph. */
const BLOCK_PARENTS: ReadonlySet<string> = new Set([
  'root',
  'blockquote',
  'listItem',
  'footnoteDefinition',
]);

/** A character reference that ends in `;`, as Markdown text reads them. */
const REFERENCE = /&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{0,31}));/g;

function decodeReferences(text: string): string {
  return text.replace(
    REFERENCE,
    (written, decimal?: string, hexadecimal?: string, name?: string) => {
      if (decimal !== undefined) return decodeNumericCharacterReference(decimal, 10);
      if (hexadecimal !== undefined) return decodeNumericCharacterReference(hexadecimal, 16);
      const decoded = decodeNamedCharacterReference(name ?? '');
      return decoded === false ? written : decoded;
    },
  );
}

/**
 * Markup that starts with `<!` or `<?` and runs to a closing string. In `<?>`
 * the `?` both opens and closes, so only the `<` of an instruction comes first.
 */
const DECLARATIONS: readonly (readonly [opening: string, closing: string])[] = [
  ['<![CDATA[', ']]>'],
  ['<?', '?>'],
  ['<!', '>'],
];

/** A tag's `<`, its `/` if it closes, and its name. */
const TAG = /<(\/?)([a-zA-Z][^\t\n\f />]*)/y;
/**
 * The next part of a tag: space, an attribute with any value, or the end. The
 * group holds a quote that opens a value and never closes.
 */
const TAG_PART =
  /[\t\n\f /]+|>|[^\t\n\f />][^\t\n\f />=]*(?:[\t\n\f ]*=[\t\n\f ]*(?:"[^"]*"|'[^']*'|(["'])|[^\t\n\f >]*))?/y;

/** Where the comment that opens at `start` ends, or -1 if it never does. */
function commentEnd(source: string, start: number): number {
  const short = /<!---?>/y;
  short.lastIndex = start;
  if (short.test(source)) return short.lastIndex;
  const closing = /--!?>/g;
  closing.lastIndex = start + 4;
  return closing.test(source) ? closing.lastIndex : -1;
}

type Markup = {
  /** Where the markup ends, or -1 if it never does. */
  end: number;
  /** The tag's name, or `null` for anything that is not a tag. */
  name: string | null;
  closing: boolean;
};

/** The markup that starts at the `<` at `start`, or `null` if it is just text. */
function markupAt(source: string, start: number): Markup | null {
  const other = (end: number): Markup => ({ end, name: null, closing: false });
  if (source.startsWith('<!--', start)) return other(commentEnd(source, start));

  TAG.lastIndex = start;
  const tag = TAG.exec(source);
  if (tag !== null) {
    const name = (tag[2] ?? '').toLowerCase();
    const closing = tag[1] === '/';
    TAG_PART.lastIndex = TAG.lastIndex;
    for (let part = TAG_PART.exec(source); part !== null; part = TAG_PART.exec(source)) {
      if (part[1] !== undefined) break;
      if (part[0] === '>') return { end: TAG_PART.lastIndex, name, closing };
    }
    return { end: -1, name, closing };
  }

  // `</` before anything but a letter is a comment, as is any other `<!`.
  const declaration =
    DECLARATIONS.find(([opening]) => source.startsWith(opening, start)) ??
    (source.startsWith('</', start) && start + 2 < source.length ? ['</', '>'] : undefined);
  if (declaration === undefined) return null;
  const [opening, closing] = declaration;
  const found = source.indexOf(closing, start + (opening === '<?' ? 1 : opening.length));
  return other(found === -1 ? -1 : found + closing.length);
}

/**
 * The words of one piece of raw HTML, with character references decoded.
 *
 * Tags, attributes, comments, doctypes, CDATA sections and processing
 * instructions are dropped, as is the content of `<script>` and `<style>`.
 * Markup that never reaches its end is not markup yet, so it and everything
 * after it are kept as written.
 *
 * The words are only ever shown as escaped text, so a misreading here changes
 * what is shown and can never make anything live. Every failed search ends the
 * reading, so the cost is linear in the source.
 */
function rawHtmlText(source: string): string {
  const html = source.replace(/\r\n?/g, '\n').replaceAll('\0', '');
  const parts: string[] = [];
  /** Where the text not yet taken starts. */
  let read = 0;
  const takeText = (end: number): void => {
    parts.push(decodeReferences(html.slice(read, end)));
  };

  for (let start = html.indexOf('<'); start !== -1; start = html.indexOf('<', read)) {
    const markup = markupAt(html, start);
    takeText(markup === null ? start + 1 : start);
    if (markup === null) {
      read = start + 1;
      continue;
    }
    if (markup.end === -1) {
      parts.push(html.slice(start));
      read = html.length;
      break;
    }
    read = markup.end;
    if (markup.name === null) continue;
    if (SEPARATING_ELEMENTS.has(markup.name)) parts.push('\n');
    if (!markup.closing && (markup.name === 'script' || markup.name === 'style')) {
      const closing =
        markup.name === 'script' ? /<\/script(?=[\t\n\f />])/gi : /<\/style(?=[\t\n\f />])/gi;
      closing.lastIndex = read;
      read = closing.exec(html)?.index ?? html.length;
    }
  }
  takeText(html.length);

  // One run of whitespace at a time, so a long run costs no more than once.
  return parts.join('').replace(/\s+/g, (run) => (run.includes('\n') ? '\n' : run));
}

/** A `$` with a backslash before it. */
const ESCAPED_DOLLAR = /\\\$/g;

/** For each `\$` in `text`, whether its backslash is one of those `added`. */
function dollarEscapes(text: string, start: number, added: ReadonlySet<number>): boolean[] {
  return Array.from(text.matchAll(ESCAPED_DOLLAR), (match) => added.has(start + match.index));
}

/**
 * A reader of `html` nodes as their author wrote them.
 *
 * The math renderer parses `escaped`: `markdown` with a backslash added before
 * each `$` that is not math. Markdown takes it away again everywhere but raw
 * HTML, so this takes it away there, and leaves a `\$` the author wrote.
 */
export function htmlAsWritten(markdown: string, escaped: string): (node: Html) => string {
  const added = new Set<number>();
  for (let from = 0, to = 0; to < escaped.length; to += 1) {
    if (escaped[to] === markdown[from]) from += 1;
    else added.add(to);
  }
  const lines = escaped.split(/(?<=\n|\r(?!\n))/);
  const lineStarts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStarts.push(offset);
    offset += line.length;
  }

  return (node) => {
    const { position } = node;
    if (position?.start.offset === undefined || position.end.offset === undefined) {
      return node.value;
    }
    const first = position.start.line - 1;
    const valueLines = node.value.split(/(\r\n|\r|\n)/);

    // Even entries are lines and odd ones their endings. A line of the value is
    // the end of its source line, without any quote or list prefix, so the two
    // are matched from the right.
    return valueLines
      .map((value, index) => {
        if (index % 2 === 1 || !value.includes('\\$')) return value;
        const line = first + index / 2;
        const start = index === 0 ? position.start.offset! : lineStarts[line]!;
        const end =
          index === valueLines.length - 1
            ? position.end.offset!
            : lineStarts[line]! + lines[line]!.length;
        const escapes = dollarEscapes(escaped.slice(start, end), start, added);
        let remaining = value.match(ESCAPED_DOLLAR)?.length ?? 0;
        return value.replace(ESCAPED_DOLLAR, (written) => {
          const inserted = escapes[escapes.length - remaining];
          remaining -= 1;
          return inserted ? '$' : written;
        });
      })
      .join('');
  };
}

/** The node that takes the place of an `html` node, or `null` to remove it. */
function replacementFor(
  node: Html,
  parent: Nodes,
  mode: NonNullable<RenderOptions['rawHtml']>,
  written: (node: Html) => string,
): Html | Paragraph | Text | null {
  if (mode === 'source') {
    const source: Html = { type: 'html', value: written(node).replace(/\r\n?/g, '\n') };
    if (!BLOCK_PARENTS.has(parent.type)) return source;
    // The class lets a page keep the lines apart, with `white-space: pre-wrap`.
    const data = { hProperties: { className: ['cinder-raw-html'] } };
    return { type: 'paragraph', data, children: [source] };
  }
  // Anything else, `drop` and an unknown value alike, removes the node.
  if (mode !== 'words') return null;
  const text = rawHtmlText(written(node));
  if (!BLOCK_PARENTS.has(parent.type)) return text === '' ? null : { type: 'text', value: text };
  const block = text.trim();
  return block === '' ? null : { type: 'paragraph', children: [{ type: 'text', value: block }] };
}

/**
 * Deal with every raw HTML node in the tree as `mode` says. Under `source` the
 * tree keeps `html` nodes, which only a renderer that reads them as text may see.
 *
 * @returns Whether there was any raw HTML
 */
export function replaceRawHtml(
  root: Root,
  mode: NonNullable<RenderOptions['rawHtml']>,
  written: (node: Html) => string = (node) => node.value,
): boolean {
  let found = false;
  /** The `html` nodes made here, which the walk reaches again. */
  const made = new WeakSet<Nodes>();

  visit(root, (node) => {
    if (!('children' in node)) return;
    if (!node.children.some((child) => child.type === 'html' && !made.has(child))) return;
    found = true;
    node.children = node.children.flatMap((child) => {
      if (child.type !== 'html' || made.has(child)) return [child];
      const replacement = replacementFor(child, node, mode, written);
      if (replacement === null) return [];
      if (mode === 'source') {
        made.add(replacement.type === 'paragraph' ? replacement.children[0]! : replacement);
      }
      return [replacement];
    });
  });

  return found;
}
