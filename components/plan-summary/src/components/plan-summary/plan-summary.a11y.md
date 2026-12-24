# PlanSummary design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Pending the COR-3566 design review.
- Review outcome: Pending.
- Nearest neighbours: Card, EmptyState, PricingCard.
- Why this component exists: A plan has five states, each with its own words and an announcement, and an empty state. Every paid application would hand-build the same ones.
- Findings and resolutions: It composes Card, Badge, Button and EmptyState. The status is a badge word and a sentence, so it never rests on colour.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. Its controls are a native form button and a link.
- Reviewer: Not applicable.
- Review outcome: No novel interaction review required.

### Focus management

It takes no focus and moves none. A button that is sending its form stays focusable, so focus stays where it was.

### Keyboard matrix

| Key or gesture | Context               | Expected behavior                                             |
| -------------- | --------------------- | ------------------------------------------------------------- |
| Tab            | Inside the summary    | Moves to the manage button, or to the empty state's action.    |
| Enter or Space | A form button         | Sends the form once. A further press while sending does nothing. |
| Enter          | The empty state link  | Follows the link.                                             |

### Assistive-technology announcements

With a plan, the card is a group named by the plan's name, which is a heading at `headingLevel`. The status badge and its sentence are in a `status` region that stays mounted while there is a plan, so a change of status is announced. The features are a list named by its label, and their check marks are hidden. While a form is sent its button carries `aria-busy` and a status region reads `loadingStatus`. With no plan it is an empty state with a heading, and its action only when one was passed.
