# Faq design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Approved: accordion, three-column list and side-by-side presentations reviewed in light and dark themes at 375px and 1280px, with no overflow.
- Nearest neighbours: Accordion, AccordionItem, Section.
- Why this component exists: Accordion is a general disclosure group for any content. A marketing FAQ is always the same data (questions and plain answers) in one of two forms, folded or printed, in one to three columns or with each answer beside its question. Faq is that data model over Accordion, drawn from the layouts of common FAQ sections.
- Findings and resolutions: The accordion presentation composes Accordion and AccordionItem and reimplements no disclosure. It allows `multiple`, default off, as Accordion does. The list presentation is a list of headings and paragraphs, not a description list. A `dt` may not contain heading content, so a `dl` would either lose the questions from the heading outline or be invalid; headings and paragraphs keep each question navigable by heading, and the list gives the count. The FAQ's own title comes from a wrapping Section. Layout answers to the FAQ's own width through a container query.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. The accordion presentation reuses Accordion's existing disclosure pattern, and the list presentation is static.
- Reviewer: Not applicable.
- Review outcome: Not applicable.

### Focus management

The accordion's triggers are the only tab stops, in source order, and activating one moves no focus. A list has no tab stops.

### Keyboard matrix

| Key or gesture | Context           | Expected behavior                               |
| -------------- | ----------------- | ----------------------------------------------- |
| Tab            | Accordion         | Moves between question buttons in source order. |
| Enter or Space | A question button | Opens or closes its answer.                     |

### Assistive-technology announcements

Each accordion question is a button with `aria-expanded` and `aria-controls`, wrapped in a heading at `headingLevel`. A list is a `ul` of items, each holding a heading and a paragraph, so a screen reader announces the item count and can jump between the questions by heading. Pick `headingLevel` one deeper than the Section that titles the FAQ, so the outline has no skipped level.
