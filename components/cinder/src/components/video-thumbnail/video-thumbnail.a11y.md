# VideoThumbnail design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs, missing semantics, and structural regressions. They cannot decide that a component is drab, bulbous, ugly, has a poor layout, or whether the interaction model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: Cinder maintainers
- Review outcome: Design review approved with notes 2026-12-01 against visual-diff run 46741355686 (fixture `video-thumbnail`, light and dark, phone, tablet and desktop).
- Nearest neighbours: Image, VideoPlayer, GridListItem.
- Why this component exists: A consumer gallery's video card used a raw `<video>` with a `#t=1` fragment to skip the blank first frame, plus a hand-written hover-to-play script. `Image` handles stills only, and `VideoPlayer` carries controls and sound a thumbnail in a linked card must not.
- Findings and resolutions: `ratio` and `fit` mirror `Image`. The frame comes from `posterTime` through a seek, never a source fragment, and the seek is shared with `VideoPlayer`. The hover host is the enclosing grid item, because the item's stretched link takes the pointer over the thumbnail. The video is always muted, and a reduced-motion preference stops the preview from playing.

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern, entering or leaving the top layer, or making previously static content interactive.

- Applies: No—the thumbnail adds no control. It has no tab stop, and the preview follows pointer and focus on a host the page already makes focusable (the grid item's link).
- Reviewer: Cinder maintainers
- Review outcome: Not applicable.

### Focus management

The thumbnail takes no focus. The preview starts on `focusin` inside the host and stops on `focusout`, unless focus moves to another element inside the host, so tabbing from a card's link to its actions keeps the preview running.

### Keyboard matrix

| Key or gesture | Context | Expected behavior |
| --- | --- | --- |
| Tab onto the card's link | `previewOnHover` in a `GridListItem` | The preview plays. |
| Tab away from the card | `previewOnHover` in a `GridListItem` | The preview pauses and returns to the poster frame. |

### Assistive-technology announcements

The wrapper is `role="img"` named by `label` (the counterpart of `Image`'s `alt`), and the `<video>` inside it is always `aria-hidden`, so a screen reader meets one named image, never an unnamed video. `label=""` drops the role and hides the wrapper from assistive technology, for a card whose title already names it. An unavailable source draws a hidden glyph or the caller's `fallback` inside the same named wrapper. The video has no controls and no sound, so it announces nothing while it plays. Under `prefers-reduced-motion: reduce` the preview never plays, so the thumbnail stays a still frame.
