# RingChart design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Loupe audit round three (2026-12-16) captured every example at 375 and 1280 px in light and dark: 2 of 4 cells passed cold review, with 2 MEDIUM findings across two reviewers. Each one went to the round-three fix wave, which fixed, decided or declined it; the next audit round's capture shows the result on screen.
- Nearest neighbours: Progress, Meter, DonutChart.
- Why this component exists: Progress and Meter present one value as a single `progressbar` or `meter`. Concentric activity rings are a multi-series chart that needs a legend, the chart palette and a data table, which a single-value role cannot express, so RingChart is a new chart rather than an extension of Progress. DonutChart shows parts of one whole, while each ring here has its own maximum.
- Findings and resolutions: Rings are stroked circles with `pathLength="1"`, so a full ring and an empty ring need no special path. Rings differ by radius and the legend carries their names, so colour is not the only signal. When many rings would not leave room for a hole, the stroke shrinks rather than throwing, and the centre text is hidden when the hole is too small for it. The graphic scales with its container, so there is no horizontal-scroll escape hatch.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. RingChart is static and has no controls.
- Reviewer: Not applicable.
- Review outcome: Not applicable.

### Focus management

RingChart takes no focus and moves none.

### Keyboard matrix

| Key or gesture | Context          | Expected behavior                                        |
| -------------- | ---------------- | -------------------------------------------------------- |
| Tab            | Inside the chart | Passes over it; the chart adds nothing to the tab order. |

### Assistive-technology announcements

The SVG has `role="img"` and `aria-label` equal to `label`. The figure's `aria-describedby` points at the visible `description`, when given, and at a screen-reader-only summary that reads every ring as `{series}: {value} of {maximum} ({percent}%)`. The same figures are in a data table with Series, Value, Maximum and Percent columns, which stays in the accessibility tree unless `dataTableVisibility` is `hidden`. A negative, `NaN` or infinite value reads as zero; a value above its maximum fills the ring and is reported truthfully in the summary and table.

The legend is a visual duplicate of the table, so it is `aria-hidden` while the data table is present and is exposed only when `dataTableVisibility` is `hidden`. The summary stays as the short description and the table is the detailed path.
