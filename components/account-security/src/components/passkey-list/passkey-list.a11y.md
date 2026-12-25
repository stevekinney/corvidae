# PasskeyList design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: None yet. COR-3536 holds merge until a design review of its captures.
- Review outcome: Not reviewed.
- Nearest neighbours: DataList, StackedListItem, InlineConfirm.
- Why this component exists: Removing a way to sign in has to say what remains, refuse to remove the last one and work before the page hydrates.
- Findings and resolutions: The remove control is an icon on the row's first line, so the word is not repeated down the list. StackedListItem and InlineConfirm open only with script, so the confirmation is a native disclosure.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: Yes. The remove control is a `summary` drawn as an icon button, which opens a confirmation below its row.
- Reviewer: None yet.
- Review outcome: Not reviewed.

### Focus management

It moves no focus. The confirmation follows its control in the tab order, so Tab from an open control reaches the remove button.

### Keyboard matrix

| Key or gesture | Context | Expected behavior |
| --- | --- | --- |
| Tab | On the page | Moves through each row's remove control, then the add button. |
| Enter or Space | A remove control | Opens or closes its confirmation. |
| Enter or Space | Remove passkey | Sends the form once. |
| Enter or Space | The add button | Calls `onAdd`. |

### Assistive-technology announcements

The list is named by `label`. Each remove control is named for its passkey and reports whether it is open; while open its name and its icon say it closes the confirmation. The open confirmation starts with its question. When a passkey is the only way in, its control is a disabled button described by the reason, which is also visible text. `error` is an alert and `status` is read from a status region.
