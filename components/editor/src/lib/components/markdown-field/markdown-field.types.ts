import type { HTMLAttributes } from 'svelte/elements';
import type { MarkdownToolbarButton } from '../markdown-editor/editor-toolbar/toolbar-button-names.ts';

export type { MarkdownToolbarButton };

/** Props for the rich-text Markdown form field: a labelled editing surface whose value is Markdown. */
export type MarkdownFieldProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  'id' | 'class' | 'onchange' | 'onselectionchange' | 'aria-describedby'
> & {
  /** Unique identifier — required for label association and ARIA wiring. */
  id: string;
  /** Bound Markdown source. Rich-text edits write Markdown here, and setting it renders it formatted. */
  value?: string | undefined;
  /** Form field name. The Markdown submits with a native form under this name. */
  name?: string | undefined;
  /** Id of the form the value submits with, when the field is not inside it. */
  form?: string | undefined;
  /** Visible label. It is also the accessible name of the editable surface. */
  label?: string | undefined;
  /** Helper text displayed below the editor; wired via `aria-describedby`. */
  description?: string | undefined;
  /** Validation error message; sets `aria-invalid="true"` and `aria-describedby`. */
  error?: string | undefined;
  /** Hint text shown while the field is empty. There is none unless it is given. */
  placeholder?: string | undefined;
  /** Least height of the editable surface, in lines of its text. It grows with its content. Defaults to `4`. */
  rows?: number | undefined;
  /** Marks the field as required: an empty field blocks its form's submission, as a `textarea` does. */
  required?: boolean | undefined;
  /** Appends "Optional" to the visible label. Do not combine with `required`; required wins. */
  optional?: boolean | undefined;
  /** Makes the surface read-only. The formatting toolbar is hidden with it. */
  readonly?: boolean | undefined;
  /** Disables the field: the surface is read-only, nothing is submitted and nothing is required. */
  disabled?: boolean | undefined;
  /** Whether the formatting toolbar shows. Bindable. Defaults to `true`. */
  toolbarVisible?: boolean | undefined;
  /**
   * The formatting buttons to show, in order. All of them stay in view, wrapping in a narrow field.
   * An empty list draws no toolbar. Keyboard shortcuts work whether or not their button shows.
   * Defaults to the whole toolbar.
   */
  toolbarButtons?: readonly MarkdownToolbarButton[] | undefined;
  /** The toolbar's accessible name. Defaults to `"Formatting toolbar"`. */
  toolbarLabel?: string | undefined;
  /**
   * Names that replace the buttons' own, for each one's accessible name and tooltip. A name for
   * `block-type` replaces the words "Block type", and the current value still follows. A button
   * given no name keeps its own.
   */
  toolbarButtonLabels?: Partial<Record<MarkdownToolbarButton, string>> | undefined;
  /**
   * Offered every key in the surface first. Return `true` to take the key: the editor then ignores
   * it and prevents its default action. Propagation is not stopped.
   */
  onBeforeKeyDown?: ((event: KeyboardEvent) => boolean | void) | undefined;
  /**
   * Hold back the images the Markdown renderer's `suppressRemoteImages` holds back, so none is
   * requested. In place of each, the field shows a note: "Remote image blocked" and the image's
   * alternative text. The value keeps the image. Defaults to `false`.
   */
  suppressRemoteImages?: boolean | undefined;
  /** Extra class names merged with `.cinder-markdown-field`. */
  class?: string | undefined;
  /** Called with the Markdown after each rich-text edit settles. */
  onValueChange?: ((value: string) => void) | undefined;
  /** Id list of elements that describe the field, added after the description and error. */
  'aria-describedby'?: string | null | undefined;
};
