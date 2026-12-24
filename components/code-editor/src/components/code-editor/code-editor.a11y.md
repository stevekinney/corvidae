# CodeEditor accessibility

CodeEditor loads a CodeMirror 6 editor the first time one mounts. Until it loads, on the server, and wherever it fails to load, a native `<textarea>` is the whole editor, so the field is always usable and always posts with its form.

Once the editor mounts, the textarea stays in the form but is hidden from the page and from assistive technology, and the CodeMirror editable area takes its place. That area is a `role="textbox"` with `aria-multiline="true"`, labelled by the visible label through `aria-labelledby`, and described by the description and the diagnostics through `aria-describedby`. A click on the label moves focus into the editor. A required field sets `aria-required` and keeps the native `required` constraint on the hidden textarea, so an empty required field still blocks form submission and the invalid-field focus goes to the visible editor. A disabled field sets `aria-disabled` and refuses edits. A read-only field sets `aria-readonly`: it stays focusable and selectable and posts with its form, but it cannot be edited.

## Tab

By default Tab and Shift+Tab move focus out of the editor, so a keyboard user can never be trapped. With `tabIndents` on, Tab indents and Shift+Tab outdents, and pressing Escape frees the next Tab or Shift+Tab to move focus out. Escape stays in force until another key is pressed. The editor says so: a visually hidden hint, "Tab indents. Press Escape, then Tab, to move focus out.", is part of the editable area's description. The textarea that serves before the editor loads never captures Tab.

## Diagnostics

Each marked line is tinted, with a bar at its start, a colored line number and its message under it. An error has a triangle and a warning a circle, so severity is not carried by color alone. The same messages, each with its line and severity, are listed in a polite live region under the frame: visible while the textarea is the editor, visually hidden once CodeMirror draws them in place. An `error` sets `aria-invalid="true"`; a `warning` does not.

## Keys

- `Ctrl+Shift+[` and `Ctrl+Shift+]`: fold and unfold the block at the cursor. The fold gutter markers are also clickable.

The quiet focus ring wraps the whole frame while the editor has focus, and under forced colors it becomes a system outline. Syntax colors never carry information the text does not. Keep the label specific to what is being edited: the placeholder is not a replacement for it.

## Design review

The frame, textarea and marked lines are JsonEditor's, moved here with the Cinder tokens unchanged. The additions are the warning tone, the diagnostics list and the Tab hint.
