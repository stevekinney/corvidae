# BadgeGroup design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Loupe audit round three (2026-12-16) captured every example at 375 and 1280 px in light and dark: 1 of 5 cells passed cold review, with 3 LOW findings across two reviewers. Each one went to the round-three fix wave, which fixed, decided or declined it; the next audit round's capture shows the result on screen.
- Nearest neighbours: Badge, Callout, Banner, Link.
- Why this component exists: A hero announcement is a badge and a line of text inside one pill, usually one link. Hero's examples hand-built it from a bordered wrapper, a text run and a Link, with a name that depended on how the pieces happened to be split. BadgeGroup is that pill as a component with one accessible name.
- Findings and resolutions: The pill composes Badge, which is a plain `span`, so nothing interactive nests in the link and it keeps one tab stop. A literal space between the badge and the message keeps the name "New We just shipped audit logs". `badgePlacement="end"` reorders with CSS `order`, not the DOM, so the name reads badge first in both placements. The pill hugs its content, wraps inside a narrow parent and never overflows. Only the inner Badge carries the tone; the pill stays a light surface.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. A linked BadgeGroup is one ordinary link; a static one is plain text.
- Reviewer: Not applicable.
- Review outcome: Not applicable.

### Focus management

A linked pill is one tab stop and shows a focus ring around the whole pill. A static pill takes no focus. Nothing moves focus.

### Keyboard matrix

| Key or gesture | Context                  | Expected behavior              |
| -------------- | ------------------------ | ------------------------------ |
| Tab            | Before a linked pill     | Moves focus to the pill, once. |
| Enter          | A linked pill is focused | Follows the link.              |

### Assistive-technology announcements

A linked pill is a link named by its text, the badge then the message. The trailing arrow is `aria-hidden`. A static pill is text. With `target="_blank"` and no `rel`, the pill adds `noopener noreferrer`.
