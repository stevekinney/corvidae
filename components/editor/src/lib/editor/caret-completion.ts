/**
 * The surface a host builds caret completion on, without the editor knowing what is completed:
 * what is being typed at the caret, where the caret is on screen, and a way to replace the typed
 * text with plain text or a reference chip. The editor draws no popup; the host does.
 *
 * @module
 */

import type { MilkdownPlugin } from '@milkdown/ctx';
import { closeHistory } from '@milkdown/kit/prose/history';
import type { Node as ProseMirrorNode } from 'prosemirror-model';
import { Plugin, PluginKey, TextSelection, type EditorState } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';

import { createLazyProsePlugin } from './milkdown-plugin-runtime.js';
import { REFERENCE_NODE_NAME } from './reference-plugin.js';
import { isStorableReference, type ResolvedReferenceSchemes } from './reference-schemes.js';
import type { CaretContext, CaretReplacement } from './selection-types.ts';

/** What stands for a reference chip in `CaretContext.textBeforeCaret`: one character. */
const REFERENCE_PLACEHOLDER = '\uFFFC';

/** One character for every leaf, so an index into the text is a position in the text block. */
function leafText(node: ProseMirrorNode): string {
  return node.type.name === REFERENCE_NODE_NAME ? REFERENCE_PLACEHOLDER : '\n';
}

/** Read the caret context from an editor state. */
export function readCaretContext(state: EditorState): CaretContext {
  const { selection } = state;
  const { $head } = selection;
  const collapsed = selection.empty;
  const textBlock = $head.parent.isTextblock ? $head.parent : null;
  if (!textBlock) return { textBeforeCaret: '', inCode: false, collapsed };

  const marks = state.storedMarks ?? $head.marks();
  const inCode =
    Boolean(textBlock.type.spec.code) ||
    marks.some((mark) => mark.type.name === 'inlineCode' || Boolean(mark.type.spec.code));
  return {
    textBeforeCaret: textBlock.textBetween(0, $head.parentOffset, '', leafText),
    inCode,
    collapsed,
  };
}

function sameContext(left: CaretContext, right: CaretContext): boolean {
  return (
    left.textBeforeCaret === right.textBeforeCaret &&
    left.inCode === right.inCode &&
    left.collapsed === right.collapsed
  );
}

const caretContextPluginKey = new PluginKey('caretContext');

/**
 * Report every change of the caret context to `onChange`. The callback is read on every change,
 * so a host can replace it. Nothing is reported for the context the editor starts with.
 */
export function createCaretContextPlugin(
  onChange: (context: CaretContext) => void,
): MilkdownPlugin {
  return createLazyProsePlugin(
    () =>
      new Plugin({
        key: caretContextPluginKey,
        view(view) {
          let last = readCaretContext(view.state);
          return {
            update(updatedView) {
              const next = readCaretContext(updatedView.state);
              if (sameContext(last, next)) return;
              last = next;
              onChange(next);
            },
          };
        },
      }),
  );
}

/**
 * The caret's rectangle in viewport coordinates, from the selection's head, or `null` when the
 * editor is not attached or has no layout to measure.
 */
export function readCaretRect(view: EditorView): DOMRect | null {
  if (!view.dom.isConnected) return null;
  try {
    const caret = view.coordsAtPos(view.state.selection.head);
    return new DOMRect(caret.left, caret.top, caret.right - caret.left, caret.bottom - caret.top);
  } catch {
    return null;
  }
}

/**
 * Replace the `length` characters of text that end at the caret with plain text or a reference
 * chip. One undo step: history is closed before the replacement and again after it, so neither
 * the typing that led here nor the next edit joins it. The caret lands after the new content.
 * Returns `false`, changing nothing, when the replacement cannot be made.
 */
export function replaceBeforeCaret(
  view: EditorView,
  length: number,
  replacement: CaretReplacement,
  schemes: ResolvedReferenceSchemes,
): boolean {
  const { state } = view;
  const { selection } = state;
  if (!view.editable || !selection.empty || !Number.isInteger(length) || length < 0) return false;
  const { $head } = selection;
  if (!$head.parent.isTextblock || length > $head.parentOffset) return false;

  const to = $head.pos;
  const from = to - length;
  const transaction = closeHistory(state.tr);

  if (typeof replacement === 'string') {
    if (replacement.length > 0) transaction.insertText(replacement, from, to);
    else transaction.delete(from, to);
    transaction.setSelection(TextSelection.create(transaction.doc, from + replacement.length));
  } else {
    const type = state.schema.nodes[REFERENCE_NODE_NAME];
    if (
      !type ||
      !schemes.has(replacement.scheme.toLowerCase()) ||
      !isStorableReference(replacement)
    ) {
      return false;
    }
    const { label, id } = replacement;
    const chip = type.create({ label, scheme: replacement.scheme.toLowerCase(), id, raw: '' });
    transaction.replaceWith(from, to, chip);
    transaction.setSelection(TextSelection.create(transaction.doc, from + chip.nodeSize));
  }

  view.dispatch(transaction.scrollIntoView());
  view.dispatch(closeHistory(view.state.tr));
  return true;
}
