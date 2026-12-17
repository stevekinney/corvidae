/**
 * Text that reaches the editor in one piece (an input method's commit, dictation, a browser test's
 * fill) or by a plain-text paste is Markdown source. It is read whole through the editor's own
 * parser, as `setMarkdown` reads a document, so filling, pasting or setting the same text gives the
 * same document, and that document sends the same Markdown.
 *
 * The spaces at the end of the text, which a Markdown paragraph drops, are kept, as the composer
 * keeps them on a value it is given; so are the spaces at its start when text sits before it in the
 * line, where they are inside the line the text joins. Text with code marks where it lands goes in
 * as it is (`null`): it is code, not Markdown.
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

/** Whether `marks` hold a mark whose content is code, as inline code is. */
function holdsCode(marks: readonly Mark[]): boolean {
  return marks.some((mark) => mark.type.spec.code === true);
}

/** `parent`'s content with `marks` added to every text node where its block allows them. */
function withMarks(parent: ProseMirrorNode, marks: readonly Mark[]): Fragment {
  const nodes: ProseMirrorNode[] = [];
  parent.content.forEach((node) => {
    if (!node.isText) {
      nodes.push(node.isLeaf ? node : node.copy(withMarks(node, marks)));
      return;
    }
    let set = node.marks;
    for (const mark of marks) {
      if (parent.type.allowsMarkType(mark.type)) set = mark.addToSet(set);
    }
    nodes.push(node.mark(set));
  });
  return Fragment.fromArray(nodes);
}

/** `fragment` with `text` put at the start or end of its first or last text block. */
function withEdgeText(fragment: Fragment, text: ProseMirrorNode, side: 'start' | 'end'): Fragment {
  const index = side === 'start' ? 0 : fragment.childCount - 1;
  const node = index < 0 ? null : fragment.child(index);
  if (node === null || node.isLeaf) return fragment;
  // A block of code takes no marks; its spaces go in bare.
  const edge = node.type.allowsMarks(text.marks) ? text : text.mark([]);
  const content = node.isTextblock
    ? side === 'start'
      ? Fragment.from(edge).append(node.content)
      : node.content.addToEnd(edge)
    : withEdgeText(node.content, text, side);
  return fragment.replaceChild(index, node.copy(content));
}

/**
 * `text` as the slice its Markdown parses to, open as far as its ends allow (as ProseMirror opens a
 * pasted slice), every text node carrying `marks` (the marks the text takes where it lands). Returns
 * `null` when `marks` hold code, or when the parser fails or reads nothing, so the caller inserts the
 * text as it is and never drops it.
 */
export function markdownTextSlice(
  schema: Schema,
  parse: MarkdownParser,
  text: string,
  marks: readonly Mark[],
  textBefore: boolean,
): Slice | null {
  if (holdsCode(marks)) return null;
  const trailing = /[ \t]*$/.exec(text)?.[0] ?? '';
  const leading = textBefore ? (/^[ \t]*/.exec(text)?.[0] ?? '') : '';
  const source = text.slice(leading.length, text.length - trailing.length);
  if (source === '') return null;
  let doc: ReturnType<MarkdownParser>;
  try {
    doc = parse(source);
  } catch {
    return null;
  }
  if (!doc || typeof doc === 'string' || doc.content.size === 0) return null;
  let content = marks.length === 0 ? doc.content : withMarks(doc, marks);
  if (leading !== '') content = withEdgeText(content, schema.text(leading, marks), 'start');
  if (trailing !== '') content = withEdgeText(content, schema.text(trailing, marks), 'end');
  return Slice.maxOpen(content, false);
}

/**
 * `text` as it is, one paragraph per line carrying `marks`, as ProseMirror's plain paste builds it:
 * the slice a paste takes when it is pasted as plain text (with Shift) or cannot be read as Markdown.
 */
export function plainTextSlice(schema: Schema, text: string, marks: readonly Mark[]): Slice {
  const paragraph = schema.nodes['paragraph'];
  if (paragraph === undefined) return new Slice(Fragment.from(schema.text(text, marks)), 0, 0);
  const paragraphs = text
    .split(/(?:\r\n?|\n)+/)
    .map((line) => paragraph.create(null, line === '' ? null : schema.text(line, marks)));
  return new Slice(Fragment.fromArray(paragraphs), 1, 1);
}
