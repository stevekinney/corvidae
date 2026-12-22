/**
 * Browser-safe editor surface for Svelte components.
 *
 * This subpath intentionally excludes template rendering helpers that load the
 * markdown rendering pipeline at module-evaluation time.
 *
 * This module is the **single canonical re-export source** for the symbols
 * listed below. Bun's bundler on Linux emits a `Duplicate export of '<name>'`
 * SyntaxError at module evaluation when two package entry points re-export the
 * same name from the same module independently — routing through one module
 * collapses those paths into one and eliminates the duplicate.
 */

export type {
  PlaceholderCompletionConfiguration,
  PlaceholderDecorationConfiguration,
} from '@lostgradient/markdown/templates/types';
export { createEditorAttachment } from './attach.ts';
export {
  redo,
  setHeading,
  setParagraph,
  toggleBlockquote,
  toggleBulletList,
  toggleOrderedList,
  undo,
} from './commands-blocks.ts';
export {
  applyLinkToSelection,
  getLinkAtCursor,
  getLinkRangeAtCursor,
  getLinkTextAtCursor,
  insertLinkAtCursor,
  removeLink,
  updateLinkAtCursor,
} from './commands-links.ts';
export { toggleBold, toggleCode, toggleItalic, toggleStrikethrough } from './commands-marks.ts';
export { getActiveBlockType, getActiveMarks, isSelectionCollapsed } from './commands-state.ts';
export { setEditorReadonly } from './editor-lifecycle.ts';
export { getShortcutDisplay } from './keymap-shortcuts.ts';
export type {
  ActiveBlockType,
  ActiveMarks,
  CaretContext,
  CaretReplacement,
  EditorSelection,
} from './selection-types.ts';
export { DEFAULT_DEBOUNCE_MS } from './types.ts';
export type { EditorHandle, EditorState } from './types.ts';
