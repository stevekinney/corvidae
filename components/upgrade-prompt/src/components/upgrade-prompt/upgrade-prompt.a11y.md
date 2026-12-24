# UpgradePrompt design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Pending the COR-3566 design review.
- Review outcome: Pending.
- Nearest neighbours: CallToAction, AccessGate, Card.
- Why this component exists: It sends a checkout form and names the plan and price that open a feature, which every paid application needs in the same shape.
- Findings and resolutions: The block is a Card. The row draws no box, so it sits flat in whatever holds it.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. Its one control is a native form button or a link.
- Reviewer: Not applicable.
- Review outcome: No novel interaction review required.

### Focus management

It takes no focus and moves none. A button that is sending its form stays focusable, so focus stays where it was.

### Keyboard matrix

| Key or gesture | Context       | Expected behavior                                                |
| -------------- | ------------- | ---------------------------------------------------------------- |
| Tab            | On the page   | Moves to the link or button.                                     |
| Enter or Space | A form button | Sends the form once. A further press while sending does nothing. |
| Enter          | A link        | Follows the link.                                                |

### Assistive-technology announcements

The title is a heading at `headingLevel`. In the block layout the card is a group named by the title and described by the reason. The plan and price are plain text. While a form is sent its button carries `aria-busy` and a status region reads `loadingStatus`.
