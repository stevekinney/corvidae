/**
 * Empty blocks left out of the Markdown (COR-3597). Milkdown writes an empty paragraph as a
 * `<br />` line, which nobody typed. The nodes are left out before serializing, so the document, its
 * history and the caret are untouched.
 *
 * @module
 */

import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import { Fragment } from '@milkdown/kit/prose/model';

/** An editor configuration that writes no empty paragraph, list item or quote. Package-internal. */
export type EmptyBlocksOption = { omitEmptyBlocks?: boolean };

/** How the editor state takes a value from outside. Package-internal. */
export type ValueFromOutside = {
  /**
   * Hold `content`. Another spelling of the live document moves no caret and leaves nothing to undo.
   * Nor does a `loading` value, whatever the document it replaces: no one edited anything yet.
   */
  takeValue(content: string, loading: boolean): void;
};

/** The containers that are left out once they hold nothing. A table cell stays where it is. */
const LEFT_OUT_WHEN_EMPTY: ReadonlySet<string> = new Set([
  'list_item',
  'bullet_list',
  'ordered_list',
  'blockquote',
]);

/**
 * `node` without its empty paragraphs, and without the lists, items and quotes that then hold
 * nothing. A list item left with only a list under it is kept, though the schema would not make one:
 * the serializer reads it as the bare marker the list sits under.
 */
export function withoutEmptyBlocks(node: ProseMirrorNode): ProseMirrorNode {
  if (node.isTextblock || node.isLeaf) return node;
  const children: ProseMirrorNode[] = [];
  let changed = false;
  node.forEach((child) => {
    if (child.type.name === 'paragraph' && child.content.size === 0) {
      changed = true;
      return;
    }
    const kept = withoutEmptyBlocks(child);
    if (kept !== child) changed = true;
    if (LEFT_OUT_WHEN_EMPTY.has(kept.type.name) && kept.childCount === 0) {
      changed = true;
      return;
    }
    children.push(kept);
  });
  return changed ? node.copy(Fragment.fromArray(children)) : node;
}

/** The serialized document with no newline at either end. */
export function trimBlankEnds(markdown: string): string {
  return markdown.replace(/^\n+|\n+$/g, '');
}
