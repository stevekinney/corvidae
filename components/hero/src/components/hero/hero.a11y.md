# Hero design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Approved: centred, split and backdrop layouts reviewed in light and dark themes at 375px and 1280px; the split layout stacks copy first with no overflow.
- Nearest neighbours: PageHeader (its `hero` variant), Section, Container.
- Why this component exists: PageHeader's hero is an in-application overview band, with facts, a focal value and dark tones, and its guidance sent marketing heroes to a hand-built Container recipe of inline styles. Hero is that recipe as a component, drawn from the layouts of common marketing hero sections: copy centred over media, copy beside media, and copy over a background photo.
- Findings and resolutions: One component with a `layout`, not one per gallery entry: a phone mockup, a code sample, or angled and tiled images are all `media`. Navigation stays out (NavigationBar). Tones are light-surface only (`plain`, `tint`, `glow`), so Hero needs none of PageHeader's dark-band control retoning; a backdrop photo sits under a scrim in the page's own colour, so the copy keeps the page's contrast. The height is content-driven, never a viewport height. Layout answers to the hero's own width (container query, 56rem).

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. Hero is static layout; its only controls are the Buttons and Links the page passes in.
- Reviewer: Not applicable.
- Review outcome: Not applicable.

### Focus management

Hero takes no focus and moves none. Focus order follows the source: announcement link, actions, extra content, then any controls inside the media. In the `split` layout with `mediaPlacement="start"` the media is drawn first but stays after the copy in source and focus order.

### Keyboard matrix

| Key or gesture | Context | Expected behavior |
| --- | --- | --- |
| Tab | Inside the hero | Moves through the page's own links and buttons in source order. |

### Assistive-technology announcements

The hero is a `section` region named by its title through `aria-labelledby`. The title is an `h1` (or `h2` with `headingLevel={2}`). The glow is `aria-hidden`. Media keeps whatever text alternative the page gives it; a backdrop photo is usually decorative and should carry `alt=""`.
