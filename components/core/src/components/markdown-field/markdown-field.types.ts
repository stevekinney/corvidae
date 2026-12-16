import type { HTMLTextareaAttributes } from 'svelte/elements';

/** Which pane of the Markdown editor is showing. */
export type MarkdownEditorMode = 'write' | 'preview';

/** Props for the Markdown editor: a labelled Write and Preview form control with a formatting toolbar. */
export type MarkdownEditorProps = Omit<HTMLTextareaAttributes, 'class' | 'value'> & {
  /** Unique identifier — required for label association and ARIA wiring. */
  id: string;
  /** Bound Markdown source. */
  value?: string;
  /** Which pane is showing. Bindable. Defaults to `"write"`. */
  mode?: MarkdownEditorMode;
  /** Visible label rendered in a `<label>` element associated via `for`. */
  label?: string;
  /** Helper text displayed below the editor; wired via `aria-describedby`. */
  description?: string;
  /** Validation error message; sets `aria-invalid="true"` and `aria-describedby`. */
  error?: string;
  /** Number of visible text rows in Write mode. Defaults to 8. */
  rows?: number;
  /** Marks the field as required. Passed through to the native `required` attribute. */
  required?: boolean;
  /** Appends "Optional" to the visible label. Do not combine with `required`; required wins. */
  optional?: boolean;
  /** Disables the editor, its toolbar and its mode switch. */
  disabled?: boolean;
  /** Extra class names merged with `.cinder-markdown-editor`. */
  class?: string;
};
