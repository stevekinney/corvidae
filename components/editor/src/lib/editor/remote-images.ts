/**
 * Keeps the rich surface from requesting remote images. The image stays in the document, so the
 * Markdown is written back unchanged; only what the surface draws in its place differs.
 */
import { DOMSerializer, type Node as ProseMirrorNode } from 'prosemirror-model';
import type { EditorView, NodeViewConstructor } from 'prosemirror-view';
import { isSuppressedImageSource } from './suppressed-image-source.ts';

/**
 * Whether to hold remote images back, read live. It travels beside `EditorConfig` and
 * `EditorAttachmentOptions` as `document-edit-hook.ts` does, so it stays package-internal.
 */
export type RemoteImageOption = { suppressRemoteImages?: () => boolean };

/** Draws an image node: a note that it was held back, or the schema's own `img`. */
function createImageNodeView(suppresses: () => boolean): NodeViewConstructor {
  return (node: ProseMirrorNode) => {
    const source = String(node.attrs['src'] ?? '');
    // Decided before any `img` exists: an element requests its source as soon as it has one, even
    // while it is detached from the page.
    if (suppresses() && isSuppressedImageSource(source)) {
      const note = document.createElement('span');
      note.className = 'markdown-editor-held-image';
      const alternativeText = String(node.attrs['alt'] ?? '');
      note.textContent =
        alternativeText === ''
          ? 'Remote image not loaded'
          : `Remote image not loaded: ${alternativeText}`;
      return { dom: note };
    }
    const toDOM = node.type.spec.toDOM;
    if (!toDOM) throw new Error('The image node has no DOM representation');
    return { dom: DOMSerializer.renderSpec(document, toDOM(node)).dom };
  };
}

/** The node views an editor that may hold images back draws with. */
export function imageNodeViews(suppresses: () => boolean): { image: NodeViewConstructor } {
  return { image: createImageNodeView(suppresses) };
}

/** Redraws every image, after whether remote ones are held back has changed. */
export function redrawImages(view: EditorView, suppresses: () => boolean): void {
  // A new constructor is what makes ProseMirror draw the existing nodes again.
  view.setProps({ nodeViews: { ...view.props.nodeViews, ...imageNodeViews(suppresses) } });
}
