# QuotaMeter design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Final review complete—approved.
- Nearest neighbours: Meter, Progress.
- Why this component exists: It owns quota-specific used/limit/reset accessible wording.
- Findings and resolutions: Delegates numeric semantics to Meter, normalizes non-finite usage to zero, and draws no meter for unlimited quotas.
- 2026-11-28, soft limits: the label and figure are visible by default and the meter is named by the visible label (`aria-labelledby`); the figure is `aria-hidden` because `aria-valuetext` carries the same words. Numbers use the locale's grouping. A soft limit reads "of about" and announces "N over" once passed. Past either kind of limit the fill holds at full, and tone tells the two apart: warning for a guide that stops nothing, danger for a hard limit that stops something. The words, not the colour, carry the meaning. An unlimited quota draws no track: its amount sits in the figure's place, and the label row is a `group` named by the label and the amount (not a live region: the amount is rendered, not streamed). Children are the meter's or the group's description (`aria-describedby`).

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No—this is a non-interactive meter composition.
- Reviewer: Not applicable.
- Review outcome: No novel interaction review required.

### Focus management

Not applicable; the meter is not focusable or interactive.

### Keyboard matrix

| Key or gesture | Context      | Expected behavior        |
| -------------- | ------------ | ------------------------ |
| None           | Static meter | No keyboard interaction. |

### Assistive-technology announcements

The composed `Meter` exposes the quota label, numeric range, and generated used/limit/reset wording through its meter semantics and `aria-valuetext`.
