# ContactMethods design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Loupe audit round three (2026-12-16) captured every example at 375 and 1280 px in light and dark: 5 of 6 cells passed cold review, with 2 LOW findings across two reviewers. Each one went to the round-three fix wave, which fixed, decided or declined it; the next audit round's capture shows the result on screen.
- Nearest neighbours: FeatureList, KeyFacts, Section.
- Why this component exists: FeatureList describes what a product does, and KeyFacts is a row of short values. A contact page needs a title, a line of detail and an address that opens the mail or phone app, each with an icon tile, and a page otherwise hand-builds it. ContactMethods is that block as data, as a stacked list for a sidebar or an auto-fitting grid under a Section.
- Findings and resolutions: The grid uses `auto-fit`, so a row of one to three methods stretches to the container's inline end. The icon is a component, as Footer types its social icons. The tile is a decorative FeaturedIcon, which drops its tint and keeps an edge under more contrast or forced colours.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. ContactMethods is static content; its only controls are the optional links.
- Reviewer: Not applicable.
- Review outcome: Not applicable.

### Focus management

ContactMethods takes no focus and moves none. The only tab stops are the linked values, in source order.

### Keyboard matrix

| Key or gesture | Context | Expected behavior |
| --- | --- | --- |
| Tab | Inside the list | Moves between the linked values in source order; a method with no link is skipped. |
| Enter | On a linked value | Follows the link natively, such as opening the mail or phone app. |

### Assistive-technology announcements

The methods are a `ul`, so a screen reader announces the item count. Each title is a heading at `headingLevel`, so the methods can be reached by heading. The icon tile and its icon are `aria-hidden`. A linked value is a link named by its own text, such as the email address.
