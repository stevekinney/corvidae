# JobListing design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Approved: the flat list, the list grouped by department, and a list filtered by a segmented control reviewed in light and dark themes at 375px and 1280px.
- Nearest neighbours: StackedListItem, FeatureList, Section.
- Why this component exists: StackedListItem is a dense application row, and a careers page repeats the same linked title, department badge, description and location line on every role. JobListing is that list as data.
- Findings and resolutions: One link per role, whose hit area covers the row, so the tab order and a screen reader's link list stay one entry per role. The badge is left out when grouped, because the department heading already says it. The list lays out by its own width, so the badge wraps under the title in a narrow column.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. JobListing is static content; its only controls are the title links.
- Reviewer: Not applicable.
- Review outcome: Not applicable.

### Focus management

JobListing takes no focus and moves none. The only tab stops are the title links, one per position, in source order. The focus ring is drawn inside the row, around the whole row.

### Keyboard matrix

| Key or gesture | Context       | Expected behavior                                         |
| -------------- | ------------- | --------------------------------------------------------- |
| Tab            | Inside a list | Moves between the positions' title links in source order. |

### Assistive-technology announcements

The positions are a `ul`, so a screen reader announces the count. Each title is a heading containing its link, so the positions can be reached by heading or by link. When grouped, each department is a labelled region with a heading, and its positions follow in a list. The location and employment-type icons are `aria-hidden`; their text carries the meaning.
