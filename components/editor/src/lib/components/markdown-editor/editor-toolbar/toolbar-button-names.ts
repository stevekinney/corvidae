import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';

/** A formatting toolbar control, by name. */
export type MarkdownToolbarButton =
  | 'undo'
  | 'redo'
  | 'block-type'
  | 'bold'
  | 'italic'
  | 'code'
  | 'strikethrough'
  | 'link'
  | 'bullet-list'
  | 'ordered-list'
  | 'blockquote';

/** Names that replace the toolbar buttons' own. */
export type ToolbarButtonLabels = Partial<Record<MarkdownToolbarButton, string>>;

const NAMES: Record<MarkdownToolbarButton, true> = {
  undo: true,
  redo: true,
  'block-type': true,
  bold: true,
  italic: true,
  code: true,
  strikethrough: true,
  link: true,
  'bullet-list': true,
  'ordered-list': true,
  blockquote: true,
};

/**
 * The list a caller asked for, in its order, without repeats or names no button has. An untyped
 * caller can send anything, so an unknown name is reported and skipped rather than drawn empty.
 */
export function knownToolbarButtons(
  requested: readonly MarkdownToolbarButton[],
): MarkdownToolbarButton[] {
  return [...new Set(requested)].filter((name) => {
    if (Object.hasOwn(NAMES, name)) return true;
    devWarn(`MarkdownField has no toolbar button named "${name}"`);
    return false;
  });
}
