/**
 * Custom clipboard behavior for Milkdown (DEP-45).
 *
 * Paste rules:
 * - **Code (VSCode)**: Detect `vscode-editor-data` and insert a fenced code block (with language if available).
 * - **Markdown**: If clipboard provides `text/markdown` or `text/x-markdown`, parse and insert structured content.
 * - **HTML**: Sanitize (DEP-47) then parse and insert. HTML that carries no formatting (only the
 *   spans, paragraphs and line breaks around text) gives way to its plain flavor, read as below.
 * - **Plain text**: Markdown source, read whole through the editor's parser as `setMarkdown` reads
 *   it (`markdown-text.ts`); text pasted into code or with Shift (paste as plain text) goes in as it
 *   is.
 *
 * Copy behavior:
 * - Serialize selection to Markdown via Milkdown serializer
 * - Normalize via DEP-35 `normalize()` before writing to the clipboard
 *
 * @module
 */

import { normalize, sanitizeHtml } from '@lostgradient/markdown';
import type { Ctx } from '@milkdown/ctx';
import {
  DOMParser,
  DOMSerializer,
  type Node as ProseMirrorNode,
  type ResolvedPos,
  type Schema,
  type Slice,
} from 'prosemirror-model';
import { Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';

import { markdownTextSlice, plainTextSlice, type MarkdownParser } from './markdown-text.ts';

function isVscodeClipboardPayload(value: unknown): value is { mode?: unknown } {
  return value !== null && typeof value === 'object';
}

function normalizeMarkdownSafely(markdown: string): string {
  try {
    return normalize(markdown);
  } catch (error) {
    console.warn('Failed to normalize clipboard markdown:', error);
    return markdown;
  }
}

function getMarkdownFromClipboard(dataTransfer: DataTransfer): string {
  // Prefer the markdown-specific clipboard types.
  const markdown =
    dataTransfer.getData('text/markdown') || dataTransfer.getData('text/x-markdown') || '';
  return markdown;
}

function getLanguageHintFromVscodeClipboard(dataTransfer: DataTransfer): string | undefined {
  const vscodeData = dataTransfer.getData('vscode-editor-data');
  if (!vscodeData) return undefined;

  try {
    const parsed: unknown = JSON.parse(vscodeData);
    return isVscodeClipboardPayload(parsed) && typeof parsed.mode === 'string'
      ? parsed.mode
      : undefined;
  } catch {
    return undefined;
  }
}

function getNodeFromSchema(type: string, schema: Schema) {
  const nodeType = schema.nodes[type];
  if (!nodeType) {
    throw new Error(`Missing ProseMirror node type: ${type}`);
  }

  return nodeType;
}

function isTextOnlySlice(slice: Slice): ProseMirrorNode | false {
  if (slice.content.childCount !== 1) return false;

  const node = slice.content.firstChild;
  return isPlainTextNode(node) || isPlainTextParagraph(node);
}

function isPlainTextNode(node: ProseMirrorNode | null): ProseMirrorNode | false {
  return node?.type.name === 'text' && node.marks.length === 0 ? node : false;
}

function isPlainTextParagraph(node: ProseMirrorNode | null): ProseMirrorNode | false {
  if (node?.type.name !== 'paragraph' || node.childCount !== 1) return false;
  return isPlainTextNode(node.firstChild);
}

function insertVscodePaste(
  view: EditorView,
  clipboardData: DataTransfer,
  schema: Schema,
): boolean | undefined {
  const plainText = clipboardData.getData('text/plain');
  if (!clipboardData.getData('vscode-editor-data') || !plainText) return undefined;
  const language = getLanguageHintFromVscodeClipboard(clipboardData);
  const codeBlockType = getNodeFromSchema('code_block', schema);
  const transaction = view.state.tr;
  transaction.replaceSelectionWith(codeBlockType.create({ language }));
  transaction
    .setSelection(
      TextSelection.near(transaction.doc.resolve(Math.max(0, transaction.selection.from - 2))),
    )
    .insertText(plainText.replace(/\r\n?/g, '\n'));
  view.dispatch(transaction);
  return true;
}

function insertMarkdownPaste(
  view: EditorView,
  markdown: string,
  schema: Schema,
  parser: (value: string) => ProseMirrorNode | string | null | undefined,
): boolean | undefined {
  if (!markdown) return undefined;
  const parsed = parser(markdown);
  if (!parsed || typeof parsed === 'string') {
    view.dispatch(view.state.tr.insertText(markdown.replace(/\r\n?/g, '\n')));
    return true;
  }
  // Built in a document with no browsing context: an `img` of the page's own document requests its
  // source as soon as it has one, even while it is detached.
  const dom = DOMSerializer.fromSchema(schema).serializeFragment(parsed.content, {
    document: document.implementation.createHTMLDocument(),
  });
  const slice = DOMParser.fromSchema(schema).parseSlice(dom);
  const textOnlyNode = isTextOnlySlice(slice);
  if (textOnlyNode) {
    view.dispatch(view.state.tr.replaceSelectionWith(textOnlyNode, true));
    return true;
  }
  try {
    view.dispatch(view.state.tr.replaceSelection(slice));
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether `slice` holds anything but paragraphs of unmarked text and line breaks: the HTML it was
 * read from carried formatting the schema knows (bold, a link, a list, a heading, a chip), not only
 * the spans, paragraphs and line breaks a code editor or a page wraps its text in.
 */
function holdsFormatting(slice: Slice): boolean {
  let formatted = false;
  slice.content.descendants((node) => {
    const plain = node.isText || node.type.name === 'paragraph' || node.type.name === 'hardbreak';
    if (node.marks.length > 0 || !plain) formatted = true;
    return !formatted;
  });
  return formatted;
}

/** The slice pasted text takes: its Markdown read, or (pasted with Shift, or unreadable) as it is. */
function pastedTextSlice(
  schema: Schema,
  parse: MarkdownParser,
  text: string,
  $context: ResolvedPos,
  plain: boolean,
): Slice {
  const marks = $context.marks();
  const source = plain
    ? null
    : markdownTextSlice(schema, parse, text, marks, $context.parentOffset > 0);
  return source ?? plainTextSlice(schema, text, marks);
}

function insertHtmlPaste(
  view: EditorView,
  html: string,
  plainText: string,
  schema: Schema,
  parse: MarkdownParser,
  plain: boolean,
): boolean | undefined {
  if (!html) return undefined;
  const template = document.createElement('template');
  template.innerHTML = sanitizeHtml(html);
  const dom = template.content.cloneNode(true);
  template.remove();
  const slice = DOMParser.fromSchema(schema).parseSlice(dom);
  // HTML with no formatting wraps text that is Markdown source (a copy from a code editor, or of
  // this editor's own text, whose plain flavor is its Markdown): the plain flavor is read instead,
  // unless it is pasted as plain text.
  if (plainText && !plain && !holdsFormatting(slice)) {
    const source = pastedTextSlice(schema, parse, plainText, view.state.selection.$from, false);
    view.dispatch(view.state.tr.replaceSelection(source).scrollIntoView());
    return true;
  }
  const textOnlyNode = isTextOnlySlice(slice);
  if (textOnlyNode) {
    view.dispatch(view.state.tr.replaceSelectionWith(textOnlyNode, true));
    return true;
  }
  try {
    view.dispatch(view.state.tr.replaceSelection(slice));
    return true;
  } catch {
    if (!plainText) return false;
    view.dispatch(view.state.tr.insertText(plainText.replace(/\r\n?/g, '\n')));
    return true;
  }
}

/**
 * Milkdown plugin wrapper for the ProseMirror clipboard plugin.
 */
export function createClipboardPlugin(ctx: Ctx, core: typeof import('@milkdown/kit/core')): Plugin {
  const { editorViewOptionsCtx, parserCtx, schemaCtx, serializerCtx } = core;
  const schema = ctx.get(schemaCtx);

  // Ensure editable prop exists (Milkdown issue workaround).
  ctx.update(editorViewOptionsCtx, (previous) => ({
    ...previous,
    editable: previous.editable ?? (() => true),
  }));

  const key = new PluginKey('DEP_45_CLIPBOARD');
  const parse: MarkdownParser = (markdown) => ctx.get(parserCtx)(markdown);
  // ProseMirror reads a paste's text through `clipboardTextParser`, told whether it is pasted as
  // plain text (with Shift), just before it offers the paste to `handlePaste`; it asks the parser
  // only when it reads the text, which pasting as plain text always does.
  let pastedAsPlainText = false;

  return new Plugin({
    key,
    props: {
      handlePaste: (view, event) => {
        const plain = pastedAsPlainText;
        pastedAsPlainText = false;
        const editable = view.props.editable?.(view.state);
        const { clipboardData } = event;
        if (!editable || !clipboardData) return false;

        const currentNode = view.state.selection.$from.node();
        if (currentNode.type.spec.code) return false;

        const plainText = clipboardData.getData('text/plain');
        const vscodeResult = insertVscodePaste(view, clipboardData, schema);
        if (vscodeResult !== undefined) return vscodeResult;
        const markdown = getMarkdownFromClipboard(clipboardData);
        const markdownResult = insertMarkdownPaste(view, markdown, schema, parse);
        if (markdownResult !== undefined) return markdownResult;
        const html = clipboardData.getData('text/html');
        return insertHtmlPaste(view, html, plainText, schema, parse, plain) ?? false;
      },

      // ProseMirror asks this only for text pasted outside a block of code. Text pasted as plain
      // text (with Shift) goes in as it is, as ProseMirror's own plain paste would put it.
      clipboardTextParser: (text, $context, plain) => {
        pastedAsPlainText = plain;
        return pastedTextSlice(schema, parse, text, $context, plain);
      },

      clipboardTextSerializer: (slice) => {
        const serializer = ctx.get(serializerCtx);

        // Try to serialize as a valid doc node first.
        let doc = schema.topNodeType.createAndFill(undefined, slice.content);

        // If the slice is inline-only (common for partial selections), wrap it in a paragraph.
        if (!doc) {
          const paragraphType = schema.nodes['paragraph'];
          if (paragraphType) {
            const paragraph = paragraphType.createAndFill(undefined, slice.content);
            if (paragraph) {
              doc = schema.topNodeType.createAndFill(undefined, paragraph);
            }
          }
        }

        // Fallback to plain text if we can't build a valid document.
        if (!doc) {
          const plain = slice.content.textBetween(0, slice.content.size, '\n\n');
          return normalizeMarkdownSafely(plain);
        }

        const markdown = serializer(doc);
        return normalizeMarkdownSafely(markdown);
      },
    },
  });
}
