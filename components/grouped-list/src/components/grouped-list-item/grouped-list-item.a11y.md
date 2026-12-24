# GroupedListItem design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Pending. The design-reviewer verdict has not been recorded yet.
- Nearest neighbours: StackedListItem, SettingRow, Avatar.
- Why this component exists: Rows need leading, title, subtitle and trailing slots with aligned columns and a single link target, without a border per row.
- Findings and resolutions: The row is one link through a stretched pseudo-element, so there is one tab stop per row; the trailing and action columns sit above it. The chevron is decorative.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No—a linked row is an ordinary link; an action is an ordinary button.
- Reviewer: Not applicable.
- Review outcome: Pending. The design-reviewer verdict has not been recorded yet.

### Focus management

The link and any action are focusable in document order, and the focus ring wraps the whole row. An action with a `key` keeps its button, and focus, while its key stays, even when the row's actions change places; when the key goes, the button is removed and focus moves to the row, which is focusable only until focus leaves it, so no other action takes the focused button's place. Without a `key` the button is tied to its position: it keeps focus, through a change of label, only while nothing before it comes or goes, and a list that changes under it can give that position another action, so key any list that changes. The row does not restore focus lost because the row itself moved: a list that reorders its rows does that.

### Keyboard matrix

| Key or gesture | Context  | Expected behavior                                |
| -------------- | -------- | ------------------------------------------------ |
| Tab            | Row link | Moves focus to the link; the ring wraps the row. |
| Enter          | Row link | Follows the link.                                |

### Assistive-technology announcements

Text actions are ordinary buttons or links, read after the row's text; a disabled one keeps focus, carries `aria-disabled`, and is described by its reason. A selected row without a link carries aria-current. A linked row is announced as a link with its title text. A time-led row's lead is plain text, so its window and then its caption read in order ("3–6 pm", "45 min left"); urgency is carried by position and wording as well as by colour, never by colour alone. A stale marker draws a decorative clock and its age, with a visually hidden "Stale" before the age; with `staleLabel`, a screen reader hears that text instead of the age, and the same text is the marker's `title`. A linked row's link covers the marker, so a pointer sees no tooltip there.

## Forced colors

The focus ring and the selected outline use system colours.
