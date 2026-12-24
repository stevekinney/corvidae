# PricingComparison design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Loupe audit round three (2026-12-16) captured every example at 375 and 1280 px in light and dark: 4 of 8 cells passed cold review, with 4 MEDIUM findings and 3 LOW findings across two reviewers. Each one went to the round-three fix wave, which fixed, decided or declined it; the next audit round's capture shows the result on screen.
- Nearest neighbours: PricingCard, FeatureList, Section.
- Why this component exists: PricingCard sets one plan beside others as separate cards, so a reader cannot scan one feature across every plan. A feature-by-plan table is a common marketing block that a page otherwise hand-builds, with a sticky header and a separate mobile layout each time. PricingComparison is that block as data: a real table when there is room, and a block per plan when there is not.
- Findings and resolutions: Both layouts are always in the document and the container query switches between them with `display: none`, so exactly one is in the accessibility tree. The narrow layout is the default CSS, so a browser without container queries shows it alone. The header's cells, not its row, are sticky, and they are opaque. The table has no scroll container around it, so sticky works against the page. A page with its own sticky bar sets `--cinder-pricing-comparison-sticky-offset`. The only focusable things in the table are the call-to-action links, which sit inside the sticky header, so no focusable body content can scroll under it; a consumer who adds focusable content to body cells owns its scroll padding. The featured plan is marked by the badge text in its header and heading, never by tint alone, and the tint is dropped under more contrast or forced colours.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. PricingComparison is static content; its only controls are the call-to-action links and form buttons.
- Reviewer: Not applicable.
- Review outcome: Not applicable.

### Focus management

PricingComparison takes no focus and moves none. The only tab stops are the call-to-action links and buttons, in plan order in both layouts. A button that is sending its form stays focusable, carries `aria-busy`, and a status region beside it reads `loadingStatus`; a press while it is sending does nothing. Meanwhile every other form button carries `aria-disabled` and stays focusable, and pressing it does nothing; link calls to action are unchanged.

### Keyboard matrix

| Key or gesture | Context               | Expected behavior                                   |
| -------------- | --------------------- | --------------------------------------------------- |
| Tab            | Inside the comparison | Moves between the call-to-action links and buttons. |
| Enter or Space | A form button         | Sends the form once.                                |

### Assistive-technology announcements

The wide layout is a native table named by its caption. Each plan has two column headers, one holding its name and any featured label and one holding its price; its description and call to action are cells below them; each group is a column-group header row; each feature is a row header, with its description read as part of the header. A boolean cell is announced as "Included" or "Not included" through visually hidden text, and its check or dash icon is `aria-hidden`; a text cell is read as its text. The corner cell holds the hidden text "Features", so no header cell is empty. The narrow layout is a group named by the same caption, with one section per plan labelled by its heading, then a labelled group of the features that plan includes. It lists included features only. The hidden layout is `display: none`, so it is not announced twice.
