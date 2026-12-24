# FeatureList design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Approved: tile grid, inline-icon grid and run-in list beside a screenshot reviewed in light and dark themes at 375px and 1280px; the screenshot example was changed to fill its row.
- Nearest neighbours: KeyFacts, Grid, Section.
- Why this component exists: KeyFacts is a wrapping row of short facts, and a hand-built feature grid repeats the same icon tile, heading, description and link on every marketing page. FeatureList is that block as data, drawn from the layouts of common feature sections: a grid of icon-and-title blocks, and a compact run-in list beside a screenshot.
- Findings and resolutions: One component with a `presentation`, not two. The icon is a snippet, as KeyFacts types it. Tile and inline icons are light-surface accent tints only. The grid's columns come from the container's width, capped at `columns`. The run-in list puts the title and description in one block with the title as an inline heading, so the heading outline is the same in both presentations.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. FeatureList is static content; its only controls are the optional links.
- Reviewer: Not applicable.
- Review outcome: Not applicable.

### Focus management

FeatureList takes no focus and moves none. The only tab stops are the optional links, in source order: for each item, the title when it has `titleHref`, then its `links` in the order given, or else its one link.

### Keyboard matrix

| Key or gesture | Context         | Expected behavior                                       |
| -------------- | --------------- | ------------------------------------------------------- |
| Tab            | Inside the list | Moves between the title and item links in source order. |

### Assistive-technology announcements

The features are a `ul`, so a screen reader announces the item count. Each title is a heading, in both presentations, so the features can be reached by heading. Icons are `aria-hidden`. A linked title is a link inside the heading, and its accessible name is the title. Each link under a description, whether from `links` (a nested `ul`) or `href`, is named by its label plus "about" and the feature's title, such as "GitHub about Cinder", so the visible label is contained in the name.
