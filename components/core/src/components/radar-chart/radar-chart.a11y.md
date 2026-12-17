# RadarChart design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Loupe audit round three (2026-12-16) captured every example at 375 and 1280 px in light and dark: 1 of 6 cells passed cold review, with 3 MEDIUM findings and 2 LOW findings across two reviewers. Each one went to the round-three fix wave, which fixed, decided or declined it; the next audit round's capture shows the result on screen.
- Nearest neighbours: LineChart, BarChart, DonutChart.
- Why this component exists: LineChart owns ordered domains and BarChart owns precise magnitude comparison. Neither shows the shape of a profile across a handful of unordered metrics, which is what a radar chart is for.
- Findings and resolutions: The grid uses straight-edged polygon rings and the first axis sits at 12 o'clock, running clockwise. Fewer than three axes cannot form a polygon, so the chart shows its empty state. Axis labels are placed outside the plot, wrapped onto at most two lines and truncated with an ellipsis as a last resort, so they never clip; the full text stays in each label's `<title>` and in the data table. Series are told apart by colour, outline dash pattern and legend label, so colour is never the only signal.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. The opt-in tooltip reuses the keyboard pattern of LineChart and BarChart, and the chart is otherwise static.
- Reviewer: Not applicable.
- Review outcome: Not applicable.

### Focus management

By default the chart takes no focus and the data table is the keyboard and screen-reader path. With `tooltip` enabled, each vertex is a focusable target in series then axis order. Hiding a series through the legend removes its vertices from the tab order.

### Keyboard matrix

| Key or gesture | Context                  | Expected behavior                              |
| -------------- | ------------------------ | ---------------------------------------------- |
| Tab            | Legend or a vertex       | Moves to the next legend button or vertex.     |
| Enter or Space | Legend button            | Toggles the series and updates `aria-pressed`. |
| Arrow keys     | A vertex, with `tooltip` | Moves to the next or previous vertex.          |
| Home or End    | A vertex, with `tooltip` | Moves to the first or last vertex.             |
| Escape         | A vertex, with `tooltip` | Clears the tooltip.                            |

### Assistive-technology announcements

The figure and the SVG both carry `label`, and `description` is wired through `aria-describedby`. The SVG has `role="img"`; its grid, polygons and axis labels are hidden from assistive technology, so the data table is the full reading: one row per axis, one column per series, an em dash for a missing value. A vertex target announces its series, axis and value. The legend is a group of toggle buttons with `aria-pressed`; a hidden series stays in the table.
