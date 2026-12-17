import MarkdownEditor from './markdown-editor.svelte';

export default MarkdownEditor;
export type { EditorMode, MarkdownEditorProps, ToolbarContext } from './markdown-editor.types.ts';
export { MarkdownEditor };
// MarkdownEditor's link popover, for a host that drives the editor engine itself (Chat's composer).
export {
  default as LinkPopover,
  type LinkPopoverMode,
  type LinkPopoverProps,
} from './editor-toolbar/link-popover.svelte';
export { resolveLinkPopoverAnchor } from './link-popover-anchor.ts';
