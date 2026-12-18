import type { CommandMenuCaretSource } from './command-menu.types.ts';

/** Every anchor kind `CommandMenu` accepts. */
export type CommandMenuAnchor = HTMLInputElement | HTMLTextAreaElement | CommandMenuCaretSource;

/**
 * True for a caret source, false for a text field. A caret source is a plain object that carries
 * `getCaretRect`; no DOM element does, so the check needs no DOM globals and holds during SSR.
 */
export function isCaretSource(anchor: CommandMenuAnchor): anchor is CommandMenuCaretSource {
  return 'getCaretRect' in anchor && typeof anchor.getCaretRect === 'function';
}
