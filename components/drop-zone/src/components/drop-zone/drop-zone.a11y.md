# DropZone design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Final review complete—approved.
- Nearest neighbours: FileUpload, Backdrop.
- Why this component exists: A consumer gallery hand-built a whole-window drop target with an overlay and a paste handler, the largest piece of bespoke CSS and script on that page. FileUpload is a box placed on the page; nothing in Cinder takes a drop anywhere in the window.
- Findings and resolutions: The overlay is the overlay scrim with one raised label, so it follows the theme and carries no shadow. It never takes the pointer, so the drop lands on whatever is beneath it and the window's listener reads it. A drop a nested target such as FileUpload already took is left to that target. The component hands over `File` objects only; progress and transport stay in the page.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No—dropping is a pointer-only convenience, and the overlay is not interactive.
- Reviewer: Cinder maintainers
- Review outcome: Approved: the keyboard path stays in the page's own file control.

### Focus management

DropZone never takes focus and has no tab stop. Dragging a file is a pointer gesture, so a page that uses DropZone keeps a `FileUpload` or a file `input` for keyboard and assistive-technology users. Paste is the keyboard route the component adds: with `paste` set, pasting files while focus is on the page takes them, and pasting while focus is in an `input`, a `textarea` or an editable element is left to that field.

### Keyboard matrix

| Key or gesture | Context | Expected behavior |
| --- | --- | --- |
| Drag a file over the window | Anywhere on the page | The overlay appears with its label. |
| Drop | Anywhere on the page | The overlay goes away and `onFilesAccepted` receives the files `accept` allows. |
| Escape while dragging | Anywhere on the page | The browser cancels the drag and the overlay goes away. |
| Ctrl or Cmd with V | Focus not in a text field, `paste` set | `onFilesAccepted` receives the pasted files `accept` allows. |

### Assistive-technology announcements

The overlay is `aria-hidden="true"`: it only draws what the pointer is doing, and a screen reader user cannot drag. DropZone announces nothing itself. The page says what it did with the files, in its own live region or list, as it does for any other intake, and `onReject` hands it the refused files and their messages for that. Set `disabled` while a modal dialog is open, so a file dropped on the dialog's backdrop is not taken by the page behind it.
