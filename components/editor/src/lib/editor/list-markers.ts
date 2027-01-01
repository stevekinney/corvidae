/**
 * How a list is written is no part of what it holds. Milkdown 7.24.0 and newer keeps a list's `-`,
 * `*` or `+`, and the `.` or `)` after a number, in the document, so the same list in another
 * spelling is another document there.
 *
 * @module
 */

import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import type { Transaction } from '@milkdown/kit/prose/state';

const LIST_MARKER: ReadonlyMap<string, string> = new Map([
  ['bullet_list', 'marker'],
  ['ordered_list', 'delimiter'],
]);

/** The attributes the editor keeps up itself once a document is loaded. */
const KEPT_UP: ReadonlyMap<string, string> = new Map([
  ['heading', 'id'],
  ['list_item', 'label'],
]);

/** `document` as text that two documents share when only their list markers differ. */
function withoutMarkers(document: ProseMirrorNode): string {
  return JSON.stringify(document.toJSON(), (_key, value: unknown) => {
    if (typeof value !== 'object' || value === null || !('type' in value)) return value;
    const { type } = value;
    const left =
      typeof type === 'string' ? (LIST_MARKER.get(type) ?? KEPT_UP.get(type)) : undefined;
    if (left === undefined || !('attrs' in value) || typeof value.attrs !== 'object') return value;
    return { ...value, attrs: { ...value.attrs, [left]: undefined } };
  });
}

/**
 * Give the lists of `transaction`'s document the markers they have in `document`. Answers false, and
 * changes nothing, when the two differ in anything else.
 */
export function takeListMarkers(transaction: Transaction, document: ProseMirrorNode): boolean {
  if (withoutMarkers(transaction.doc) !== withoutMarkers(document)) return false;
  document.descendants((node, position) => {
    const name = LIST_MARKER.get(node.type.name);
    if (name === undefined || !Object.hasOwn(node.attrs, name)) return;
    transaction.setNodeAttribute(position, name, node.attrs[name]);
  });
  return true;
}
