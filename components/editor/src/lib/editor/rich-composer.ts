/**
 * A message composer's rich text editor: MarkdownEditor's engine (`createEditor`), mounted bare in
 * a composer that draws its own chrome (Chat's), and read back as the Markdown that is sent.
 *
 * A host loads this, like the rest of the engine, only where a composer mounts in a browser: Chat
 * imports `@lostgradient/editor` dynamically, so rendering Chat on the server, or importing its
 * entry module, never loads Milkdown or ProseMirror.
 */

import { toggleMark } from '@milkdown/kit/prose/commands';
import { Fragment, Slice, type Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import {
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Transaction,
} from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { $prose } from '@milkdown/kit/utils';

import { resolveLinkPopoverAnchor } from '../components/markdown-editor/link-popover-anchor.ts';
import { toggleBulletList } from './commands-blocks.ts';
import {
  applyLinkToSelection,
  getLinkAtCursor,
  getLinkRangeAtCursor,
  getLinkTextAtCursor,
  insertLinkAtCursor,
  removeLink,
  updateLinkAtCursor,
} from './commands-links.ts';
import { toggleBold, toggleCode, toggleItalic } from './commands-marks.ts';
import { isSelectionCollapsed } from './commands-state.ts';
import { createEditor, destroyEditor, setEditorReadonly } from './editor.ts';

/** What the caret is in, for deciding what Enter does. */
type ComposerCaretBlock = 'paragraph' | 'list' | 'code' | 'other';

/** The link under the caret, or the selection a new link would cover. */
export type ComposerLinkState = {
  /** The link's address when the caret is in a link. */
  href: string | undefined;
  /** The link's text when the caret is in a link and nothing is selected. */
  text: string;
  /** Whether text is selected, which becomes the link's text. */
  hasSelection: boolean;
  /** The link's range, kept so it can be removed after focus has moved to the popover. */
  range: [number, number] | null;
};

/** What the composer is told about, and asked, by its editor. */
export type RichComposerOptions = {
  /** The Markdown the editor starts with. */
  markdown: string;
  /** The editor's accessible name. */
  label: string;
  /** Whether the editor starts read-only. */
  readonly: boolean;
  /** Called synchronously after every change of the document. */
  onChange: () => void;
  /** Called with every keydown before the editor's keymaps; `true` takes the key. */
  onKeyDown: (event: KeyboardEvent) => boolean;
  /** Called with every paste before the editor inserts it; `true` takes it. */
  onPaste: (event: ClipboardEvent) => boolean;
};

/** A pasted text to put back at the position held for it. */
type HeldText = {
  /** The id its position was held under. */
  id: string;
  /** The text, as it was pasted. */
  text: string;
};

/** Where a popover is drawn: an element, or a rectangle that follows the caret. */
export type ComposerAnchor = NonNullable<ReturnType<typeof resolveLinkPopoverAnchor>>;

/** The mounted editor, as the composer drives it. */
export type RichComposer = {
  /** The editable element: the one that takes focus and keys, and carries the textbox role. */
  element: HTMLElement;
  /** The document as the Markdown that is sent: no trailing newline, no empty paragraph. */
  getMarkdown(): string;
  /** Replace the document. */
  setMarkdown(markdown: string): void;
  /** Focus the editor, with the caret where it was, or after the last character for `end`. */
  focus(caret?: 'end'): void;
  /** Make the editor read-only or editable. */
  setReadonly(readonly: boolean): void;
  /** Whether an input method is composing text. */
  isComposing(): boolean;
  /** What the caret is in. */
  caretBlock(): ComposerCaretBlock;
  /**
   * Whether the document, as edited, is one paragraph on one line. Unlike `getMarkdown`, it counts
   * the empty paragraph a Shift and Enter leaves, which is not sent but is a second line.
   */
  isSingleLine(): boolean;
  /** Do what Enter does in the editor: a new paragraph, list item or line of code. */
  insertNewLine(): void;
  /** Toggle bold, italic, inline code or a bullet list on the selection. */
  toggle(format: 'bold' | 'italic' | 'code' | 'list'): void;
  /** The link under the caret or the selection a link would cover. */
  linkState(): ComposerLinkState;
  /** Where a link popover for the selection is drawn: the caret, followed as the page moves. */
  linkAnchor(): ComposerAnchor;
  /**
   * Link the selection to `url`, or with `text`, write a new link at the caret or, when `existing`,
   * change the link under it.
   */
  applyLink(url: string, text: string | undefined, existing: boolean): void;
  /** Remove the link in `range`, or the one under the caret. */
  removeLink(range: [number, number] | null): void;
  /**
   * Delete the selection and hold its place under `id`. The place moves with every later edit, and
   * text typed exactly there afterwards goes after it.
   */
  holdPosition(id: string): void;
  /** Forget a held place. */
  releasePosition(id: string): void;
  /**
   * Put `text` back as plain text at the place held under `id` (the end of the document when there
   * is none), with the caret after it, and forget the place.
   */
  restoreAt(id: string, text: string): void;
  /**
   * The Markdown with each held text spliced in, exactly as it was pasted, at its place, without
   * changing the document. A text with no held place goes at the end.
   */
  markdownWith(texts: readonly HeldText[]): string;
  /** Tear the editor down. */
  destroy(): Promise<void>;
};

type HeldPositions = ReadonlyMap<string, number>;
type HoldMeta = { hold?: { id: string; position: number }; release?: string; toEnd?: true };

const heldPositionsKey = new PluginKey<HeldPositions>('chat-composer-held-positions');

/**
 * Tells the composer about every change of the document as it happens (Milkdown's own listener
 * waits for typing to pause), hands it each paste first, and maps the held places of promoted
 * pastes through every edit.
 */
function composerPlugin(options: RichComposerOptions): Plugin<HeldPositions> {
  return new Plugin<HeldPositions>({
    key: heldPositionsKey,
    state: {
      init: () => new Map(),
      apply(transaction, positions) {
        let next = positions;
        if (transaction.docChanged && positions.size > 0) {
          // Associated to the left: text typed at the held place goes after it.
          next = new Map(
            [...positions].map(([id, position]) => [id, transaction.mapping.map(position, -1)]),
          );
        }
        const meta: HoldMeta | undefined = transaction.getMeta(heldPositionsKey);
        if (meta?.toEnd && next.size > 0) {
          const end = transaction.doc.content.size;
          next = new Map([...next.keys()].map((id) => [id, end]));
        }
        if (meta?.hold) next = new Map(next).set(meta.hold.id, meta.hold.position);
        if (meta?.release !== undefined && next.has(meta.release)) {
          const remaining = new Map(next);
          remaining.delete(meta.release);
          next = remaining;
        }
        return next;
      },
    },
    props: {
      handlePaste: (_view, event) => options.onPaste(event),
      handleTextInput: (view, from, to, text) => {
        // Inline code ends where its text does, so it would cover only the first character typed
        // after Code is pressed with nothing selected: the code waiting at the caret goes on
        // waiting for the next, until Code is pressed again or the caret moves.
        const code = view.state.schema.marks['inlineCode'];
        const waiting = view.state.storedMarks;
        if (code === undefined || waiting === null || !code.isInSet(waiting)) return false;
        view.dispatch(view.state.tr.insertText(text, from, to).setStoredMarks(waiting));
        return true;
      },
    },
    view: () => ({
      update(view, previous) {
        if (!view.state.doc.eq(previous.doc)) options.onChange();
      },
    }),
  });
}

/** `node` without the empty paragraphs pressing Enter leaves, wherever its parent allows it. */
function withoutEmptyParagraphs(node: ProseMirrorNode): ProseMirrorNode {
  if (node.isTextblock || node.isLeaf) return node;
  const children: ProseMirrorNode[] = [];
  let changed = false;
  node.forEach((child) => {
    if (child.type.name === 'paragraph' && child.content.size === 0) {
      changed = true;
      return;
    }
    const kept = withoutEmptyParagraphs(child);
    if (kept !== child) changed = true;
    children.push(kept);
  });
  if (!changed) return node;
  const content = Fragment.fromArray(children);
  return node.type.validContent(content) ? node.copy(content) : node;
}

/** A position inside a text block, at or near `position`, where text can go. */
function textPosition(doc: ProseMirrorNode, position: number): number {
  const resolved = doc.resolve(Math.min(Math.max(position, 0), doc.content.size));
  if (resolved.parent.inlineContent) return resolved.pos;
  return Selection.near(resolved).from;
}

/**
 * Insert `text` as plain text at `position`, as a plain paste would: as it is in a block of code,
 * and elsewhere one paragraph per line, the first joined to the text before it and the last to the
 * text after. Returns the position after the inserted text.
 */
function insertPlainText(transaction: Transaction, position: number, text: string): number {
  const at = textPosition(transaction.doc, position);
  const parent = transaction.doc.resolve(at).parent;
  const lines = text.split(/\r\n?|\n/);
  const paragraph = transaction.doc.type.schema.nodes['paragraph'];
  if (parent.type.spec.code === true || lines.length === 1 || paragraph === undefined) {
    transaction.insertText(text, at);
    return at + text.length;
  }
  const { schema } = transaction.doc.type;
  const paragraphs = lines.map((line) =>
    paragraph.create(null, line === '' ? null : schema.text(line)),
  );
  const before = transaction.doc.content.size;
  transaction.replace(at, at, new Slice(Fragment.fromArray(paragraphs), 1, 1));
  // Everything the document grew by lies between `at` and the end of the last line.
  return at + (transaction.doc.content.size - before);
}

function caretBlockOf(view: EditorView): ComposerCaretBlock {
  const { $from } = view.state.selection;
  if ($from.parent.type.spec.code === true) return 'code';
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const name = $from.node(depth).type.name;
    if (name === 'list_item' || name === 'bullet_list' || name === 'ordered_list') return 'list';
  }
  return $from.parent.type.name === 'paragraph' ? 'paragraph' : 'other';
}

