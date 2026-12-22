/** The rich editor and link popover for a composer whose host draws its own chrome. */
import '../components/markdown-editor/prosemirror.css';

export {
  default as LinkPopover,
  type LinkPopoverMode,
  type LinkPopoverProps,
} from '../components/markdown-editor/editor-toolbar/link-popover.svelte';
export {
  createRichComposer,
  type ComposerAnchor,
  type ComposerLinkState,
  type RichComposer,
  type RichComposerOptions,
} from './rich-composer.ts';
