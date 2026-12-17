/**
 * Drops the backslash escapes a Markdown serializer adds where they change nothing.
 *
 * remark escapes every `*` and `_` in running text, an `&` before a letter, a `<` before a letter
 * and the `:` of a URL, whether or not the character could start anything there. Typed text then
 * comes back with backslashes the person never wrote: `snake_case_name` as `snake\_case\_name`.
 *
 * An escape is dropped only when the Markdown parses to the same document without it, which the
 * parse itself decides, so no list of characters has to be kept in step with the grammar. Escapes
 * in code are never touched: a backslash there is the code's own character. A bare URL left
 * unescaped parses as a link to itself, which shows the same characters, so the comparison reads
 * such a link as its text.
 */

/** The parts of an mdast node this module reads; an mdast `Root` is one. */
export type MinimalEscapeNode = {
  type: string;
  value?: string | undefined;
  url?: string | undefined;
  children?: readonly MinimalEscapeNode[] | undefined;
  position?:
    { start: { offset?: number | undefined }; end: { offset?: number | undefined } } | undefined;
};

/** Parses Markdown the way the document is read back. */
export type MinimalEscapeParser = (markdown: string) => MinimalEscapeNode;

const ESCAPABLE = /[!-/:-@[-`{-~]/;

/**
 * Written links and images are left as they are: a reference chip writes back the exact source it
 * was loaded from (`reference-plugin.ts`), and in the reparsed text it is such a link.
 */
const WRITTEN_AS_SOURCE = new Set(['link', 'linkReference', 'image', 'imageReference']);

/** The offset of every backslash escape in running text, in source order. */
function textEscapes(markdown: string, tree: MinimalEscapeNode): number[] {
  const offsets: number[] = [];
  const scan = (start: number, end: number): void => {
    for (let index = start; index < end - 1; index += 1) {
      if (markdown[index] !== '\\') continue;
      if (ESCAPABLE.test(markdown[index + 1] ?? '')) offsets.push(index);
      // The escaped character is consumed with its backslash.
      index += 1;
    }
  };
  const visit = (node: MinimalEscapeNode): void => {
    const children = node.children ?? [];
    // GFM's literal autolinks, and the text around them, are added after parsing and carry no
    // position: such a run spans from the end of the sibling before it to the start of the next.
    let cursor = node.position?.start.offset;
    children.forEach((child, index) => {
      const runsText = child.type === 'text' || isLiteralAutolink(child, markdown);
      const start = child.position?.start.offset ?? cursor;
      const end =
        child.position?.end.offset ??
        children.slice(index + 1).find((next) => next.position !== undefined)?.position?.start
          .offset ??
        node.position?.end.offset;
      if (runsText && start !== undefined && end !== undefined) scan(start, end);
      else if (!runsText && !WRITTEN_AS_SOURCE.has(child.type)) visit(child);
      cursor = end;
    });
  };
  visit(tree);
  return offsets;
}

/** A link the parser found in bare text, as opposed to one written with brackets or angles. */
export function isLiteralAutolink(node: MinimalEscapeNode, markdown: string): boolean {
  if (node.type !== 'link') return false;
  const start = node.position?.start.offset;
  // Only GFM's literal autolinks are made without a position.
  if (start === undefined) return true;
  const opening = markdown[start];
  return opening !== '[' && opening !== '<';
}

/** The text a node shows, for reading a literal autolink as plain text. */
function shownText(node: MinimalEscapeNode): string {
  if (typeof node.value === 'string') return node.value;
  return (node.children ?? []).map(shownText).join('');
}

const IGNORED_FIELDS = new Set(['position', 'children', 'data']);

/** The document's structure without positions, with adjacent text joined. */
function structureOf(node: MinimalEscapeNode, markdown: string): unknown {
  const fields: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(node)) {
    if (!IGNORED_FIELDS.has(field)) fields[field] = value;
  }
  if (node.children === undefined) return fields;
  const children: unknown[] = [];
  let pendingText: string | undefined;
  const flush = (): void => {
    if (pendingText === undefined) return;
    children.push({ type: 'text', value: pendingText });
    pendingText = undefined;
  };
  for (const child of node.children) {
    const text =
      child.type === 'text'
        ? (child.value ?? '')
        : isLiteralAutolink(child, markdown)
          ? shownText(child)
          : undefined;
    if (text !== undefined) {
      pendingText = (pendingText ?? '') + text;
      continue;
    }
    flush();
    children.push(structureOf(child, markdown));
  }
  flush();
  return { ...fields, children };
}

function withoutEscapes(markdown: string, offsets: ReadonlySet<number>): string {
  if (offsets.size === 0) return markdown;
  let result = '';
  let cursor = 0;
  for (const offset of [...offsets].sort((left, right) => left - right)) {
    result += markdown.slice(cursor, offset);
    cursor = offset + 1;
  }
  return result + markdown.slice(cursor);
}

/**
 * `markdown` with every backslash escape in running text removed that the document parses the same
 * without. An escape that some other escape's removal makes necessary is kept.
 */
export function minimizeEscapes(markdown: string, parse: MinimalEscapeParser): string {
  if (!markdown.includes('\\')) return markdown;
  const tree = parse(markdown);
  const escapes = textEscapes(markdown, tree);
  if (escapes.length === 0) return markdown;
  const expected = JSON.stringify(structureOf(tree, markdown));
  const removed = new Set<number>();
  const parsesTheSame = (candidate: ReadonlySet<number>): boolean => {
    const text = withoutEscapes(markdown, candidate);
    return JSON.stringify(structureOf(parse(text), text)) === expected;
  };
  // Try a whole group at once, and split it only when it changes the parse: the common case, where
  // no escape was needed, costs one parse.
  const reduce = (group: readonly number[]): void => {
    const candidate = new Set([...removed, ...group]);
    if (parsesTheSame(candidate)) {
      for (const offset of group) removed.add(offset);
      return;
    }
    if (group.length === 1) return;
    const middle = Math.ceil(group.length / 2);
    reduce(group.slice(0, middle));
    reduce(group.slice(middle));
  };
  reduce(escapes);
  return withoutEscapes(markdown, removed);
}
