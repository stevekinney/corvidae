# SessionList design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: None yet. COR-3536 holds merge until a design review of its captures.
- Review outcome: Not reviewed.
- Nearest neighbours: DataList, StackedListItem, Table.
- Why this component exists: It marks the session reading the list and ends the others with forms that work before the page hydrates.
- Findings and resolutions: Each end button is an icon beside its session, so the words are not repeated down the list; ending all the others keeps its words under the list.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. Its controls are submit buttons in native forms.
- Reviewer: Not applicable.
- Review outcome: No novel interaction review required.

### Focus management

It moves no focus. A button that is sending its form stays focusable.

### Keyboard matrix

| Key or gesture | Context | Expected behavior |
| --- | --- | --- |
| Tab | On the page | Moves through each other session's end button, then the button that ends them all. |
| Enter or Space | An end button | Sends its form once. |

### Assistive-technology announcements

The list is named by `label`. Each end button is named for its session. The current session says so in words and has no button. `error` is an alert and `status` is read from a status region.
