# CodeEditor design and accessibility review

CodeEditor loads a CodeMirror 6 editor the first time one mounts. Until it loads, on the server, and wherever it fails to load, a native `<textarea>` is the whole editor, so the field is always usable and always posts with its form.

Once the editor mounts, the textarea stays in the form but is hidden from the page and from assistive technology, and the CodeMirror editable area takes its place. A click on the label moves focus into the editor. A required field keeps the native `required` constraint on the hidden textarea, so an empty required field still blocks form submission and the invalid-field focus goes to the visible editor.

## Design review (required)

- Reviewer: The implementing agent. No independent design reviewer has looked at it.
- Review outcome: Built from JsonEditor's frame with Cinder's tokens unchanged; awaiting an independent look.
- Nearest neighbours: JsonEditor, CodeBlock, Textarea.
- Why this component exists: CodeBlock only displays source and JsonEditor only edits JSON. JavaScript, TypeScript, Markdown and YAML source needs an editor that loads one language and still posts with its form.
- Findings and resolutions: The frame, textarea and marked lines are JsonEditor's, moved here. The additions are the warning tone, the diagnostics list and the Tab hint.

## Novel interaction accessibility review

- Applies: yes, because `tabIndents` makes Tab indent and needs Escape to release it.
- Reviewer: The implementing agent. No independent accessibility reviewer has looked at it.
- Review outcome: Keyboard behavior is covered by unit and browser specs; no screen reader pass has run.

### Focus management

The editable area takes focus from the Tab order and from a click on the label. `focusLine(line)` moves the cursor to that line, scrolls it into view and focuses the editor. If focus is in the textarea when the editor loads, it moves to the editor with the same selection. The quiet focus ring wraps the whole frame, and under forced colors it becomes a system outline.

### Keyboard matrix

| Key or gesture | Context | Expected behavior |
| --- | --- | --- |
| Tab, Shift+Tab | `tabIndents` off (the default) | Focus moves out of the editor. |
| Tab, Shift+Tab | `tabIndents` on | The line indents or outdents. |
| Escape, then Tab | `tabIndents` on | Focus moves out; Escape holds until another key is typed or focus leaves. |
| Ctrl+Shift+[, Ctrl+Shift+] | Cursor in a foldable block | The block folds or unfolds. |
| Tab, Shift+Tab | Textarea before the editor | Focus moves; the textarea never captures Tab. |

### Assistive-technology announcements

The editable area is a `role="textbox"` with `aria-multiline="true"`, labelled by the visible label and described by the description and the diagnostics. With `tabIndents` on, the visually hidden hint "Tab indents. Press Escape, then Tab, to move focus out." is part of that description. A disabled field sets `aria-disabled` and refuses edits. A read-only field sets `aria-readonly`: it stays focusable and selectable and posts with its form, but cannot be edited.

Each marked line is tinted, with a bar at its start, a colored line number and its message under it. An error has a triangle and a warning a circle, so severity is not carried by color alone. The same messages, each with its line and severity, are listed in a polite live region under the frame: visible while the textarea is the editor, visually hidden once CodeMirror draws them in place. An `error` sets `aria-invalid="true"`; a `warning` does not. Syntax colors never carry information the text does not.
