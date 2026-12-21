# MarkdownField accessibility

## Pattern

MarkdownField is a labelled multi-line rich-text field. The editing surface is the `MarkdownEditor` ProseMirror element: a `contenteditable` with `role="textbox"` and `aria-multiline="true"`. A toggle button above it hides and shows the formatting toolbar.

Purpose: Edit formatted text whose stored value is Markdown, without showing Markdown syntax.

## Design review

Nearest neighbours: `Textarea`, `MarkdownEditor` and `Toolbar`. Textarea edits raw text. `MarkdownEditor` is a document editor with source and preview modes. MarkdownField is admitted because it joins the editor engine to the form-field contract (label, description, error, name and value) and adds the toolbar toggle; it composes `MarkdownEditor` and edits no document itself.

## Label and description

A `contenteditable` cannot be named by `<label for>`, so the visible label is drawn as a caption and the editing surface points `aria-labelledby` at it. Inside a `FormField` the surface points at the field's label. The `label` prop is also the surface's `aria-label` fallback. `description` and `error` are wired into `aria-describedby`, and an error sets `aria-invalid="true"`, as Textarea does. `required` sets `aria-required="true"`.

## Keyboard and focus

- Tab moves from the toggle button to the toolbar (a single Tab stop) and then into the editing surface.
- The toolbar's commands and their shortcuts (bold, italic, link, list) act on the selection in the surface.
- The toggle button is a normal button: Enter or Space hides or shows the toolbar. Hiding it while focus is on the toggle leaves focus on the toggle.

## Names, roles, and state

- The editing surface has `role="textbox"`, `aria-multiline="true"` and the field's label as its accessible name.
- The toggle button is named "Hide formatting" while the toolbar shows and "Show formatting" while it is hidden, and exposes `aria-pressed` (true while the toolbar shows).
- `readonly` and `disabled` make the surface read-only, hide the toolbar and the toggle, and `disabled` also sets `aria-disabled="true"` and stops the value submitting.
- The value submits through the form's `formdata` event, so the field renders no extra control for it.

## Verification

- Tab through the field and confirm the order: toggle button, toolbar, editing surface.
- With a screen reader, focus the surface and confirm it is announced as a multi-line text box named by the label, with the description and error read after it.
- Apply bold, a link and a list by keyboard only and confirm the result is announced as formatted text.
- Hide the toolbar, then show it again from the toggle, and confirm the toggle's state is announced.
- Check the focus ring and forced-colors mode.

Related components: `markdown-editor`, `textarea`, `form-field`.
