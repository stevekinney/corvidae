# PersonCard design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Approved: stacked avatar grid, portrait cards with bios and links, and a horizontal list reviewed in light and dark themes at 375px and 1280px.
- Nearest neighbours: Avatar, Image, FeatureList.
- Why this component exists: Avatar is a small picture with initials and Image is a bare photo. Every about page repeats the same large picture, name, role, bio and links block. PersonCard is that block as data.
- Findings and resolutions: One component with a `media` and a `layout`, not four. The picture reuses Avatar and Image, so the initials logic is not copied. The profile links take Footer's social-link shape. The card lays out by its own width, so a horizontal card stacks in a narrow column.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. PersonCard is static content; its only controls are the optional links.
- Reviewer: Not applicable.
- Review outcome: Not applicable.

### Focus management

PersonCard takes no focus and moves none. The only tab stops are the profile links, in source order.

### Keyboard matrix

| Key or gesture | Context       | Expected behavior                                |
| -------------- | ------------- | ------------------------------------------------ |
| Tab            | Inside a card | Moves between the profile links in source order. |

### Assistive-technology announcements

The card is an `article` and the name is its heading, at `headingLevel`. The picture is decorative (empty `alt`) because the heading already names the person, so the name is not announced twice. Each link is an icon alone, so its accessible name is its `label`, such as "Ada Quill on GitHub"; the icon is `aria-hidden`.
