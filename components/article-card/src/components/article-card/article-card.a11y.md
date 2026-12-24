# ArticleCard design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Loupe audit round three (2026-12-16) captured every example at 375 and 1280 px in light and dark: 4 of 8 cells passed cold review, with 2 MEDIUM findings and 2 LOW findings across two reviewers. Each one went to the round-three fix wave, which fixed, decided or declined it; the next audit round's capture shows the result on screen.
- Nearest neighbours: Card, Image, Badge, Avatar, Link, Testimonial.
- Why this component exists: Card's interactive mode wraps the whole card in an overlay button, has no horizontal layout and a fixed title row that cannot hold a byline footer. A blog index needs a post summary whose title is the one real link, with an image, category, excerpt, author, date and reading time, and three layouts for a grid, a lead post and a compact list.
- Findings and resolutions: Every region is drawn only when its prop is given, so a text-only card has no empty wrappers. The article is the size container, so the card lays out by its own width and never by the viewport. The excerpt is clamped to three lines so cards in a grid row stay level, and the footer sits at the block end. Separators between date and reading time are circles drawn in CSS, never a character in the text. The date follows the locale context rather than the browser's language, so server and client render the same text.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. The card has one ordinary link; its stretched hit area is a pseudo-element of that link, not a new control.
- Reviewer: Not applicable.
- Review outcome: Not applicable.

### Focus management

The card takes no focus and moves none. With `href`, the title's link is the only tab stop, so Tab reaches one stop per card. Its focus ring is drawn around the whole card, because the card is the link's hit area. Without `href` nothing in the card is focusable.

### Keyboard matrix

| Key or gesture | Context | Expected behavior |
| --- | --- | --- |
| Tab | A card with `href` | Focuses the title link once and draws the focus ring around the card. |
| Enter | The title link | Follows the link. |
| Click or tap | Anywhere on a card with `href` | Follows the link. |
| Tab | A card without `href` | Passes over the card. |

### Assistive-technology announcements

The root is an `article` named by its title through `aria-labelledby`; an article is not a landmark. The title is a heading at level 3 unless the caller sets 2 or 4, so the caller keeps the page's outline in order. With `href`, the heading holds the one link, whose name is the title. The reading order is the image, the category, the title, the excerpt, then the footer, so the title is announced before the details. In the `plain` layout there is no image and the date comes first, as it is drawn: the date, the category, the title, the excerpt, then the footer. The category badge, the date and the reading time are inert text. The date is a `time` element with the original string as its `datetime`. The avatar is decorative (`alt=""`) because the author's name is printed beside it, and the author is never a link. The image keeps the `alt` the caller gives it.