/**
 * A held text's stand-in while the document is serialized: private-use code points no one types,
 * which Markdown never escapes or rewrites.
 */
const HELD_TEXT_OPEN = '\uE000';
const HELD_TEXT_CLOSE = '\uE001';
const HELD_TEXT_PATTERN = new RegExp(`${HELD_TEXT_OPEN}(\\d+)${HELD_TEXT_CLOSE}`, 'g');

/**
 * Put back the spaces that end `markdown`, which Markdown drops from the end of a paragraph: a
 * prefill such as "Help me build a workflow that " keeps the space the next word is typed after.
 */
function keepTrailingSpaces(view: EditorView, markdown: string): void {
  const spaces = /[ \t]+$/.exec(markdown)?.[0];
  if (spaces === undefined) return;
  let end = -1;
  view.state.doc.descendants((node, position) => {
    if (node.isTextblock) end = position + 1 + node.content.size;
  });
  if (end < 0 || view.state.doc.textBetween(Math.max(0, end - spaces.length), end) === spaces) {
    return;
  }
  view.dispatch(view.state.tr.insertText(spaces, end).setMeta('addToHistory', false));
}

/** Mount the composer's editor in `container`. */
export async function createRichComposer(
  container: HTMLElement,
  options: RichComposerOptions,
): Promise<RichComposer> {
  // Imported here, not by the module, as the engine's other modules import Milkdown's core, so
  // importing the package loads no more of Milkdown than it did.
  const { serializerCtx } = await import('@milkdown/kit/core');
  const state = await createEditor(container, {
    initialContent: options.markdown,
    readonly: options.readonly,
    ariaLabel: options.label,
    // A bare address is sent as written, as typing it leaves it.
    bareAddressesAsText: true,
    plugins: [$prose(() => composerPlugin(options))],
    onbeforekeydown: options.onKeyDown,
  });
  const { view } = state;
  const ctx = state.editor.ctx;
  const serialize = (doc: ProseMirrorNode): string =>
    ctx.get(serializerCtx)(withoutEmptyParagraphs(doc)).replace(/\n+$/, '');
  const heldPositions = (): HeldPositions => heldPositionsKey.getState(view.state) ?? new Map();
  keepTrailingSpaces(view, options.markdown);
  // A value given before the editor loaded is a draft or a prefill: the caret waits after it.
  view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));

  return {
    element: view.dom,
    getMarkdown: () => serialize(view.state.doc),
    setMarkdown(markdown) {
      state.setMarkdown(markdown);
      keepTrailingSpaces(view, markdown);
      // The caret goes after what was put in, where the next word is typed.
      const transaction = view.state.tr.setSelection(Selection.atEnd(view.state.doc));
      // A document replaced whole keeps no place a paste was held at: each goes at its end.
      if (heldPositions().size > 0) {
        transaction.setMeta(heldPositionsKey, { toEnd: true } satisfies HoldMeta);
      }
      view.dispatch(transaction);
    },
    focus(caret) {
      if (caret === 'end') {
        const { doc, tr } = view.state;
        view.dispatch(tr.setSelection(Selection.atEnd(doc)).scrollIntoView());
      }
      view.focus();
    },
    setReadonly(readonly) {
      setEditorReadonly(state, readonly);
    },
    isComposing: () => view.composing,
    caretBlock: () => caretBlockOf(view),
    isSingleLine: () => {
      const { doc } = view.state;
      return (
        doc.childCount === 1 &&
        doc.firstChild?.type.name === 'paragraph' &&
        !doc.textContent.includes('\n')
      );
    },
    insertNewLine() {
      // The editor's own Enter: its keymaps split a list item, add a line of code or a paragraph.
      const enter = new KeyboardEvent('keydown', { key: 'Enter' });
      view.someProp('handleKeyDown', (handle) => handle(view, enter));
    },
    toggle(format) {
      // With no selection, bold, italic or code applies to what is typed next until pressed again.
      // The editor's own bold would take the word at the caret, so a second press unbolded it, and
      // its code does nothing with no selection.
      const { marks } = view.state.schema;
      const mark =
        format === 'bold'
          ? marks['strong']
          : format === 'italic'
            ? marks['emphasis']
            : format === 'code'
              ? marks['inlineCode']
              : undefined;
      if (view.state.selection.empty && mark !== undefined) {
        toggleMark(mark)(view.state, view.dispatch);
      } else if (format === 'bold') toggleBold(ctx);
      else if (format === 'italic') toggleItalic(ctx);
      else if (format === 'code') toggleCode(ctx);
      else toggleBulletList(ctx);
      view.focus();
    },
    linkState() {
      const href = getLinkAtCursor(ctx) ?? undefined;
      const hasSelection = !isSelectionCollapsed(ctx);
      return {
        href,
        text: hasSelection ? '' : (getLinkTextAtCursor(ctx) ?? ''),
        hasSelection,
        range: href === undefined ? null : getLinkRangeAtCursor(ctx),
      };
    },
    linkAnchor: () => resolveLinkPopoverAnchor(view, container) ?? view.dom,
    applyLink(url, text, existing) {
      if (text && existing) updateLinkAtCursor(ctx, text, url);
      else if (text) insertLinkAtCursor(ctx, text, url);
      else applyLinkToSelection(ctx, url);
      view.focus();
    },
    removeLink(range) {
      removeLink(ctx, range ?? undefined);
      view.focus();
    },
    holdPosition(id) {
      const transaction = view.state.tr.deleteSelection();
      transaction.setMeta(heldPositionsKey, {
        hold: { id, position: transaction.selection.from },
      } satisfies HoldMeta);
      view.dispatch(transaction);
    },
    releasePosition(id) {
      if (!heldPositions().has(id)) return;
      view.dispatch(view.state.tr.setMeta(heldPositionsKey, { release: id } satisfies HoldMeta));
    },
    restoreAt(id, text) {
      const position = heldPositions().get(id) ?? view.state.doc.content.size;
      const transaction = view.state.tr.setMeta(heldPositionsKey, {
        release: id,
      } satisfies HoldMeta);
      const end = insertPlainText(transaction, position, text);
      transaction.setSelection(TextSelection.near(transaction.doc.resolve(end), -1));
      view.dispatch(transaction.scrollIntoView());
      view.focus();
    },
    markdownWith(texts) {
      const positions = heldPositions();
      const placed = texts
        .map((entry, index) => ({ index, position: positions.get(entry.id) }))
        .filter(
          (entry): entry is { index: number; position: number } => entry.position !== undefined,
        )
        // From the end, so each stand-in leaves the positions before it alone; at one position the
        // later paste goes in first, so the earlier one ends up before it.
        .sort((left, right) => right.position - left.position || right.index - left.index);
      const transaction = view.state.tr;
      for (const entry of placed) {
        transaction.insertText(
          `${HELD_TEXT_OPEN}${entry.index}${HELD_TEXT_CLOSE}`,
          textPosition(transaction.doc, entry.position),
        );
      }
      const markdown = serialize(transaction.doc).replace(
        HELD_TEXT_PATTERN,
        (_match, index: string) => texts[Number(index)]?.text ?? '',
      );
      const unplaced = texts.filter((entry) => !positions.has(entry.id));
      return `${markdown}${unplaced.map((entry) => entry.text).join('')}`;
    },
    async destroy() {
      await destroyEditor(state);
    },
  };
}
