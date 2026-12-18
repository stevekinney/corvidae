# LogoCloud design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Approved: row, grid and split layouts reviewed in light and dark themes at 375px and 1280px; logos share one height and nothing overflows.
- Nearest neighbours: Marquee, Image, Hero.
- Why this component exists: A wall of customer logos is on nearly every marketing page, and drawing one by hand means every page picks its own logo height, spacing and alt text. LogoCloud draws the set at one height, in a row, a grid of equal cells, or beside a pitch.
- Findings and resolutions: One component with a `layout`, not one per gallery entry. It never scrolls by itself: that is Marquee's job, and a moving set hides logos and fails readers who need it still. Logos share one token-based height with a free width and `object-fit: contain`, so a wide wordmark and a square mark read as one set. Cells in the grid sit on the faint inset surface, with no dark tile. The layout answers to the component's own width through container queries.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. A logo with an `href` is an ordinary link; nothing else is interactive.
- Reviewer: Not applicable.
- Review outcome: Not applicable.

### Focus management

LogoCloud takes no focus and moves none. Only the logos with an `href` are focusable, in source order, with the standard focus ring around the link.

### Keyboard matrix

| Key or gesture | Context | Expected behavior |
| --- | --- | --- |
| Tab | On a linked logo | Moves to the next linked logo, or on to the page's next control. |
| Enter | On a linked logo | Follows the link. |

### Assistive-technology announcements

The logos are a native list, so a screen reader announces how many there are. The list is named by the caption through `aria-labelledby` when there is one. Each image's text alternative is the company's name, which also names a linked logo. A logo that carries no information of its own beyond the company's name is still named, never `alt=""`, because the set is the point.
