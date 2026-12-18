# ArticleHeader design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Loupe audit round three (2026-12-16) captured every example at 375 and 1280 px in light and dark: 2 of 4 cells passed cold review, with 1 MEDIUM finding and 2 LOW findings across two reviewers. Each one went to the round-three fix wave, which fixed, decided or declined it; the next audit round's capture shows the result on screen.
- Nearest neighbours: PageHeader, Section, Hero, Image, Badge, Avatar.
- Why this component exists: PageHeader is the title band of an application page, with actions, breadcrumbs and status, and Hero is a marketing headline with calls to action. A long-form article opens differently: an eyebrow, a title, a standfirst, a byline with date and reading time, tags, and a wide cover picture with a caption. Hand-building it repeats the same heading group, byline and figure wiring on every post.
- Findings and resolutions: Every region is drawn only when its prop is given. The eyebrow, title and standfirst share one `hgroup`, and a bare title has none. The header sets no width of its own, so it sits in a prose Container or a wide one; its text keeps a reading measure while the cover picture runs the full width. The header is the size container and its padding sits on an inner wrapper, because a container cannot restyle itself. The separators between the byline's facts are circles drawn in CSS, never a character in the text. The date follows the locale context rather than the browser's language, so server and client render the same text.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No. The only controls are ordinary links on tags the caller gives an `href`.
- Reviewer: Not applicable.
- Review outcome: Not applicable.

### Focus management

The header takes no focus and moves none. The only possible tab stops are the tags that have an `href`, in source order.

### Keyboard matrix

| Key or gesture | Context                       | Expected behavior        |
| -------------- | ----------------------------- | ------------------------ |
| Tab            | A tag with an `href`          | Focuses that tag's link. |
| Enter          | A focused tag link            | Follows the link.        |
| Tab            | Everything else in the header | Passes over it.          |

### Assistive-technology announcements

The root is a native `header`. It has no landmark role of its own when it sits inside an `article` or `main`, and it becomes the page's banner only when placed directly under `body`, which the caller controls by where they put it. It carries no `aria-labelledby`: the title heading names the page. The heading is an h1 by default, or an h2 for an article inside a page that has its own h1. The eyebrow and the standfirst sit in the same `hgroup`, so assistive technology that exposes the group reads them with the heading and does not fold the eyebrow into the heading's name. The author is plain text in a `span`, not an `address`, because a bare name is not contact information, and it is never a link. The avatar is decorative (`alt=""`) because the name is printed beside it. The date is a `time` element with the original string as its `datetime`. The tags are a list labelled "Tags"; a linked tag's name is its label. The cover picture is a `figure`: its `alt` is required, and the `figcaption` adds to it and never replaces it.
