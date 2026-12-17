/**
 * Text that reaches the editor in one piece (an input method's commit, dictation, a browser test's
 * fill) or by a plain-text paste is read as Markdown through the editor's own parser, so the
 * inline formatting it holds shows as it would had each character been typed.
 *
 * Each line becomes a paragraph, as a plain paste makes one. A line is taken as Markdown only when
 * the parser reads it as one paragraph of text, so a line it would read as a block (a list item, a
 * heading, indented code) or as raw HTML stays as it arrived; so does a line with no formatting,
 * whose escapes and entities are characters as typed. Spaces at either end of a line, which a
 * Markdown paragraph drops, are kept. A bare address the parser links (GFM's autolink literal) is
 * left as text, as typing it leaves it.
 */
import {
  Fragment,
  Slice,
  type Mark,
  type Node as ProseMirrorNode,
  type Schema,
} from 'prosemirror-model';

/** The editor's Markdown parser: Milkdown's `parserCtx`. */
export type MarkdownParser = (markdown: string) => ProseMirrorNode | string | null | undefined;

/** A line split into the spaces at either end and what lies between. */
const LINE_EDGES = /^([ \t]*)(.*?)([ \t]*)$/s;

/** Whether `marks` hold a mark whose content is code, as inline code is. */
function holdsCode(marks: readonly Mark[]): boolean {
  return marks.some((mark) => mark.type.spec.code === true);
}

/** Whether a link to `href` around `text` is one GFM's autolink literal made of a bare address. */
function isBareAddressLink(href: unknown, text: string, line: string): boolean {
  const bare = href === text || href === `http://${text}` || href === `mailto:${text}`;
  // An address written in angle brackets or as a link's text was a link as written.
  return bare && !line.includes(`<${text}>`) && !line.includes(`](${String(href)}`);
}

function withoutBareAddressLink(node: ProseMirrorNode, line: string): ProseMirrorNode {
  const link = node.marks.find((mark) => mark.type.name === 'link');
  if (link === undefined || !isBareAddressLink(link.attrs['href'], node.text ?? '', line)) {
    return node;
  }
  return node.mark(link.removeFromSet(node.marks));
}

/** The inline content `line` parses to, when it parses to one paragraph of text with formatting. */
function formattedLine(parse: MarkdownParser, line: string): ProseMirrorNode[] | null {
  let doc: ReturnType<MarkdownParser>;
  try {
    doc = parse(line);
  } catch {
    return null;
  }
  if (!doc || typeof doc === 'string' || doc.childCount !== 1) return null;
  const paragraph = doc.firstChild!;
  if (paragraph.type.name !== 'paragraph') return null;
  const nodes: ProseMirrorNode[] = [];
  for (let index = 0; index < paragraph.childCount; index += 1) {
    const child = paragraph.child(index);
    if (!child.isText) return null;
    nodes.push(withoutBareAddressLink(child, line));
  }
  return nodes.some((node) => node.marks.length > 0) ? nodes : null;
}

function withMarks(node: ProseMirrorNode, marks: readonly Mark[]): ProseMirrorNode {
  let set = node.marks;
  for (const mark of marks) set = mark.addToSet(set);
  return node.mark(set);
}

/** The lines of `text`, as ProseMirror's plain paste splits them. */
function linesOf(text: string): string[] {
  return text.split(/(?:\r\n?|\n)+/);
}

function literalParagraph(
  paragraph: NonNullable<Schema['nodes'][string]>,
  line: string,
  marks: readonly Mark[],
): ProseMirrorNode {
  return paragraph.create(null, line === '' ? null : paragraph.schema.text(line, marks));
}

/**
 * `text` as it is, one paragraph per line carrying `marks`, as ProseMirror's plain paste builds it:
 * the slice a paste takes when it holds no formatting or is pasted as plain text.
 */
export function plainTextSlice(schema: Schema, text: string, marks: readonly Mark[]): Slice {
  const paragraph = schema.nodes['paragraph'];
  if (paragraph === undefined) return new Slice(Fragment.from(schema.text(text, marks)), 0, 0);
  const paragraphs = linesOf(text).map((line) => literalParagraph(paragraph, line, marks));
  return new Slice(Fragment.fromArray(paragraphs), 1, 1);
}

/**
 * `text` as a slice of paragraphs open at both ends, its inline Markdown parsed and every node
 * carrying `marks` (the marks the text would take where it lands), or `null` when no line of it
 * holds formatting, so the caller inserts it as plain text the way it does today.
 */
export function markdownTextSlice(
  schema: Schema,
  parse: MarkdownParser,
  text: string,
  marks: readonly Mark[],
): Slice | null {
  const paragraph = schema.nodes['paragraph'];
  if (paragraph === undefined || holdsCode(marks)) return null;
  let formatted = false;
  const paragraphs = linesOf(text).map((line) => {
    const [, leading = '', body = '', trailing = ''] = LINE_EDGES.exec(line) ?? [];
    const inline = body === '' ? null : formattedLine(parse, body);
    if (inline === null) return literalParagraph(paragraph, line, marks);
    formatted = true;
    const nodes = [
      ...(leading === '' ? [] : [schema.text(leading, marks)]),
      ...inline.map((node) => withMarks(node, marks)),
      ...(trailing === '' ? [] : [schema.text(trailing, marks)]),
    ];
    return paragraph.create(null, nodes);
  });
  return formatted ? new Slice(Fragment.fromArray(paragraphs), 1, 1) : null;
}
