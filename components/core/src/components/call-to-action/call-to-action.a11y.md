# CallToAction design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Approved: centred, justified, panel and split layouts reviewed in light and dark themes at 375px and 1280px, with no overflow.
- Nearest neighbours: Hero, Section, Banner.
- Why this component exists: Container's `call-to-action` example was a hand-built recipe of inline styles. CallToAction is that recipe as a component, with the four layouts marketing pages use for a closing ask: stacked, centred, justified across a row, and split beside media.
- Findings and resolutions: One component with a `layout` and a `tone`, not one per gallery entry. A newsletter form is content for `actions`, not a prop. Tones are light-surface only (`plain`, `tint`, `panel`): a panel is a rounded, bordered card on a faint accent tint, so no child Button needs retoning. The height is content-driven, never a viewport height, and the layout answers to the section's own width (container queries at 40rem and 48rem).

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. CallToAction is static layout; its only controls are the Buttons, Links and forms the page passes in.
- Reviewer: Not applicable.
- Review outcome: Not applicable.

### Focus management

CallToAction takes no focus and moves none. Focus order follows the source: the actions, then any controls in the small print, then any controls inside the media.

### Keyboard matrix

| Key or gesture | Context | Expected behavior |
| --- | --- | --- |
| Tab | Inside the section | Moves through the page's own links and buttons in source order. |

### Assistive-technology announcements

The section is a `section` region named by its title through `aria-labelledby`. The title is an `h2`, or an `h3` or `h4` with `headingLevel`. The panel's glow is `aria-hidden` and is not drawn when the person asks for more contrast or forces colours. Media keeps whatever text alternative the page gives it.
