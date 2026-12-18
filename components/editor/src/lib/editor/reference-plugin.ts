/**
 * Reference chips as Milkdown plugins: the `reference` node, the Markdown transform that turns a
 * configured `[label](scheme:id)` link into one, and the keys that treat a chip as one unit.
 *
 * Parsing happens on the Markdown syntax tree, so a link inside a code span or a code block is
 * never one: those are not link nodes. A chip keeps the exact source it was loaded from and
 * writes it back verbatim, so loading and saving a document does not rewrite a label's escapes.
 * A chip a host inserts has no source and is written in the canonical form.
 *
 * @module
 */

import type { MilkdownPlugin } from '@milkdown/ctx';
import { $nodeSchema, $remark } from '@milkdown/kit/utils';
import type { NodeType, Node as ProseMirrorNode } from 'prosemirror-model';
import { NodeSelection, Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';

import { createLazyProsePlugin } from './milkdown-plugin-runtime.js';
import {
  isStorableReference,
  readReferenceDestination,
  referenceAccessibleName,
  serializeReference,
  type ResolvedReferenceSchemes,
} from './reference-schemes.js';

/** The name of the chip's node type, and of the Markdown tree node it is parsed from. */
export const REFERENCE_NODE_NAME = 'reference';

type SyntaxNode = {
  type: string;
  url?: string;
  value?: string;
  children?: SyntaxNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
  [key: string]: unknown;
};

function isSyntaxNode(value: unknown): value is SyntaxNode {
  return typeof value === 'object' && value !== null && 'type' in value;
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** The plain text of a link's label: what the chip shows. */
function readLabel(node: SyntaxNode): string {
  if (typeof node.value === 'string') return node.value;
  if (node.type === 'break') return ' ';
  return (node.children ?? []).map(readLabel).join('');
}

function readReferenceNode(
  link: SyntaxNode,
  source: string,
  schemes: ResolvedReferenceSchemes,
): SyntaxNode | null {
  const start = link.position?.start.offset;
  const end = link.position?.end.offset;
  if (typeof link.url !== 'string' || start === undefined || end === undefined) return null;
  // An autolink, a reference-style link and anything spread over several lines are ordinary.
  const raw = source.slice(start, end);
  if (!raw.startsWith('[') || !raw.endsWith(')') || /[\r\n]/u.test(raw)) return null;
  const destination = readReferenceDestination(link.url, schemes);
  const label = readLabel(link);
  if (!destination || label.length === 0) return null;
  return { type: REFERENCE_NODE_NAME, label, ...destination, raw };
}

function transformLinks(node: SyntaxNode, source: string, schemes: ResolvedReferenceSchemes) {
  const children = node.children;
  if (!children) return;
  children.forEach((child, index) => {
    if (child.type === 'link') {
      const reference = readReferenceNode(child, source, schemes);
      if (reference) children[index] = reference;
      return;
    }
    transformLinks(child, source, schemes);
  });
}

function attributeValue(dom: HTMLElement, name: string): string {
  return dom.getAttribute(name) ?? '';
}

/**
 * The `reference` node and the Markdown transform that produces it, or no plugins at all when no
 * scheme is configured, so an editor without schemes is exactly the editor it was.
 */
export function createReferenceSchemaPlugins(schemes: ResolvedReferenceSchemes): MilkdownPlugin[] {
  if (schemes.size === 0) return [];

  const remarkPlugin = $remark('referenceLinks', () => () => (tree, file) => {
    const source = typeof file.value === 'string' ? file.value : null;
    if (source !== null && isSyntaxNode(tree)) transformLinks(tree, source, schemes);
  });

  const nodeSchema = $nodeSchema(REFERENCE_NODE_NAME, () => ({
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,
    draggable: false,
    attrs: {
      label: { default: '' },
      scheme: { default: '' },
      id: { default: '' },
      raw: { default: '' },
    },
    parseDOM: [
      {
        tag: 'span[data-cinder-reference]',
        getAttrs: (dom: HTMLElement | string) => {
          if (typeof dom === 'string') return false;
          const scheme = attributeValue(dom, 'data-reference-scheme');
          const label = attributeValue(dom, 'data-reference-label');
          const id = attributeValue(dom, 'data-reference-id');
          // Pasted HTML is untrusted: a chip is only what a host could have inserted, and it is
          // stored in the canonical form. Its source text is never read back from the markup,
          // because the stored form is written to the document verbatim.
          if (!schemes.has(scheme) || !isStorableReference({ label, scheme, id })) return false;
          return { label, scheme, id, raw: '' };
        },
      },
    ],
    toDOM: (node: ProseMirrorNode) => {
      const { label, scheme, id } = node.attrs as Record<string, string>;
      // The markup is the display Chip's own (`components/chip/src/components/chip/chip.svelte`):
      // its class, neutral variant, medium size and label element, so its stylesheet draws the
      // chip and nothing here re-creates it. `data-cinder-reference` is the editor's hook.
      return [
        'span',
        {
          class: 'cinder-chip',
          'data-cinder-variant': 'neutral',
          'data-cinder-size': 'md',
          'data-cinder-reference': '',
          'data-reference-scheme': scheme,
          'data-reference-id': id,
          'data-reference-label': label,
          role: 'img',
          'aria-label': referenceAccessibleName(label ?? '', schemes.get(scheme ?? '')?.kind),
        },
        ['span', { class: 'cinder-chip__label' }, label],
      ];
    },
    parseMarkdown: {
      match: (node) => node.type === REFERENCE_NODE_NAME,
      runner: (state, node, type) => {
        state.addNode(type, {
          label: readString(node['label']),
          scheme: readString(node['scheme']),
          id: readString(node['id']),
          raw: readString(node['raw']),
        });
      },
    },
    toMarkdown: {
      match: (node) => node.type.name === REFERENCE_NODE_NAME,
      runner: (state, node) => {
        const { label, scheme, id, raw } = node.attrs as Record<string, string>;
        // An `html` node is written verbatim: the stored form is not escaped a second time.
        state.addNode(
          'html',
          undefined,
          raw || serializeReference({ label: label ?? '', scheme: scheme ?? '', id: id ?? '' }),
        );
      },
    },
  }));

  return [remarkPlugin, nodeSchema].flat();
}

const referenceKeysPluginKey = new PluginKey('referenceKeys');

function hasNoModifiers(event: KeyboardEvent): boolean {
  return !(event.shiftKey || event.altKey || event.ctrlKey || event.metaKey);
}

function referenceBeside(
  selection: TextSelection,
  direction: -1 | 1,
  type: NodeType,
): ProseMirrorNode | null {
  const { $head } = selection;
  if ($head.textOffset !== 0) return null;
  const node = direction < 0 ? $head.nodeBefore : $head.nodeAfter;
  return node?.type === type ? node : null;
}

/**
 * Handle Arrow Left, Arrow Right, Backspace and Delete so a chip is one unit: an arrow steps over
 * it in one press, Backspace and Delete remove it whole, and a selected chip collapses to a caret
 * beside it. Everything else, and every press with a modifier, is left to the editor.
 */
function handleReferenceKey(view: EditorView, event: KeyboardEvent, type: NodeType): boolean {
  if (!hasNoModifiers(event) || event.isComposing) return false;
  const direction = event.key === 'ArrowLeft' || event.key === 'Backspace' ? -1 : 1;
  const isArrow = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
  const isDelete = event.key === 'Backspace' || event.key === 'Delete';
  if (!isArrow && !isDelete) return false;

  const { state } = view;
  const { selection } = state;
  const transaction = state.tr;

  if (selection instanceof NodeSelection && selection.node.type === type) {
    if (isDelete) transaction.deleteSelection();
    else {
      const position = direction < 0 ? selection.from : selection.to;
      transaction.setSelection(TextSelection.create(state.doc, position));
    }
  } else if (selection instanceof TextSelection && selection.empty) {
    const node = referenceBeside(selection, direction, type);
    if (!node) return false;
    const position = selection.head;
    const other = position + direction * node.nodeSize;
    if (isDelete) transaction.delete(Math.min(position, other), Math.max(position, other));
    else transaction.setSelection(TextSelection.create(state.doc, other));
  } else {
    return false;
  }

  view.dispatch(transaction.scrollIntoView());
  return true;
}

/** The key handling for chips. It runs after the keymaps, which decline these keys beside a chip. */
export function createReferenceKeysPlugin(schemes: ResolvedReferenceSchemes): MilkdownPlugin[] {
  if (schemes.size === 0) return [];
  return [
    createLazyProsePlugin(
      () =>
        new Plugin({
          key: referenceKeysPluginKey,
          props: {
            handleKeyDown(view, event) {
              const type = view.state.schema.nodes[REFERENCE_NODE_NAME];
              return type ? handleReferenceKey(view, event, type) : false;
            },
          },
        }),
    ),
  ];
}
