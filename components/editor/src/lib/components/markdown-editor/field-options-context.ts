import { optionalContext } from '@lostgradient/foundation/_internal/optional-context.ts';
import { createContext } from 'svelte';
import type {
  MarkdownToolbarButton,
  ToolbarButtonLabels,
} from './editor-toolbar/toolbar-button-names.ts';

/**
 * What MarkdownField asks of the editor it holds, read live. Package-internal on purpose, so the
 * options add nothing to MarkdownEditor's own props.
 */
export type MarkdownFieldEditorOptions = {
  /** The buttons to draw, in order, or `undefined` for the whole toolbar. */
  toolbarButtons: () => readonly MarkdownToolbarButton[] | undefined;
  /** The toolbar's accessible name. */
  toolbarLabel: () => string;
  suppressRemoteImages: () => boolean;
  /** Names that replace a button's own, or `undefined` to keep them all. */
  toolbarButtonLabels: () => ToolbarButtonLabels | undefined;
};

const [getStrict, setRaw, hasOptions] = createContext<MarkdownFieldEditorOptions>();

export function setMarkdownFieldEditorOptions(options: MarkdownFieldEditorOptions): void {
  setRaw(options);
}

export const getMarkdownFieldEditorOptions: () => MarkdownFieldEditorOptions | undefined =
  optionalContext(getStrict, hasOptions);
