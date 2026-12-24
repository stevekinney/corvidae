/**
 * What becomes of the raw HTML in a document (COR-3575).
 *
 * Raw HTML is never rendered. By default its nodes are removed, words and all.
 * With `keepRawHtmlText` each node is replaced by the words inside it, as a
 * Markdown text node: the renderer escapes text, so nothing taken from the
 * markup can become an element, an attribute or a link again.
 *
 * @module
 */

import type { Html, Nodes, Paragraph, Root, Text } from 'mdast';
import { htmlBlockNames } from 'micromark-util-html-tag-name';
import { Tokenizer, TokenizerMode, type Token } from 'parse5';
import { visit } from 'unist-util-visit';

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

/**
 * The words of one piece of raw HTML, with character references decoded.
 *
 * Tags, attributes, comments, doctypes and CDATA sections are dropped, as is
 * the content of `<script>` and `<style>`. Markup that never reaches its `>`
 * is not markup yet, so it is kept as written.
 *
 * This reads tokens only and builds no tree, so deeply nested markup costs no
 * more than flat markup.
 */
function rawHtmlText(source: string): string {
  const parts: string[] = [];
  /** The `<script>` or `<style>` being read. */
  let hidden: string | null = null;
  /** Where the last token ended. */
  let read = 0;

  /** Note that a token was read, and keep it if it is unfinished markup. */
  const passed = (token: Token.Token, markup: boolean): void => {
    const location = token.location;
    if (!location) return;
    read = Math.max(read, location.endOffset);
    if (!markup) return;
    const written = source.slice(location.startOffset, location.endOffset);
    if (!written.endsWith('>')) parts.push(written);
  };
  const characters = (token: Token.CharacterToken): void => {
    passed(token, false);
    if (hidden === null) parts.push(token.chars);
  };

  const tokenizer = new Tokenizer(
    { sourceCodeLocationInfo: true },
    {
      onCharacter: characters,
      onWhitespaceCharacter: characters,
      onNullCharacter: (token) => passed(token, false),
      onComment: (token) => passed(token, true),
      onDoctype: (token) => passed(token, true),
      onStartTag: (token) => {
        passed(token, false);
        if (SEPARATING_ELEMENTS.has(token.tagName)) parts.push('\n');
        if (token.tagName === 'script') tokenizer.state = TokenizerMode.SCRIPT_DATA;
        else if (token.tagName === 'style') tokenizer.state = TokenizerMode.RAWTEXT;
        else return;
        hidden = token.tagName;
      },
      onEndTag: (token) => {
        passed(token, false);
        if (token.tagName === hidden) hidden = null;
        if (SEPARATING_ELEMENTS.has(token.tagName)) parts.push('\n');
      },
      onEof: () => {
        // A tag cut off before its `>` is never emitted.
        const rest = source.slice(read);
        if (hidden === null && rest.startsWith('<')) parts.push(rest);
      },
    },
  );
  tokenizer.write(source, true);

  // One run of whitespace at a time, so a long run costs no more than once.
  return parts.join('').replace(/\s+/g, (run) => (run.includes('\n') ? '\n' : run));
}

/** The node that takes the place of an `html` node, or `null` to remove it. */
function replacementFor(node: Html, parent: Nodes): Paragraph | Text | null {
  const text = rawHtmlText(node.value);
  if (!BLOCK_PARENTS.has(parent.type)) return text === '' ? null : { type: 'text', value: text };
  const block = text.trim();
  return block === '' ? null : { type: 'paragraph', children: [{ type: 'text', value: block }] };
}

/**
 * Take every raw HTML node out of the tree, leaving its words when `keepText`
 * is set.
 *
 * @returns Whether there was any raw HTML
 */
export function removeRawHtml(root: Root, keepText: boolean): boolean {
  let found = false;

  visit(root, (node) => {
    if (!('children' in node) || !node.children.some((child) => child.type === 'html')) return;
    found = true;
    node.children = node.children.flatMap((child) => {
      if (child.type !== 'html') return [child];
      const replacement = keepText ? replacementFor(child, node) : null;
      return replacement === null ? [] : [replacement];
    });
  });

  return found;
}
