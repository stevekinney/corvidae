/**
 * What a component built on CodeEditor, such as JsonEditor, supplies to the CodeEditor it renders.
 * It travels by context, so it adds nothing to CodeEditor's public props.
 */
import type { Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { getContext, setContext, type Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

export interface CodeEditorHost {
  /** The class name the host's elements are named after, beside CodeEditor's own. */
  readonly classPrefix: string;
  /**
   * The fetch of the host's own chunk, or `undefined` until it starts. The editor mounts once this
   * and the runtime have both arrived.
   */
  readonly loading: Promise<void> | undefined;
  /** The host's language and behavior, set before `loading` resolves. */
  readonly extensions: Extension | undefined;
  /** Content drawn inside the frame, above the text. */
  readonly toolbar: Snippet;
  /** Content drawn under the field. */
  readonly message: Snippet;
  /** The complete `aria-describedby`, which replaces CodeEditor's own. */
  readonly describedBy: string | undefined;
  /** The `aria-invalid` value, which replaces CodeEditor's own. */
  readonly ariaInvalid: HTMLAttributes<HTMLElement>['aria-invalid'];
  /** Whether the frame draws its invalid border. */
  readonly frameInvalid: boolean;
  /** Told the CodeMirror view when it mounts, and `undefined` when it goes. */
  onViewChange: (view: EditorView | undefined) => void;
}

const codeEditorHostKey = Symbol('cinder-code-editor-host');

export function setCodeEditorHost(host: CodeEditorHost): void {
  setContext(codeEditorHostKey, host);
}

export function getCodeEditorHost(): CodeEditorHost | undefined {
  return getContext<CodeEditorHost | undefined>(codeEditorHostKey);
}
