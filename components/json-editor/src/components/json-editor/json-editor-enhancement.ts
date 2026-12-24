/**
 * What JSON adds to CodeEditor: the language, schema completion, and the Format command.
 *
 * Only `json-editor.svelte` reaches this module, and only through a dynamic `import()` when an
 * editor mounts, so it is a separate chunk that pages without a JsonEditor never download. Do not
 * import it statically from anywhere on the component's public entry path;
 * `json-editor.bundle-boundary.test.ts` fails the build if one does.
 */
import { autocompletion } from '@codemirror/autocomplete';
import { json } from '@codemirror/lang-json';
import { type Extension, Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';

import { formatJson } from './json-editor-format.ts';
import { createSchemaCompletionSource } from './json-editor-schema-completion.ts';
import type { JsonEditorSchema } from './json-editor.types.ts';

// The frame's quiet focus ring wraps the status and Format with the text, so the editor draws none.
const theme = EditorView.theme({ '&.cm-focused': { outline: 'none' } });

/** Pretty-print the whole document. Returns `false` when it is empty, invalid, or read-only. */
export function formatJsonDocument(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const formatted = formatJson(view.state.doc.toString());
  if (formatted === undefined) return false;
  if (formatted === view.state.doc.toString()) return true;
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: formatted },
    selection: { anchor: Math.min(view.state.selection.main.head, formatted.length) },
    userEvent: 'input.format',
  });
  return true;
}

/** The extensions a JsonEditor adds to its CodeEditor, completing from `schema` when given one. */
export function jsonEditorExtensions(schema: JsonEditorSchema | undefined): Extension {
  return [
    json(),
    // CodeMirror names a shifted letter two ways: the capital letter where the key event carries
    // it, and shift plus the base letter where Option rewrites the character.
    Prec.high(
      keymap.of([
        { key: 'Alt-F', run: formatJsonDocument },
        { key: 'Shift-Alt-f', run: formatJsonDocument },
      ]),
    ),
    theme,
    schema === undefined
      ? []
      : autocompletion({ override: [createSchemaCompletionSource(schema)], icons: false }),
  ];
}
