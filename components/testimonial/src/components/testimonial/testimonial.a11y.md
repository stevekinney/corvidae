# Testimonial design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Approved: featured, pair and grid examples reviewed in light and dark themes at 375px and 1280px; the pair example was changed to fill its row.
- Nearest neighbours: Card, Avatar, Rating, Section.
- Why this component exists: Card is a generic surface with no quote semantics, and a hand-built quote repeats the same figure, blockquote, avatar and rating wiring on every marketing page. Testimonial is that composition, drawn from the layouts of common testimonial sections: one centred featured quote, a pair, and a grid of cards.
- Findings and resolutions: Quotation marks are drawn in CSS and never typed into the text, so copying and translation stay clean. A grid's lead card spans the row through its grid cell, not a prop, because only the grid knows its column count. Surfaces are light only (`none`, `card`). The height comes from the content, and a featured quote sizes to the testimonial's own width through a container query.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. Testimonial is static content with no control of its own.
- Reviewer: Not applicable.
- Review outcome: Not applicable.

### Focus management

Testimonial takes no focus and moves none. A link the page puts in the logo snippet is the only possible tab stop, in source order.

### Keyboard matrix

| Key or gesture | Context | Expected behavior |
| --- | --- | --- |
| Tab | Inside the testimonial | Reaches only a link or button the page placed in the logo snippet, in source order. |

### Assistive-technology announcements

The root is a `figure`; its `blockquote` holds the quote and its `figcaption` names the author and role. The curly quotation marks are generated content, so the quote text itself carries none. The rating is a read-only `role="img"` named "Rating: N stars out of 5". The avatar is decorative (`alt=""`) because the author's name is printed next to it. The logo keeps whatever text alternative the page gives it.
