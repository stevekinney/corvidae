# FeaturedIcon design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Loupe audit round three (2026-12-16) captured every example at 375 and 1280 px in light and dark: 4 of 4 cells passed cold review and neither reviewer recorded a finding.
- Nearest neighbours: Avatar, Badge, EmptyState, FeatureList.
- Why this component exists: FeatureList drew its own tinted icon tile, and a hero feature, a contact method, an empty state and a modal each want the same icon in a tinted shape. One component with a tone, an appearance, a shape and a size replaces each hand-built tile.
- Findings and resolutions: The root is a `span`, so the icon is valid inside a heading, a paragraph or a flex row. The box is fixed per size, so every appearance and tone is the same size. Solid icons use the tone's solid and contrast tokens, which the token-contrast tests already hold above 3:1; the neutral solid is the inverted text and canvas pair. Under forced colours every appearance becomes a bordered glyph, so a solid icon stays visible. EmptyState keeps its own icon: it is a halo-ringed disc with kind-driven tokens, a different pattern.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. FeaturedIcon is static and takes no focus.
- Reviewer: Not applicable.
- Review outcome: Not applicable.

### Focus management

FeaturedIcon takes no focus and moves none.

### Keyboard matrix

| Key or gesture | Context         | Expected behavior                    |
| -------------- | --------------- | ------------------------------------ |
| Tab            | Around the icon | Passes over it; it is not focusable. |

### Assistive-technology announcements

Without a `label` the icon is decorative: the root is `aria-hidden="true"` and announces nothing. With a `label` the root is `role="img"` named by it, and the glyph inside stays hidden, so the label is read once. An empty `label` counts as absent.
