import type { HTMLTextareaAttributes } from 'svelte/elements';

/** The languages CodeEditor can highlight. `text` highlights nothing. */
export type CodeEditorLanguage =
  'javascript' | 'typescript' | 'markdown' | 'yaml' | 'json' | 'text';

/** A problem a caller found, marked at one line of the editor. */
export interface CodeEditorDiagnostic {
  /** The one-based line to mark. A line past the end of the document is ignored. */
  line: number;
  /** The message shown under the line. */
  message: string;
  /** An `error` marks the field invalid; a `warning` only marks the line. */
  severity: 'error' | 'warning';
}

/**
 * The props of CodeEditor. Anything a `textarea` takes and not listed here, such as `name`, `form`
 * or `placeholder`, goes to the textarea that is the field's form control.
 */
export type CodeEditorProps = Omit<
  HTMLTextareaAttributes,
  'id' | 'value' | 'class' | 'onchange' | 'oninput' | 'wrap'
> & {
  /** Unique identifier used for the label and description relationships. */
  id: string;
  /** The source text. Bind it with `bind:value`, or read edits from `onValueChange`. */
  value?: string;
  /** Visible label for the editor. */
  label: string;
  /** The language to highlight. Only the chosen language is downloaded. Defaults to `'text'`. @default 'text' */
  language?: CodeEditorLanguage;
  /** Supporting text announced with the editor. */
  description?: string | undefined;
  /** The most lines the editor shows before it scrolls. It grows with its content from a three-line minimum up to this height. Defaults to 8. @default 8 */
  rows?: number;
  /** Disables the editor. A disabled field is not posted with its form. */
  disabled?: boolean;
  /** Refuses edits. A read-only field stays focusable and selectable and posts with its form. */
  readonly?: boolean;
  /** Marks the field as required, so an empty one blocks form submission. */
  required?: boolean;
  /**
   * How a line longer than the editor is shown. Left unset, it scrolls sideways and wraps below
   * 640px. `'off'` always scrolls; `'soft'` and `'hard'` always wrap.
   */
  wrap?: 'soft' | 'hard' | 'off' | undefined;
  /** Problems to mark at specific lines, each shown with its message under the line. */
  diagnostics?: readonly CodeEditorDiagnostic[];
  /**
   * Whether Tab indents instead of moving focus. When on, press Escape and then Tab to move focus
   * out of the editor. Defaults to false. @default false
   */
  tabIndents?: boolean;
  /** Called with the new source whenever the person edits it, never for a change to `value`. */
  onValueChange?: ((value: string) => void) | undefined;
  /** Extra class names merged onto the field wrapper. */
  class?: string | undefined;
};
