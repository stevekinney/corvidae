# MarkdownEditor Accessibility

## Pattern

MarkdownEditor is a labelled multi-line text field with a mode switch (Write and Preview) and a formatting toolbar. The editing surface is a native `<textarea>`, so text entry, selection, undo and spell checking are the browser's own.

Purpose: Edit Markdown source and check its rendered form before saving.

## Design review

Nearest neighbours: `Textarea`, `Markdown`, `Toolbar` and `SegmentedControl`. Textarea has no formatting commands or preview, and Markdown only renders. MarkdownEditor is admitted because it joins them under one label and one value; it composes those components rather than redrawing them.

## Label and description

The `label` prop (or the surrounding `FormField`) renders a `<label for={id}>` tied to the textarea, so the field is announced by name on focus and the label click target moves focus into the textarea. `description` and `error` are wired into `aria-describedby`, and an error sets `aria-invalid="true"`, exactly as Textarea does.

## Keyboard and focus

- The mode switch is a radio group: arrow keys move between Write and Preview, and Tab leaves the group.
- The formatting toolbar is a single Tab stop. Arrow keys, Home and End move between Bold, Italic, Link and Bulleted list, and Enter or Space runs the focused command.
- A toolbar command edits the selection and then returns focus to the textarea with the result selected, so a person can keep typing or press the command again to undo it.
- In Preview the toolbar is removed from the tab order because the commands have nothing to act on.

## Names, roles, and state

- The mode switch has the accessible name "Editor mode"; its options are named Write and Preview.
- The toolbar has the accessible name "Formatting". Each command is an icon-only button with a text name (Bold, Italic, Link, Bulleted list) and a decorative, `aria-hidden` icon.
- Preview is a `role="region"` named "Preview". Rendered Markdown keeps the semantics of the `Markdown` component (headings, lists, links).
- The textarea stays in the document, hidden, while Preview shows. Hidden content is out of the accessibility tree, so a screen reader reads only the visible pane.
- `disabled` disables the textarea, the toolbar and the mode switch together.

## Verification

- Tab through the field in Write mode and confirm the order: mode switch, toolbar, textarea.
- Run each toolbar command by keyboard only and confirm focus returns to the textarea with the new text selected.
- Switch to Preview with the keyboard, confirm the region is announced as "Preview", and switch back.
- Check the focus ring, forced-colors mode and a narrow layout, where the mode switch and toolbar wrap onto separate rows.

Related components: `textarea`, `markdown`, `toolbar`, `segmented-control`, `form-field`.
